// @vitest-environment node
import type { OidcLinkDto, OidcLoginMethodsDto } from "@calcom/lib/dto/OidcConnectedLoginDto";
import type { OidcProviderSummaryDto } from "@calcom/lib/dto/OidcProviderDto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeOidcLinkToken, encodeOidcLinkToken } from "../lib/oidcLinkToken";
import { OidcLinkTakenError } from "../repositories/PrismaOidcConnectedLoginRepository";
import { type IOidcConnectedLoginServiceDeps, OidcConnectedLoginService } from "./OidcConnectedLoginService";

vi.mock("@calcom/lib/logger", () => ({
  default: { getSubLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));

const USER_ID = 7;
const OTHER_USER_ID = 9;
const SECRET = "test-secret-for-the-link-token-0123456789";
const session = { userId: USER_ID, isImpersonated: false };
const impersonated = { userId: USER_ID, isImpersonated: true };

const keycloak: OidcProviderSummaryDto = { id: "kc", displayName: "Keycloak", enabled: true, position: 0 };
const authentik: OidcProviderSummaryDto = { id: "ak", displayName: "Authentik", enabled: true, position: 1 };

function link(id: string, provider: string, overrides: Partial<OidcLinkDto> = {}): OidcLinkDto {
  return {
    accountId: id,
    provider,
    providerAccountId: `${id}-sub`,
    providerEmail: `${id}@idp.example`,
    createdAt: new Date("2026-12-15T10:00:00Z"),
    ...overrides,
  };
}

/** In-memory state behind fake repositories. `withUserLock` runs the work against the same state. */
function createWorld() {
  const state = {
    links: [] as OidcLinkDto[],
    methods: { hasPassword: false, identityProvider: "OIDC" } as OidcLoginMethodsDto | null,
    providers: [keycloak, authentik] as OidcProviderSummaryDto[],
    userExists: true,
    /** Owners of (provider, sub) pairs other than the links in `links`, e.g. other users' rows. */
    owners: new Map<string, number>(),
    /** When set, the next createLink fails as if this user's transaction wrote the pair first. */
    takenBy: null as number | null,
  };
  const keyOf = (provider: string, sub: string) => `${provider}|${sub}`;
  const queries = {
    findLinksByUserId: vi.fn(async () => state.links.map((row) => ({ ...row }))),
    findLoginMethodsByUserId: vi.fn(async () => state.methods),
    findOwnerUserId: vi.fn(
      async ({ provider, providerAccountId }: { provider: string; providerAccountId: string }) => {
        if (
          state.links.some((row) => row.provider === provider && row.providerAccountId === providerAccountId)
        ) {
          return USER_ID;
        }
        return state.owners.get(keyOf(provider, providerAccountId)) ?? null;
      }
    ),
    findProviderEnabledForShare: vi.fn(async (providerId: string) => {
      return state.providers.find((provider) => provider.id === providerId)?.enabled ?? null;
    }),
    createLink: vi.fn(
      async (data: {
        userId: number;
        provider: string;
        providerAccountId: string;
        providerEmail: string;
      }) => {
        if (state.takenBy !== null) {
          state.owners.set(keyOf(data.provider, data.providerAccountId), state.takenBy);
          throw new OidcLinkTakenError();
        }
        state.links.push(
          link(`acc_${state.links.length + 1}`, data.provider, {
            providerAccountId: data.providerAccountId,
            providerEmail: data.providerEmail,
          })
        );
      }
    ),
    deleteLink: vi.fn(async (_userId: number, accountId: string) => {
      const before = state.links.length;
      state.links = state.links.filter((row) => row.accountId !== accountId);
      return state.links.length < before;
    }),
  };
  const deps = {
    connectedLoginRepository: {
      findLinksByUserId: queries.findLinksByUserId,
      findLoginMethodsByUserId: queries.findLoginMethodsByUserId,
      findOwnerUserId: queries.findOwnerUserId,
      withUserLock: vi.fn(async (_userId: number, work: (q: typeof queries) => Promise<unknown>) =>
        state.userExists ? { result: await work(queries) } : null
      ),
    },
    providerRepository: { listSummaries: vi.fn(async () => state.providers) },
  } as unknown as IOidcConnectedLoginServiceDeps;
  return { state, queries, deps, keyOf };
}

function errorOf(promise: Promise<unknown>) {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error as ErrorWithCode
  );
}

let world: ReturnType<typeof createWorld>;
let service: OidcConnectedLoginService;

beforeEach(() => {
  world = createWorld();
  service = new OidcConnectedLoginService(world.deps, {
    isGoogleLoginEnabled: true,
    isOutlookLoginEnabled: true,
    linkTokenSecret: SECRET,
  });
});

describe("OidcConnectedLoginService.list (#177 criteria 2–6)", () => {
  it("returns only the listed fields for each row, with no token, sub or provider configuration", async () => {
    world.state.links = [link("acc_1", "oidc-kc")];
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    const result = await service.list(session);

    expect(result.rows).toEqual([
      {
        accountId: "acc_1",
        providerId: "oidc-kc",
        displayName: "Keycloak",
        state: "enabled",
        providerEmail: "acc_1@idp.example",
        linkedAt: new Date("2026-12-15T10:00:00Z"),
        canUnlink: true,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/sub|token|issuer|clientId|scopes|allowSignup|allowedDomains/);
  });

  it("shows a link made before the migration with no date", async () => {
    world.state.links = [link("acc_1", "oidc-kc", { createdAt: null })];

    expect((await service.list(session)).rows[0].linkedAt).toBeNull();
  });

  it("marks links of disabled and removed providers, and lists only enabled unlinked providers as available", async () => {
    world.state.providers = [
      keycloak,
      { ...authentik, enabled: false },
      { id: "zz", displayName: "Zitadel", enabled: true, position: 2 },
    ];
    world.state.links = [
      link("acc_gone", "oidc-removed"),
      link("acc_ak", "oidc-ak"),
      link("acc_kc", "oidc-kc"),
    ];

    const result = await service.list(session);

    expect(result.rows.map((row) => [row.providerId, row.state, row.displayName])).toEqual([
      ["oidc-kc", "enabled", "Keycloak"],
      ["oidc-ak", "disabled", "Authentik"],
      ["oidc-removed", "removed", null],
    ]);
    expect(result.available).toEqual([{ providerId: "oidc-zz", displayName: "Zitadel" }]);
  });

  it("follows the admin's order for rows and available providers", async () => {
    world.state.links = [link("acc_kc", "oidc-kc"), link("acc_ak", "oidc-ak")];
    world.state.providers = [
      { ...authentik, position: 0 },
      { ...keycloak, position: 1 },
      { id: "zz", displayName: "Zitadel", enabled: true, position: 2 },
    ];

    const result = await service.list(session);

    expect(result.rows.map((row) => row.providerId)).toEqual(["oidc-ak", "oidc-kc"]);
    expect(result.available.map((provider) => provider.providerId)).toEqual(["oidc-zz"]);
  });

  it("returns an empty list when the user has no link and no provider is enabled", async () => {
    world.state.providers = [{ ...keycloak, enabled: false }];

    await expect(service.list(session)).resolves.toEqual({ rows: [], available: [], readOnly: false });
  });

  it("reports readOnly for an impersonated session and not for a normal one", async () => {
    expect((await service.list(impersonated)).readOnly).toBe(true);
    expect((await service.list(session)).readOnly).toBe(false);
  });
});

describe("the last-usable-method rule (#177 criterion 18)", () => {
  const canUnlinkOnlyLink = async () => (await service.list(session)).rows[0].canUnlink;

  beforeEach(() => {
    world.state.links = [link("acc_kc", "oidc-kc")];
  });

  it("blocks the unlink when no other usable method remains", async () => {
    expect(await canUnlinkOnlyLink()).toBe(false);
  });

  it("allows it with a password", async () => {
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };
    expect(await canUnlinkOnlyLink()).toBe(true);
  });

  it("allows it with another link to an enabled provider", async () => {
    world.state.links.push(link("acc_ak", "oidc-ak"));
    expect(await canUnlinkOnlyLink()).toBe(true);
  });

  it.each([
    ["a disabled provider", () => world.state.providers.splice(1, 1, { ...authentik, enabled: false })],
    ["a removed provider", () => world.state.providers.splice(1, 1)],
  ])("does not count another link to %s", async (_label, change) => {
    world.state.links.push(link("acc_ak", "oidc-ak"));
    change();
    expect(await canUnlinkOnlyLink()).toBe(false);
  });

  it.each([
    ["GOOGLE", { isGoogleLoginEnabled: true, isOutlookLoginEnabled: false }, true],
    ["GOOGLE", { isGoogleLoginEnabled: false, isOutlookLoginEnabled: true }, false],
    ["AZUREAD", { isGoogleLoginEnabled: false, isOutlookLoginEnabled: true }, true],
    ["AZUREAD", { isGoogleLoginEnabled: true, isOutlookLoginEnabled: false }, false],
    ["SAML", { isGoogleLoginEnabled: true, isOutlookLoginEnabled: true }, false],
  ] as const)("counts a %s login when the instance flags are %j: %s", async (identityProvider, flags, expected) => {
    service = new OidcConnectedLoginService(world.deps, { ...flags, linkTokenSecret: SECRET });
    world.state.methods = { hasPassword: false, identityProvider };
    expect(await canUnlinkOnlyLink()).toBe(expected);
  });

  it("applies the rule to the link of a disabled provider", async () => {
    world.state.providers = [{ ...keycloak, enabled: false }, authentik];
    expect(await canUnlinkOnlyLink()).toBe(false);
  });
});

describe("OidcConnectedLoginService.unlink (#177 criteria 18 and 20)", () => {
  it("deletes the user's link when another usable method remains", async () => {
    world.state.links = [link("acc_kc", "oidc-kc")];
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    await service.unlink(session, "acc_kc");

    expect(world.state.links).toEqual([]);
  });

  it("refuses an unlink that would leave no usable method, even when the page thought it was allowed", async () => {
    world.state.links = [link("acc_kc", "oidc-kc")];

    const error = await errorOf(service.unlink(session, "acc_kc"));

    expect(error.code).toBe(ErrorCode.BadRequest);
    expect(error.message).toBe("oidc-unlink-last-method");
    expect(world.state.links).toHaveLength(1);
  });

  it("reads every check inside the user lock", async () => {
    world.state.links = [link("acc_kc", "oidc-kc")];
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    await service.unlink(session, "acc_kc");

    const lockOrder = vi.mocked(world.deps.connectedLoginRepository.withUserLock).mock.invocationCallOrder[0];
    expect(world.queries.findLinksByUserId.mock.invocationCallOrder[0]).toBeGreaterThan(lockOrder);
    expect(world.queries.findLoginMethodsByUserId.mock.invocationCallOrder[0]).toBeGreaterThan(lockOrder);
  });

  it.each([
    ["another user's row (not in the user's links)", "acc_other"],
    ["a missing row", "acc_missing"],
  ])("returns not found for %s and deletes nothing", async (_label, accountId) => {
    world.state.links = [link("acc_kc", "oidc-kc")];
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    const error = await errorOf(service.unlink(session, accountId));

    expect(error.code).toBe(ErrorCode.NotFound);
    expect(error.message).toBe("oidc-unlink-not-found");
    expect(world.queries.deleteLink).not.toHaveBeenCalled();
  });

  it("returns not found for a row that a previous unlink removed", async () => {
    world.state.links = [link("acc_kc", "oidc-kc"), link("acc_ak", "oidc-ak")];

    await service.unlink(session, "acc_kc");
    const error = await errorOf(service.unlink(session, "acc_kc"));

    expect(error.code).toBe(ErrorCode.NotFound);
  });

  it("returns not found when the user no longer exists", async () => {
    world.state.userExists = false;

    expect((await errorOf(service.unlink(session, "acc_kc"))).code).toBe(ErrorCode.NotFound);
  });

  it.each([
    ["an existing row", "acc_kc"],
    ["another user's row", "acc_other"],
    ["a missing row", "acc_missing"],
  ])("rejects an impersonated session for %s before reading anything", async (_label, accountId) => {
    world.state.links = [link("acc_kc", "oidc-kc")];
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    const error = await errorOf(service.unlink(impersonated, accountId));

    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error.code).toBe(ErrorCode.Forbidden);
    expect(error.message).toBe("oidc-link-not-allowed");
    expect(world.deps.connectedLoginRepository.withUserLock).not.toHaveBeenCalled();
    expect(world.queries.findLinksByUserId).not.toHaveBeenCalled();
    expect(world.state.links).toHaveLength(1);
  });
});

const claims = { sub: "kc-sub-1", email: "Maria@Corp.Example", email_verified: true };
const startLink = (
  overrides: Partial<{ session: typeof session; provider: string; claims: Record<string, unknown> }> = {}
) =>
  service.startLink({
    session: overrides.session ?? session,
    provider: overrides.provider ?? "oidc-kc",
    providerAccountId: "kc-sub-1",
    claims: overrides.claims ?? claims,
  });
const pendingToken = (
  overrides: Partial<{ userId: number; provider: string; providerAccountId: string }> = {}
) =>
  encodeOidcLinkToken(
    {
      userId: overrides.userId ?? USER_ID,
      provider: overrides.provider ?? "oidc-kc",
      providerAccountId: overrides.providerAccountId ?? "kc-sub-1",
      providerEmail: "maria@corp.example",
    },
    SECRET
  );

describe("OidcConnectedLoginService.startLink, the link step (#177 criteria 9–12)", () => {
  it("sends a valid link to the confirm page with an encrypted token, and writes nothing", async () => {
    world.state.methods = { hasPassword: true, identityProvider: "CAL" };

    const target = await startLink();

    expect(target).toMatch(/^\/settings\/security\/connected-logins\/confirm\?token=/);
    expect(target).not.toContain("maria");
    const token = decodeURIComponent(target.split("token=")[1]);
    await expect(decodeOidcLinkToken(token, SECRET)).resolves.toEqual({
      userId: USER_ID,
      provider: "oidc-kc",
      providerAccountId: "kc-sub-1",
      providerEmail: "maria@corp.example",
    });
    expect(world.deps.connectedLoginRepository.withUserLock).not.toHaveBeenCalled();
    expect(world.queries.createLink).not.toHaveBeenCalled();
  });

  it("allows a link next to another provider that sends the same email (design criterion 30)", async () => {
    world.state.links = [link("acc_ak", "oidc-ak", { providerEmail: "maria@corp.example" })];

    expect(await startLink()).toContain("/confirm?token=");
  });

  it("rejects an impersonated session before reading anything", async () => {
    expect(await startLink({ session: impersonated })).toBe("/auth/error?error=oidc-link-not-allowed");
    expect(world.deps.providerRepository.listSummaries).not.toHaveBeenCalled();
    expect(world.queries.findOwnerUserId).not.toHaveBeenCalled();
  });

  it.each([
    ["a disabled provider", () => world.state.providers.splice(0, 1, { ...keycloak, enabled: false })],
    ["a removed provider", () => world.state.providers.splice(0, 1)],
  ])("rejects %s as unknown-provider", async (_label, change) => {
    change();
    expect(await startLink()).toBe("/auth/error?error=unknown-provider");
  });

  it.each([
    ["no email claim", { sub: "kc-sub-1", email_verified: true }],
    ["an empty email claim", { email: "  ", email_verified: true }],
    ["an email claim that is not a string", { email: ["maria@corp.example"], email_verified: true }],
  ])("rejects %s as missing-email", async (_label, sent) => {
    expect(await startLink({ claims: sent })).toBe("/auth/error?error=missing-email");
  });

  it.each([
    ["false", false],
    ['the string "true"', "true"],
    ["missing", undefined],
  ])("rejects email_verified %s as unverified-email", async (_label, verified) => {
    expect(await startLink({ claims: { email: "maria@corp.example", email_verified: verified } })).toBe(
      "/auth/error?error=unverified-email"
    );
  });

  it.each([
    ["two addresses", "a@b.com,c@d.com"],
    ["a display name", "Ada <ada@uni.edu>"],
    ["a domain with no dot", "ada@localhost"],
    ["a non-ASCII letter", "\u212Aada@uni.edu"],
    ["more than 254 characters", `${"a".repeat(64)}@${"b".repeat(186)}.com`],
  ])("rejects an email claim with %s as missing-email", async (_label, email) => {
    expect(await startLink({ claims: { email, email_verified: true } })).toBe(
      "/auth/error?error=missing-email"
    );
    expect(world.queries.findOwnerUserId).not.toHaveBeenCalled();
  });

  it("sends an identity that is already the user's back to the page with a notice", async () => {
    world.state.links = [link("acc_kc", "oidc-kc", { providerAccountId: "kc-sub-1" })];

    expect(await startLink()).toBe("/settings/security/connected-logins?notice=already-linked");
  });

  it("rejects an identity linked to another user", async () => {
    world.state.owners.set(world.keyOf("oidc-kc", "kc-sub-1"), OTHER_USER_ID);

    expect(await startLink()).toBe("/auth/error?error=oidc-link-already-linked");
  });

  it("rejects a second identity at a provider the user is already linked to", async () => {
    world.state.links = [link("acc_kc", "oidc-kc", { providerAccountId: "kc-sub-OLD" })];

    expect(await startLink()).toBe("/auth/error?error=oidc-link-provider-already-linked");
  });
});

describe("OidcConnectedLoginService.previewLink (#177 criterion 13)", () => {
  it("returns the display name and the provider email, and writes nothing", async () => {
    await expect(service.previewLink(session, await pendingToken())).resolves.toEqual({
      providerId: "oidc-kc",
      displayName: "Keycloak",
      providerEmail: "maria@corp.example",
    });
    expect(world.deps.connectedLoginRepository.withUserLock).not.toHaveBeenCalled();
  });

  it("rejects an impersonated session, a token of another user and a disabled provider", async () => {
    const token = await pendingToken();
    expect((await errorOf(service.previewLink(impersonated, token))).message).toBe("oidc-link-not-allowed");
    expect(
      (await errorOf(service.previewLink(session, await pendingToken({ userId: OTHER_USER_ID })))).message
    ).toBe("oidc-link-invalid");
    world.state.providers = [{ ...keycloak, enabled: false }];
    expect((await errorOf(service.previewLink(session, token))).message).toBe("oidc-link-provider-disabled");
  });
});

describe("OidcConnectedLoginService.confirmLink (#177 criteria 10, 11, 13 and 14)", () => {
  it("creates the link for the signed-in user with the provider email", async () => {
    await expect(service.confirmLink(session, await pendingToken())).resolves.toEqual({ status: "linked" });

    expect(world.queries.createLink).toHaveBeenCalledWith({
      userId: USER_ID,
      provider: "oidc-kc",
      providerAccountId: "kc-sub-1",
      providerEmail: "maria@corp.example",
    });
  });

  it("reads every check inside the user lock", async () => {
    await service.confirmLink(session, await pendingToken());

    const lockOrder = vi.mocked(world.deps.connectedLoginRepository.withUserLock).mock.invocationCallOrder[0];
    for (const query of [
      world.queries.findProviderEnabledForShare,
      world.queries.findOwnerUserId,
      world.queries.findLinksByUserId,
    ]) {
      expect(query.mock.invocationCallOrder[0]).toBeGreaterThan(lockOrder);
    }
  });

  it("allows a link next to another provider that sends the same email (design criterion 30)", async () => {
    world.state.links = [link("acc_ak", "oidc-ak", { providerEmail: "maria@corp.example" })];

    await expect(service.confirmLink(session, await pendingToken())).resolves.toEqual({ status: "linked" });
    expect(world.state.links).toHaveLength(2);
  });

  it("reports an identity that is already the user's as already linked, and writes nothing", async () => {
    world.state.links = [link("acc_kc", "oidc-kc", { providerAccountId: "kc-sub-1" })];

    await expect(service.confirmLink(session, await pendingToken())).resolves.toEqual({
      status: "already-linked",
    });
    expect(world.queries.createLink).not.toHaveBeenCalled();
  });

  it("rejects an impersonated session before it reads the token", async () => {
    const error = await errorOf(service.confirmLink(impersonated, "not-even-a-token"));

    expect(error.code).toBe(ErrorCode.Forbidden);
    expect(error.message).toBe("oidc-link-not-allowed");
    expect(world.deps.connectedLoginRepository.withUserLock).not.toHaveBeenCalled();
  });

  it.each([
    ["an expired or broken token", async () => "not-a-token"],
    ["a token made for another user", () => pendingToken({ userId: OTHER_USER_ID })],
    [
      "a token made with another secret",
      () =>
        encodeOidcLinkToken(
          { userId: USER_ID, provider: "oidc-kc", providerAccountId: "s", providerEmail: "a@b.co" },
          "other-secret-0123456789"
        ),
    ],
  ])("rejects %s with the same message, and writes nothing", async (_label, makeToken) => {
    const error = await errorOf(service.confirmLink(session, await makeToken()));

    expect(error.code).toBe(ErrorCode.BadRequest);
    expect(error.message).toBe("oidc-link-invalid");
    expect(world.queries.createLink).not.toHaveBeenCalled();
  });

  it.each([
    ["a disabled provider", () => world.state.providers.splice(0, 1, { ...keycloak, enabled: false })],
    ["a removed provider", () => world.state.providers.splice(0, 1)],
  ])("rejects %s and writes nothing", async (_label, change) => {
    const token = await pendingToken();
    change();

    expect((await errorOf(service.confirmLink(session, token))).message).toBe("oidc-link-provider-disabled");
    expect(world.queries.createLink).not.toHaveBeenCalled();
  });

  it("rejects an identity that another user holds, and changes nothing on either user", async () => {
    world.state.owners.set(world.keyOf("oidc-kc", "kc-sub-1"), OTHER_USER_ID);

    expect((await errorOf(service.confirmLink(session, await pendingToken()))).message).toBe(
      "oidc-link-already-linked"
    );
    expect(world.queries.createLink).not.toHaveBeenCalled();
    expect(world.queries.deleteLink).not.toHaveBeenCalled();
  });

  it("rejects a second identity at a provider the user is already linked to", async () => {
    world.state.links = [link("acc_kc", "oidc-kc", { providerAccountId: "kc-sub-OLD" })];

    expect((await errorOf(service.confirmLink(session, await pendingToken()))).message).toBe(
      "oidc-link-provider-already-linked"
    );
    expect(world.queries.createLink).not.toHaveBeenCalled();
  });

  it("reads the owner again after a unique violation: another user's row is already-linked", async () => {
    world.state.takenBy = OTHER_USER_ID;

    expect((await errorOf(service.confirmLink(session, await pendingToken()))).message).toBe(
      "oidc-link-already-linked"
    );
  });

  it("reads the owner again after a unique violation: the user's own row is success", async () => {
    world.state.takenBy = USER_ID;

    await expect(service.confirmLink(session, await pendingToken())).resolves.toEqual({
      status: "already-linked",
    });
  });

  it("rejects a confirm for a user that no longer exists", async () => {
    world.state.userExists = false;

    expect((await errorOf(service.confirmLink(session, await pendingToken()))).message).toBe(
      "oidc-link-invalid"
    );
  });

  it("fails clearly when no token secret is configured", async () => {
    service = new OidcConnectedLoginService(world.deps, { linkTokenSecret: undefined });

    await expect(startLink()).rejects.toThrow("NEXTAUTH_SECRET is required");
  });
});
