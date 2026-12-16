// @vitest-environment node

import { encodeOidcLinkToken } from "@calcom/features/auth/oidc/lib/oidcLinkToken";
import {
  type OidcConnectedLoginLockedQueries,
  PrismaOidcConnectedLoginRepository,
} from "@calcom/features/auth/oidc/repositories/PrismaOidcConnectedLoginRepository";
import { PrismaOidcProviderRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import {
  BLOCK_CHECK_MS,
  createConnectedLoginFixtures,
  deferred,
  sleep,
  track,
} from "@calcom/features/auth/oidc/testing/connectedLoginFixtures";
import { ErrorCode } from "@calcom/lib/errorCodes";
import type { ErrorWithCode } from "@calcom/lib/errors";
import { prisma } from "@calcom/prisma";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OidcConnectedLoginService } from "./OidcConnectedLoginService";
import { OidcSignInService } from "./OidcSignInService";

vi.mock("@calcom/lib/logger", () => ({
  default: { getSubLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) },
}));

const fixtures = createConnectedLoginFixtures(prisma, "it177-svc");
const SECRET = "integration-test-secret-0123456789";
const providerRepository = new PrismaOidcProviderRepository(prisma);

type PausePoint = "before-commit" | "before-insert";

/**
 * The real repository, except that the next locked operation can be held open at a chosen point. This
 * is how the tests make two operations overlap without relying on timing alone (#177 criterion 27):
 * - "before-commit": after its work, so it keeps its locks while the second operation starts;
 * - "before-insert": after its checks and before its insert, the window in which a login through the
 *   login path can write the same (provider, sub).
 */
class PausableRepository extends PrismaOidcConnectedLoginRepository {
  private pause: {
    at: PausePoint;
    reached: ReturnType<typeof deferred>;
    release: ReturnType<typeof deferred>;
  } | null = null;

  pauseNextLockedOperation(at: PausePoint = "before-commit") {
    const pause = { at, reached: deferred(), release: deferred() };
    this.pause = pause;
    return { reached: pause.reached.promise, release: pause.release.resolve };
  }

  override async withUserLock<T>(
    userId: number,
    work: (queries: OidcConnectedLoginLockedQueries) => Promise<T>
  ) {
    const pause = this.pause;
    this.pause = null;
    return super.withUserLock(userId, async (queries) => {
      if (pause?.at === "before-insert") {
        const insert = queries.createLink.bind(queries);
        queries.createLink = async (data) => {
          pause.reached.resolve();
          await pause.release.promise;
          return insert(data);
        };
      }
      const result = await work(queries);
      if (pause?.at === "before-commit") {
        pause.reached.resolve();
        await pause.release.promise;
      }
      return result;
    });
  }
}

const repository = new PausableRepository(prisma);
const service = new OidcConnectedLoginService(
  { connectedLoginRepository: repository, providerRepository },
  { isGoogleLoginEnabled: false, isOutlookLoginEnabled: false, linkTokenSecret: SECRET }
);

function tokenFor(userId: number, accountProvider: string, sub: string) {
  return encodeOidcLinkToken(
    { userId, provider: accountProvider, providerAccountId: sub, providerEmail: `${sub}@idp.example` },
    SECRET
  );
}

/** An admin's disable in progress: the provider row is updated and locked until `release`. */
async function holdAdminDisable(providerId: string) {
  const reached = deferred();
  const release = deferred();
  const committed = prisma.$transaction(
    async (tx) => {
      await tx.oidcProvider.update({ where: { id: providerId }, data: { enabled: false } });
      reached.resolve();
      await release.promise;
    },
    { timeout: 20_000 }
  );
  await reached.promise;
  return { release: release.resolve, committed };
}

/** Starts `first`, holds it open before its commit, starts `second`, checks it waits, then releases. */
async function overlap<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
  const pause = repository.pauseNextLockedOperation();
  const firstRun = first().then(
    (value) => ({ ok: true as const, value }),
    (error: ErrorWithCode) => ({ ok: false as const, error })
  );
  await pause.reached;
  const secondRun = track(
    second().then(
      (value) => ({ ok: true as const, value }),
      (error: ErrorWithCode) => ({ ok: false as const, error })
    )
  );
  await sleep(BLOCK_CHECK_MS);
  const secondWaited = !secondRun.state.settled;
  pause.release();
  return { first: await firstRun, second: await secondRun.tracked, secondWaited };
}

