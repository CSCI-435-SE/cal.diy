import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const log = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    silly: vi.fn(),
  };
  // A plain function, not vi.fn(): the service creates its logger when it is imported, before any
  // beforeEach, and resetAllMocks would otherwise make getSubLogger return undefined.
  const getSubLogger = () => log;
  return {
    log: { ...log, getSubLogger },
    getUserSession: vi.fn(),
    getService: vi.fn(),
    captureException: vi.fn(),
  };
});

vi.mock("@calcom/features/auth/lib/userFromSessionUtils", () => ({ getUserSession: mocks.getUserSession }));
vi.mock("@sentry/nextjs", () => ({ setUser: vi.fn(), captureException: mocks.captureException }));
vi.mock("@calcom/lib/logger", () => ({ default: mocks.log }));
vi.mock("@calcom/features/auth/oidc/di/OidcProviderService.container", () => ({
  getOidcProviderService: mocks.getService,
}));

import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import { OidcProviderService } from "@calcom/features/auth/oidc/services/OidcProviderService";
import { WEBAPP_URL } from "@calcom/lib/constants";
import type { OidcProviderDto } from "@calcom/lib/dto/OidcProviderDto";
import { ErrorWithCode } from "@calcom/lib/errors";
import { Prisma } from "@calcom/prisma/client";
import type { inferRouterContext } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import superjson from "superjson";
import { onErrorHandler } from "../../../../onErrorHandler";
import { createCallerFactory } from "../../../../trpc";
import { adminRouter } from "../_router";

const KEY = "0123456789abcdef0123456789abcdef";
const SECRET = "plaintext-client-secret-value";
const ADMIN_ID = 7;
const ISSUER = "https://idp.example.com/realms/cal";
const NEW_ISSUER = "https://other.example.com/realms/cal";

const providerRepository = {
  list: vi.fn(),
  findById: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateIfUnchanged: vi.fn(),
  setEnabled: vi.fn(),
  setEnabledIfIssuerUnchanged: vi.fn(),
  deleteIfDisabledAndUnlinked: vi.fn(),
};
const discoveryService = { testDiscovery: vi.fn() };

const createCaller = createCallerFactory(adminRouter);
// The session is mocked, so the context needs nothing the middlewares would read from a request.
const CONTEXT = { locale: "en" } as unknown as inferRouterContext<typeof adminRouter>;
const caller = () => createCaller(CONTEXT).oidcProviders;

const validCreateInput = {
  displayName: "Keycloak",
  issuer: ISSUER,
  clientId: "cal-diy",
  clientSecret: SECRET,
};

function providerRow(overrides: Partial<OidcProviderDto> = {}): OidcProviderDto {
  return {
    id: "prov_1",
    displayName: "Keycloak",
    issuer: ISSUER,
    clientId: "cal-diy",
    scopes: "openid email profile",
    allowSignup: false,
    allowedDomains: [],
    enabled: false,
    position: 0,
    createdAt: new Date("2026-12-14T00:00:00Z"),
    updatedAt: new Date("2026-12-14T00:00:00Z"),
    ...overrides,
  };
}

function loginAs(role: "ADMIN" | "USER") {
  mocks.getUserSession.mockResolvedValue({
    user: { id: ADMIN_ID, role },
    session: { user: { id: ADMIN_ID } },
  });
}

function expectNoRepositoryOrDiscoveryCall() {
  for (const method of Object.values(providerRepository)) {
    expect(method).not.toHaveBeenCalled();
  }
  expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
}

// The ciphertext has a random IV, so it is read back from what the service handed the repository.
function ciphertextsWritten(): string[] {
  const writes = [
    ...providerRepository.create.mock.calls.map(([data]) => data),
    ...providerRepository.update.mock.calls.map(([, data]) => data),
    ...providerRepository.updateIfUnchanged.mock.calls.map(([, , data]) => data),
  ];
  return writes.flatMap((data) => (data?.clientSecretEncrypted ? [data.clientSecretEncrypted] : []));
}

// inspect, unlike JSON.stringify, prints an error's message, stack, cause chain and own properties.
function expectNoSecretIn(value: unknown) {
  const text = typeof value === "string" ? value : inspect(value, { depth: 20 });
  for (const secret of [SECRET, ...ciphertextsWritten()]) {
    expect(text).not.toContain(secret);
  }
}