afterEach(async () => {
  await fixtures.cleanup();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("OidcConnectedLoginService against PostgreSQL: unlink (#177 criterion 16)", () => {
  it("lets exactly one of two unlinks at the same time remove a link when the other link must stay", async () => {
    const userId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider();
    const authentik = await fixtures.createProvider();
    const keycloakLink = await fixtures.createLink(userId, keycloak.accountProvider, fixtures.sub());
    const authentikLink = await fixtures.createLink(userId, authentik.accountProvider, fixtures.sub());
    const session = { userId, isImpersonated: false };

    const result = await overlap(
      () => service.unlink(session, keycloakLink),
      () => service.unlink(session, authentikLink)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(result.second.ok).toBe(false);
    expect(!result.second.ok && result.second.error.message).toBe("oidc-unlink-last-method");
    expect(await fixtures.linksOf(userId)).toEqual([
      expect.objectContaining({ id: authentikLink, provider: authentik.accountProvider }),
    ]);
  });

  it("deletes a row unlinked twice at the same time once, and the second request gets not found", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const keycloakLink = await fixtures.createLink(userId, keycloak.accountProvider, fixtures.sub());
    const session = { userId, isImpersonated: false };

    const result = await overlap(
      () => service.unlink(session, keycloakLink),
      () => service.unlink(session, keycloakLink)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(!result.second.ok && result.second.error.code).toBe(ErrorCode.NotFound);
    expect(await fixtures.linksOf(userId)).toEqual([]);
  });

  it("does not count a link to a disabled provider as the remaining method", async () => {
    const userId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider();
    const authentik = await fixtures.createProvider({ enabled: false });
    const keycloakLink = await fixtures.createLink(userId, keycloak.accountProvider, fixtures.sub());
    await fixtures.createLink(userId, authentik.accountProvider, fixtures.sub());

    await expect(service.unlink({ userId, isImpersonated: false }, keycloakLink)).rejects.toMatchObject({
      message: "oidc-unlink-last-method",
    });
    expect(await fixtures.linksOf(userId)).toHaveLength(2);
  });

  // The unlink only ever touches oidc-* rows. The user has a password, so a refusal here can only come
  // from that rule and not from the last-usable-method rule (#177 criterion 20).
  it.each([
    "google",
    "azure-ad",
  ])("returns not found for the user's own %s Account row and leaves the row unchanged", async (nonOidcProvider) => {
    const userId = await fixtures.createUser({ password: true, identityProvider: "CAL" });
    const keycloak = await fixtures.createProvider();
    const keycloakSub = fixtures.sub();
    await fixtures.createLink(userId, keycloak.accountProvider, keycloakSub);
    const { id: accountId } = await prisma.account.create({
      data: {
        userId,
        type: "oauth",
        provider: nonOidcProvider,
        providerAccountId: fixtures.sub(),
        access_token: "test-access-token",
        refresh_token: "test-refresh-token",
        expires_at: 1_900_000_000,
        scope: "openid email",
        id_token: "test-id-token",
      },
      select: { id: true },
    });
    const accountFields = {
      id: true,
      userId: true,
      type: true,
      provider: true,
      providerAccountId: true,
      providerEmail: true,
      access_token: true,
      refresh_token: true,
      expires_at: true,
      scope: true,
      id_token: true,
      createdAt: true,
    } as const;
    const before = await prisma.account.findUniqueOrThrow({
      where: { id: accountId },
      select: accountFields,
    });

    const error = await service.unlink({ userId, isImpersonated: false }, accountId).then(
      () => null,
      (caught: ErrorWithCode) => caught
    );

    expect(error?.code).toBe(ErrorCode.NotFound);
    expect(error?.message).toBe("oidc-unlink-not-found");
    await expect(
      prisma.account.findUniqueOrThrow({ where: { id: accountId }, select: accountFields })
    ).resolves.toEqual(before);
    expect(await fixtures.linksOf(userId)).toEqual([
      expect.objectContaining({ provider: keycloak.accountProvider, providerAccountId: keycloakSub }),
    ]);
  });

  it("lists a removed provider's link and keeps it from counting", async () => {
    const userId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider({ displayName: "Keycloak" });
    await fixtures.createLink(userId, keycloak.accountProvider, fixtures.sub());
    await fixtures.createLink(userId, `oidc-${fixtures.run}-removed`, fixtures.sub());

    const result = await service.list({ userId, isImpersonated: false });

    expect(result.rows.map((row) => [row.displayName, row.state, row.canUnlink])).toEqual([
      ["Keycloak", "enabled", false],
      [null, "removed", true],
    ]);
  });
});

describe("OidcConnectedLoginService against PostgreSQL: confirm (#177 criteria 14, 16 and 17)", () => {
  it("creates one row for the same identity confirmed twice at the same time, and both succeed", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const sub = fixtures.sub();
    const token = await tokenFor(userId, keycloak.accountProvider, sub);
    const session = { userId, isImpersonated: false };

    const result = await overlap(
      () => service.confirmLink(session, token),
      () => service.confirmLink(session, token)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first).toEqual({ ok: true, value: { status: "linked" } });
    expect(result.second).toEqual({ ok: true, value: { status: "already-linked" } });
    expect(await fixtures.linksOf(userId)).toEqual([expect.objectContaining({ providerAccountId: sub })]);
  });

  it("creates one link for two identities of the same provider confirmed at the same time", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const firstSub = fixtures.sub();
    const session = { userId, isImpersonated: false };
    const firstToken = await tokenFor(userId, keycloak.accountProvider, firstSub);
    const secondToken = await tokenFor(userId, keycloak.accountProvider, fixtures.sub());

    const result = await overlap(
      () => service.confirmLink(session, firstToken),
      () => service.confirmLink(session, secondToken)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(!result.second.ok && result.second.error.message).toBe("oidc-link-provider-already-linked");
    expect(await fixtures.linksOf(userId)).toEqual([
      expect.objectContaining({ providerAccountId: firstSub }),
    ]);
  });

  it("gives a confirm and then an unlink at the same time the result of running them in that order", async () => {
    const userId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider();
    const authentik = await fixtures.createProvider();
    const keycloakLink = await fixtures.createLink(userId, keycloak.accountProvider, fixtures.sub());
    const authentikSub = fixtures.sub();
    const token = await tokenFor(userId, authentik.accountProvider, authentikSub);
    const session = { userId, isImpersonated: false };

    const result = await overlap(
      () => service.confirmLink(session, token),
      () => service.unlink(session, keycloakLink)
    );

    // In order: the confirm adds Authentik, then the unlink may remove Keycloak because Authentik remains.
    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(result.second.ok).toBe(true);
    expect(await fixtures.linksOf(userId)).toEqual([
      expect.objectContaining({ provider: authentik.accountProvider, providerAccountId: authentikSub }),
    ]);
  });

  it("gives an unlink and then a confirm at the same time the result of running them in that order", async () => {
    const userId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider();
    const authentik = await fixtures.createProvider();
    const keycloakSub = fixtures.sub();
    const keycloakLink = await fixtures.createLink(userId, keycloak.accountProvider, keycloakSub);
    const authentikSub = fixtures.sub();
    const token = await tokenFor(userId, authentik.accountProvider, authentikSub);
    const session = { userId, isImpersonated: false };

    const result = await overlap(
      () => service.unlink(session, keycloakLink),
      () => service.confirmLink(session, token)
    );

    // In order: Keycloak is still the only login when the unlink runs, so it is refused. The confirm
    // then adds Authentik, and both links remain.
    expect(result.secondWaited).toBe(true);
    expect(!result.first.ok && result.first.error.message).toBe("oidc-unlink-last-method");
    expect(result.second).toEqual({ ok: true, value: { status: "linked" } });
    expect(await fixtures.linksOf(userId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: keycloak.accountProvider, providerAccountId: keycloakSub }),
        expect.objectContaining({ provider: authentik.accountProvider, providerAccountId: authentikSub }),
      ])
    );
    expect(await fixtures.linksOf(userId)).toHaveLength(2);
  });

  it("creates one link when two users confirm the same identity at the same time", async () => {
    const firstUserId = await fixtures.createUser({ password: true });
    const secondUserId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const sub = fixtures.sub();
    const firstToken = await tokenFor(firstUserId, keycloak.accountProvider, sub);
    const secondToken = await tokenFor(secondUserId, keycloak.accountProvider, sub);

    const result = await overlap(
      () => service.confirmLink({ userId: firstUserId, isImpersonated: false }, firstToken),
      () => service.confirmLink({ userId: secondUserId, isImpersonated: false }, secondToken)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(!result.second.ok && result.second.error.message).toBe("oidc-link-already-linked");
    expect(await fixtures.accountsAt(keycloak.accountProvider)).toEqual([{ userId: firstUserId }]);
    expect(await fixtures.linksOf(secondUserId)).toEqual([]);
  });

  it("rejects a confirm for an identity that a login already wrote for another user", async () => {
    const userId = await fixtures.createUser({ password: true });
    const otherUserId = await fixtures.createUser();
    const keycloak = await fixtures.createProvider();
    const sub = fixtures.sub();
    await fixtures.createLink(otherUserId, keycloak.accountProvider, sub);

    await expect(
      service.confirmLink(
        { userId, isImpersonated: false },
        await tokenFor(userId, keycloak.accountProvider, sub)
      )
    ).rejects.toMatchObject({ message: "oidc-link-already-linked" });
    expect(await fixtures.linksOf(userId)).toEqual([]);
  });

  it("makes an admin's disable wait for a confirm in progress, and the disable keeps the link", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const sub = fixtures.sub();
    const token = await tokenFor(userId, keycloak.accountProvider, sub);

    const result = await overlap(
      () => service.confirmLink({ userId, isImpersonated: false }, token),
      () => providerRepository.setEnabled(keycloak.id, false, 1)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(await fixtures.linksOf(userId)).toEqual([expect.objectContaining({ providerAccountId: sub })]);
    expect((await providerRepository.findById(keycloak.id))?.enabled).toBe(false);
  });

  it("makes a confirm wait for an admin's disable in progress, then writes nothing", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const token = await tokenFor(userId, keycloak.accountProvider, fixtures.sub());
    const admin = await holdAdminDisable(keycloak.id);

    const confirm = track(service.confirmLink({ userId, isImpersonated: false }, token));
    await sleep(BLOCK_CHECK_MS);
    expect(confirm.state.settled).toBe(false);

    admin.release();
    await admin.committed;
    await expect(confirm.tracked).rejects.toMatchObject({ message: "oidc-link-provider-disabled" });
    expect(await fixtures.linksOf(userId)).toEqual([]);
  });

  it("keeps the guarded delete from removing a provider whose link committed during its disable", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const token = await tokenFor(userId, keycloak.accountProvider, fixtures.sub());

    await overlap(
      () => service.confirmLink({ userId, isImpersonated: false }, token),
      () => providerRepository.setEnabled(keycloak.id, false, 1)
    );

    await expect(providerRepository.deleteIfDisabledAndUnlinked(keycloak.id)).resolves.toEqual({
      deleted: false,
      reason: "linked_users",
      linkedUserCount: 1,
    });
    expect(await fixtures.linksOf(userId)).toHaveLength(1);
  });

  it("makes deleteWithAccounts wait for a confirm in progress and leaves no row behind", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const token = await tokenFor(userId, keycloak.accountProvider, fixtures.sub());

    const result = await overlap(
      () => service.confirmLink({ userId, isImpersonated: false }, token),
      () => providerRepository.deleteWithAccounts(keycloak.id)
    );

    expect(result.secondWaited).toBe(true);
    expect(result.first.ok).toBe(true);
    expect(result.second.ok).toBe(true);
    expect(await fixtures.accountsAt(keycloak.accountProvider)).toEqual([]);
  });

  it("rejects a confirm for a provider that was removed before it", async () => {
    const userId = await fixtures.createUser({ password: true });
    const keycloak = await fixtures.createProvider();
    const token = await tokenFor(userId, keycloak.accountProvider, fixtures.sub());
    await providerRepository.deleteWithAccounts(keycloak.id);

    await expect(service.confirmLink({ userId, isImpersonated: false }, token)).rejects.toMatchObject({
      message: "oidc-link-provider-disabled",
    });
    expect(await fixtures.linksOf(userId)).toEqual([]);
  });

  it("stores the provider email and a date, and changes nothing else on the user (criterion 14)", async () => {
    const userId = await fixtures.createUser({ password: true, identityProvider: "CAL" });
    const keycloak = await fixtures.createProvider();
    const sub = fixtures.sub();
    const userFields = {
      email: true,
      identityProvider: true,
      twoFactorEnabled: true,
      password: { select: { hash: true } },
    };
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: userFields });

    await service.confirmLink(
      { userId, isImpersonated: false },
      await tokenFor(userId, keycloak.accountProvider, sub)
    );

    const [row] = await service.list({ userId, isImpersonated: false }).then((list) => list.rows);
    expect(row.providerEmail).toBe(`${sub}@idp.example`);
    expect(row.linkedAt).toBeInstanceOf(Date);
    await expect(
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: userFields })
    ).resolves.toEqual(before);
  });
});