async function callOverHttp(path: string, input?: unknown) {
  const url = `http://localhost/api/trpc/admin/oidcProviders.${path}`;
  const request =
    input === undefined
      ? new Request(url)
      : new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(superjson.serialize(input)),
        });
  const response = await fetchRequestHandler({
    endpoint: "/api/trpc/admin",
    req: request,
    router: adminRouter,
    createContext: () => CONTEXT,
    // The handler the app's admin endpoint uses: it sends every 5xx error to the log and to Sentry.
    onError: ({ error }) => onErrorHandler({ error }),
  });
  const text = await response.text();
  const body = JSON.parse(text);
  return { status: response.status, text, error: body.error?.json, data: body.result?.data?.json };
}

const PROCEDURE_CALLS = {
  list: () => caller().list(),
  create: () => caller().create(validCreateInput),
  update: () => caller().update({ id: "prov_1", displayName: "x" }),
  setEnabled: () => caller().setEnabled({ id: "prov_1", enabled: true }),
  delete: () => caller().delete({ id: "prov_1" }),
  testDiscovery: () => caller().testDiscovery({ issuer: ISSUER }),
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CALENDSO_ENCRYPTION_KEY", KEY);
  mocks.getService.mockReturnValue(new OidcProviderService({ providerRepository, discoveryService }));
  loginAs("ADMIN");
  providerRepository.list.mockResolvedValue([]);
  providerRepository.findById.mockResolvedValue(providerRow());
  providerRepository.create.mockImplementation(async (data) => providerRow({ ...data, id: "prov_new" }));
  providerRepository.update.mockImplementation(async (id, data) => providerRow({ id, ...data }));
  providerRepository.updateIfUnchanged.mockImplementation(async (id, _expected, data) =>
    providerRow({ id, ...data })
  );
  providerRepository.setEnabled.mockImplementation(async (id, enabled) => providerRow({ id, enabled }));
  providerRepository.setEnabledIfIssuerUnchanged.mockImplementation(async (id, _issuer, enabled) =>
    providerRow({ id, enabled })
  );
  providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({ deleted: true });
  discoveryService.testDiscovery.mockResolvedValue({ status: "ok" });
});