// The real login path (#175), racing a confirm for the same (provider, sub) from another user. The login
// path writes its user and Account row in one nested create, so the confirm is the side that is held.
describe("OidcConnectedLoginService against PostgreSQL: login path and confirm (#177 criterion 17)", () => {
  const signInService = new OidcSignInService({
    providerRepository,
    signInRepository: new PrismaOidcSignInRepository(prisma),
    featureRepository: { checkIfFeatureIsEnabledGlobally: async () => false },
  });

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "false");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const signInAsNewUser = (accountProvider: string, sub: string) =>
    signInService.signIn({
      provider: accountProvider,
      providerAccountId: sub,
      claims: { sub, email: `${fixtures.run}-login@idp.example`, email_verified: true, name: "Login User" },
    });

  const userFields = {
    email: true,
    identityProvider: true,
    twoFactorEnabled: true,
    password: { select: { hash: true } },
  } as const;

  it("rejects a confirm when a login writes the identity after the confirm's checks, and changes nothing on the confirming user", async () => {
    const userId = await fixtures.createUser({ password: true, identityProvider: "CAL" });
    const keycloak = await fixtures.createProvider({ allowSignup: true });
    const sub = fixtures.sub();
    const token = await tokenFor(userId, keycloak.accountProvider, sub);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: userFields });

    const pause = repository.pauseNextLockedOperation("before-insert");
    const confirm = track(service.confirmLink({ userId, isImpersonated: false }, token));
    await pause.reached;

    // The confirm has found no owner and holds its locks. The login path does not wait for them.
    const login = await signInAsNewUser(keycloak.accountProvider, sub);
    expect(login).toMatchObject({ allowed: true, isNewUser: true });
    expect(confirm.state.settled).toBe(false);

    pause.release();
    await expect(confirm.tracked).rejects.toMatchObject({ message: "oidc-link-already-linked" });

    const loginUserId = login.allowed ? login.user.id : null;
    expect(await fixtures.accountsAt(keycloak.accountProvider)).toEqual([{ userId: loginUserId }]);
    expect(await fixtures.linksOf(userId)).toEqual([]);
    await expect(
      prisma.user.findUniqueOrThrow({ where: { id: userId }, select: userFields })
    ).resolves.toEqual(before);
  });

  it("makes a login wait for a confirm that wrote the identity, then leaves no second user behind", async () => {
    const userId = await fixtures.createUser({ password: true, identityProvider: "CAL" });
    const keycloak = await fixtures.createProvider({ allowSignup: true });
    const sub = fixtures.sub();
    const token = await tokenFor(userId, keycloak.accountProvider, sub);

    const result = await overlap(
      () => service.confirmLink({ userId, isImpersonated: false }, token),
      () => signInAsNewUser(keycloak.accountProvider, sub)
    );

    // The login's insert waits on the unique index for the confirm's row, and fails once it commits.
    expect(result.secondWaited).toBe(true);
    expect(result.first).toEqual({ ok: true, value: { status: "linked" } });
    expect(result.second).toEqual({ ok: true, value: { allowed: false, error: "oidc-account-exists" } });
    expect(await fixtures.accountsAt(keycloak.accountProvider)).toEqual([{ userId }]);
    expect(await prisma.user.count({ where: { email: `${fixtures.run}-login@idp.example` } })).toBe(0);
  });
});