describe("viewer.admin.oidcProviders", () => {
  describe("authorization", () => {
    it.each(
      Object.entries(PROCEDURE_CALLS)
    )("returns UNAUTHORIZED to a non-admin for %s, without reading or changing a provider", async (_, call) => {
      loginAs("USER");

      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expectNoRepositoryOrDiscoveryCall();
    });

    it.each(
      Object.entries(PROCEDURE_CALLS)
    )("returns UNAUTHORIZED with no logged-in user for %s", async (_, call) => {
      mocks.getUserSession.mockResolvedValue({ user: null, session: null });

      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expectNoRepositoryOrDiscoveryCall();
    });

    it("answers a non-admin HTTP request with 401 and no provider data", async () => {
      loginAs("USER");
      providerRepository.list.mockResolvedValue([providerRow()]);

      const response = await callOverHttp("list");

      expect(response.status).toBe(401);
      expect(response.error.data.code).toBe("UNAUTHORIZED");
      expect(response.text).not.toContain(ISSUER);
      expectNoRepositoryOrDiscoveryCall();
    });
  });

  describe("list", () => {
    it("returns the providers with their callback URLs and the encryption key status", async () => {
      providerRepository.list.mockResolvedValue([providerRow()]);

      const result = await caller().list();

      expect(result.encryptionKeyStatus).toBe("ok");
      expect(result.providers).toEqual([
        expect.objectContaining({ id: "prov_1", callbackUrl: `${WEBAPP_URL}/api/auth/callback/oidc-prov_1` }),
      ]);
    });
  });

  describe("create", () => {
    it("saves a disabled provider with an encrypted secret, recording the admin, and returns no secret", async () => {
      const result = await caller().create(validCreateInput);

      const data = providerRepository.create.mock.calls[0][0];
      expect(data).toMatchObject({ enabled: false, updatedById: ADMIN_ID, issuer: ISSUER });
      expect(data).not.toHaveProperty("clientSecret");
      expect(data.clientSecretEncrypted).toEqual(expect.any(String));
      expect(result).toMatchObject({ id: "prov_new", enabled: false });
      expect(result.callbackUrl).toBe(`${WEBAPP_URL}/api/auth/callback/oidc-prov_new`);
      expect(result).not.toHaveProperty("clientSecret");
      expect(result).not.toHaveProperty("clientSecretEncrypted");
      expectNoSecretIn(result);
    });

    it("rejects an unknown setting such as enabled without saving", async () => {
      await expect(caller().create({ ...validCreateInput, enabled: true } as never)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expectNoRepositoryOrDiscoveryCall();
    });
  });

  describe("update", () => {
    it("passes the id and the changes, keeps the stored secret for an empty field, and records the admin", async () => {
      await caller().update({ id: "prov_1", displayName: "  Company SSO ", clientSecret: "" });

      expect(providerRepository.update).toHaveBeenCalledWith("prov_1", {
        displayName: "Company SSO",
        updatedById: ADMIN_ID,
      });
    });

    it("rejects an update with no id, or with an unknown setting, without saving", async () => {
      await expect(caller().update({ displayName: "x" } as never)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      await expect(caller().update({ id: "prov_1", enabled: true } as never)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expectNoRepositoryOrDiscoveryCall();
    });

    it("returns the structured discovery result, saving nothing, when an enabled provider's new issuer fails", async () => {
      providerRepository.findById.mockResolvedValue(providerRow({ enabled: true }));
      discoveryService.testDiscovery.mockResolvedValue({ status: "issuer_mismatch" });

      const result = await caller().update({ id: "prov_1", issuer: NEW_ISSUER });

      expect(result).toMatchObject({ saved: false, discovery: { status: "issuer_mismatch" } });
      expect(result.provider.issuer).toBe(ISSUER);
      expect(providerRepository.updateIfUnchanged).not.toHaveBeenCalled();
    });
  });

  describe("setEnabled", () => {
    it("enables a provider after the server-side discovery check, recording the admin", async () => {
      const result = await caller().setEnabled({ id: "prov_1", enabled: true });

      expect(discoveryService.testDiscovery).toHaveBeenCalledWith(ISSUER);
      expect(providerRepository.setEnabledIfIssuerUnchanged).toHaveBeenCalledWith(
        "prov_1",
        ISSUER,
        true,
        ADMIN_ID
      );
      expect(result).toMatchObject({ saved: true, discovery: { status: "ok" } });
    });

    it("returns the failed discovery result and leaves the provider disabled", async () => {
      discoveryService.testDiscovery.mockResolvedValue({ status: "unreachable" });

      const result = await caller().setEnabled({ id: "prov_1", enabled: true });

      expect(result).toMatchObject({
        saved: false,
        provider: { enabled: false },
        discovery: { status: "unreachable" },
      });
      expect(providerRepository.setEnabledIfIssuerUnchanged).not.toHaveBeenCalled();
    });

    it("disables a provider without a discovery check", async () => {
      await caller().setEnabled({ id: "prov_1", enabled: false });

      expect(providerRepository.setEnabled).toHaveBeenCalledWith("prov_1", false, ADMIN_ID);
      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
    });
  });

  describe("delete", () => {
    it("deletes a disabled provider with no linked user", async () => {
      await expect(caller().delete({ id: "prov_1" })).resolves.toEqual({ deleted: true });
      expect(providerRepository.deleteIfDisabledAndUnlinked).toHaveBeenCalledWith("prov_1");
    });

    it("reports the linked user count instead of deleting", async () => {
      providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({
        deleted: false,
        reason: "linked_users",
        linkedUserCount: 4,
      });

      await expect(caller().delete({ id: "prov_1" })).resolves.toEqual({
        deleted: false,
        linkedUserCount: 4,
      });
    });
  });

  describe("testDiscovery", () => {
    it("tests an issuer that is not saved yet and changes no provider", async () => {
      discoveryService.testDiscovery.mockResolvedValue({ status: "unsupported_flow" });

      await expect(caller().testDiscovery({ issuer: NEW_ISSUER })).resolves.toEqual({
        status: "unsupported_flow",
      });
      expect(discoveryService.testDiscovery).toHaveBeenCalledWith(NEW_ISSUER);
      for (const method of Object.values(providerRepository)) {
        expect(method).not.toHaveBeenCalled();
      }
    });

    it("rejects a provider id in place of an issuer", async () => {
      await expect(caller().testDiscovery({ id: "prov_1" } as never)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
      expectNoRepositoryOrDiscoveryCall();
    });
  });

  describe("translation keys in HTTP error responses (#174)", () => {
    it("returns each invalid create field's key under its field name, and saves nothing", async () => {
      const response = await callOverHttp("create", {
        ...validCreateInput,
        displayName: "",
        issuer: "http://idp.example.com",
        allowedDomains: ["a@b.com"],
      });

      expect(response.status).toBe(400);
      expect(response.error.data.code).toBe("BAD_REQUEST");
      expect(response.error.data.zodError.fieldErrors).toEqual({
        displayName: [KEYS.displayNameRequired],
        issuer: [KEYS.issuerMustUseHttps],
        allowedDomains: [KEYS.allowedDomainIsEmail],
      });
      expectNoRepositoryOrDiscoveryCall();
    });

    it("returns an invalid update field's key under its own field name, not under a wrapper", async () => {
      const response = await callOverHttp("update", { id: "prov_1", scopes: "email" });

      expect(response.error.data.zodError.fieldErrors).toEqual({ scopes: [KEYS.scopesMissingOpenid] });
    });

    it("returns an invalid issuer's key from testDiscovery without making a request", async () => {
      const response = await callOverHttp("testDiscovery", { issuer: "https://user:pw@idp.example.com" });

      expect(response.error.data.zodError.fieldErrors).toEqual({ issuer: [KEYS.issuerHasCredentials] });
      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
    });

    it.each([
      [
        "the provider limit",
        "create",
        validCreateInput,
        () =>
          providerRepository.list.mockResolvedValue(
            Array.from({ length: 10 }, (_, i) => providerRow({ id: `p${i}` }))
          ),
        400,
        KEYS.limitReached,
      ],
      [
        "a duplicate issuer and client ID",
        "update",
        { id: "prov_1", clientId: "taken" },
        // What the repository makes of the unique-index error; its own tests cover that mapping.
        () =>
          providerRepository.update.mockRejectedValue(
            ErrorWithCode.Factory.BadRequest(KEYS.duplicateIssuerAndClientId)
          ),
        400,
        KEYS.duplicateIssuerAndClientId,
      ],
      [
        "an unknown provider",
        "setEnabled",
        { id: "missing", enabled: true },
        () => providerRepository.findById.mockResolvedValue(null),
        404,
        KEYS.notFound,
      ],
      [
        "deleting an enabled provider",
        "delete",
        { id: "prov_1" },
        () =>
          providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({
            deleted: false,
            reason: "enabled",
          }),
        400,
        KEYS.deleteEnabled,
      ],
    ] as const)("returns the key for %s as the error message, with its 4xx code, and reports no server error", async (_, path, input, arrange, status, key) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      arrange();

      const response = await callOverHttp(path, input);

      expect(response.status).toBe(status);
      expect(response.error.message).toBe(key);
      expect(consoleError).not.toHaveBeenCalled();
      expect(mocks.captureException).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });
  });

  describe("secret protection", () => {
    it("keeps the secret out of a successful create, update and list response", async () => {
      providerRepository.list.mockResolvedValue([providerRow()]);

      const created = await callOverHttp("create", validCreateInput);
      const updated = await callOverHttp("update", { id: "prov_1", clientSecret: SECRET });
      const listed = await callOverHttp("list");

      expect([created.status, updated.status, listed.status]).toEqual([200, 200, 200]);
      expect(ciphertextsWritten()).toHaveLength(2);
      for (const response of [created, updated, listed]) {
        expectNoSecretIn(response.text);
      }
    });

    it("keeps the secret out of a validation error response, and does not log or report it", async () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const response = await callOverHttp("create", { ...validCreateInput, issuer: "not a url" });

      expect(response.status).toBe(400);
      expectNoSecretIn(response.text);
      expect(consoleError).not.toHaveBeenCalled();
      expect(mocks.captureException).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it.each([
      ["create", validCreateInput, "create"],
      ["update", { id: "prov_1", clientSecret: SECRET }, "update"],
    ] as const)("returns a generic 500 from %s when the repository error prints the ciphertext, and logs and reports nothing secret", async (path, input, method) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      // Mirrors Prisma, which prints the values of the failed write in its message.
      providerRepository[method].mockImplementation(async (...args: unknown[]) => {
        const data = args[args.length - 1] as { clientSecretEncrypted?: string };
        throw new Prisma.PrismaClientKnownRequestError(
          `Write failed. data: { clientSecretEncrypted: "${data.clientSecretEncrypted}" }`,
          { code: "P2000", clientVersion: "test" }
        );
      });

      const response = await callOverHttp(path, input);

      expect(ciphertextsWritten()).toHaveLength(1);
      expect(response.status).toBe(500);
      expect(response.error.message).toBe(`Could not ${method} the OIDC provider`);
      expectNoSecretIn(response.text);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expectNoSecretIn(consoleError.mock.calls);
      expect(mocks.captureException).toHaveBeenCalledTimes(1);
      expectNoSecretIn(mocks.captureException.mock.calls);
      expectNoSecretIn([mocks.log.error.mock.calls, mocks.log.warn.mock.calls, mocks.log.info.mock.calls]);
      consoleError.mockRestore();
    });
  });
});
