import { WEBAPP_URL } from "@calcom/lib/constants";
import { symmetricDecrypt } from "@calcom/lib/crypto";
import type { OidcDiscoveryStatusDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import type { OidcProviderDto } from "@calcom/lib/dto/OidcProviderDto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { Prisma } from "@calcom/prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const { mockLog } = vi.hoisted(() => ({
  mockLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@calcom/lib/logger", () => ({
  default: { getSubLogger: () => mockLog },
}));

import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "../lib/oidcProviderErrorKeys";
import { MAX_OIDC_PROVIDERS } from "../lib/oidcProviderSchemas";
import { OidcProviderService } from "./OidcProviderService";

const KEY = "0123456789abcdef0123456789abcdef";
const SECRET = "plaintext-client-secret-value";
const CIPHERTEXT = "iv:ciphertext-of-the-client-secret";
const ADMIN_ID = 42;
const ISSUER = "http://localhost:8180/realms/cal-diy";
const NEW_ISSUER = "https://idp.example.com/realms/cal";
const FAILED_DISCOVERY_STATUSES: OidcDiscoveryStatusDto[] = [
  "unreachable",
  "not_discovery_document",
  "issuer_mismatch",
  "unsupported_flow",
];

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

const service = new OidcProviderService({ providerRepository, discoveryService });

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

function callbackUrl(id: string) {
  return `${WEBAPP_URL}/api/auth/callback/oidc-${id}`;
}

const validCreateInput = {
  displayName: "  Keycloak  ",
  issuer: ISSUER,
  clientId: "cal-diy",
  clientSecret: SECRET,
};

// The real ciphertext differs on every run (random IV), so it is read back from what the service wrote.
function ciphertextsWritten(): string[] {
  const writes = [
    ...providerRepository.create.mock.calls.map(([data]) => data),
    ...providerRepository.update.mock.calls.map(([, data]) => data),
    ...providerRepository.updateIfUnchanged.mock.calls.map(([, , data]) => data),
  ];
  return writes.flatMap((data) => (data?.clientSecretEncrypted ? [data.clientSecretEncrypted] : []));
}

// Checks the values only: a field error may name the clientSecret field, which is not a leak.
function expectNoSecretIn(value: unknown) {
  const text = JSON.stringify(value, (_, v) => (v instanceof Error ? { ...v, message: v.message } : v));
  for (const secret of [SECRET, CIPHERTEXT, ...ciphertextsWritten()]) {
    expect(text).not.toContain(secret);
  }
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to throw");
}

function expectNoWrite() {
  expect(providerRepository.create).not.toHaveBeenCalled();
  expect(providerRepository.update).not.toHaveBeenCalled();
  expect(providerRepository.updateIfUnchanged).not.toHaveBeenCalled();
  expect(providerRepository.setEnabled).not.toHaveBeenCalled();
  expect(providerRepository.setEnabledIfIssuerUnchanged).not.toHaveBeenCalled();
  expect(providerRepository.deleteIfDisabledAndUnlinked).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CALENDSO_ENCRYPTION_KEY", KEY);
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
  discoveryService.testDiscovery.mockResolvedValue({ status: "ok" });
});

// #152 requires that neither form of the secret reaches the logger, on any path, so every test checks it.
afterEach(() => {
  expectNoSecretIn([
    mockLog.error.mock.calls,
    mockLog.warn.mock.calls,
    mockLog.info.mock.calls,
    mockLog.debug.mock.calls,
  ]);
  vi.unstubAllEnvs();
});

describe("OidcProviderService", () => {
  describe("list", () => {
    it("returns the providers in repository order, each with its callback URL, and the key status", async () => {
      providerRepository.list.mockResolvedValue([
        providerRow({ id: "a", position: 0 }),
        providerRow({ id: "b", position: 1 }),
      ]);

      const result = await service.list();

      expect(result.encryptionKeyStatus).toBe("ok");
      expect(result.providers.map((p) => [p.id, p.position, p.callbackUrl])).toEqual([
        ["a", 0, callbackUrl("a")],
        ["b", 1, callbackUrl("b")],
      ]);
    });

    it.each([
      ["missing", ""],
      ["invalid_length", "too-short"],
    ])("still lists the providers when the key status is %s", async (status, key) => {
      vi.stubEnv("CALENDSO_ENCRYPTION_KEY", key);
      providerRepository.list.mockResolvedValue([providerRow()]);

      const result = await service.list();

      expect(result.encryptionKeyStatus).toBe(status);
      expect(result.providers).toHaveLength(1);
    });

    it("never passes on a secret field, even if a repository row carries one", async () => {
      providerRepository.list.mockResolvedValue([{ ...providerRow(), clientSecretEncrypted: CIPHERTEXT }]);

      const result = await service.list();

      expect(result.providers[0]).not.toHaveProperty("clientSecretEncrypted");
      expectNoSecretIn(result);
    });
  });

  describe("create", () => {
    it("saves a disabled provider with the defaults, the encrypted secret and the admin id", async () => {
      const result = await service.create(validCreateInput, ADMIN_ID);

      const data = providerRepository.create.mock.calls[0][0];
      expect(data).toEqual({
        displayName: "Keycloak",
        issuer: ISSUER,
        clientId: "cal-diy",
        clientSecretEncrypted: expect.any(String),
        scopes: "openid email profile",
        allowSignup: false,
        allowedDomains: [],
        position: 0,
        enabled: false,
        updatedById: ADMIN_ID,
      });
      expect(data).not.toHaveProperty("clientSecret");
      expect(data.clientSecretEncrypted).not.toContain(SECRET);
      expect(symmetricDecrypt(data.clientSecretEncrypted, KEY)).toBe(SECRET);
      expect(result.callbackUrl).toBe(callbackUrl("prov_new"));
      expect(result.enabled).toBe(false);
      expect(result).not.toHaveProperty("clientSecret");
      expect(result).not.toHaveProperty("clientSecretEncrypted");
      expectNoSecretIn(result);
    });

    it("does not need a discovery check to save", async () => {
      await service.create(validCreateInput, ADMIN_ID);

      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
      expect(providerRepository.create).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["an issuer that is not https", { issuer: "http://idp.example.com" }],
      ["an empty client secret", { clientSecret: "   " }],
      ["scopes without openid", { scopes: "email profile" }],
      ["an attempt to create it enabled", { enabled: true }],
      ["a setting the spec rules out", { trustUnverifiedEmail: true }],
    ])("rejects %s with field errors and saves nothing", async (_, overrides) => {
      const error = await captureError(() => service.create({ ...validCreateInput, ...overrides }, ADMIN_ID));

      expect(error).toBeInstanceOf(ZodError);
      expect(providerRepository.list).not.toHaveBeenCalled();
      expectNoWrite();
      expectNoSecretIn((error as ZodError).issues);
    });

    it(`allows the ${MAX_OIDC_PROVIDERS}th provider`, async () => {
      providerRepository.list.mockResolvedValue(
        Array.from({ length: MAX_OIDC_PROVIDERS - 1 }, (_, i) => providerRow({ id: `p${i}` }))
      );

      await service.create(validCreateInput, ADMIN_ID);

      expect(providerRepository.create).toHaveBeenCalledTimes(1);
    });

    it(`rejects provider number ${MAX_OIDC_PROVIDERS + 1} and saves nothing`, async () => {
      providerRepository.list.mockResolvedValue(
        Array.from({ length: MAX_OIDC_PROVIDERS }, (_, i) => providerRow({ id: `p${i}` }))
      );

      const error = await captureError(() => service.create(validCreateInput, ADMIN_ID));

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as ErrorWithCode).message).toBe(KEYS.limitReached);
      expectNoWrite();
    });

    it("refuses to save when the encryption key is missing, naming the variable but not the secret", async () => {
      vi.stubEnv("CALENDSO_ENCRYPTION_KEY", "");

      const error = await captureError(() => service.create(validCreateInput, ADMIN_ID));

      expect((error as ErrorWithCode).code).toBe(ErrorCode.InternalServerError);
      expect((error as ErrorWithCode).message).toContain("CALENDSO_ENCRYPTION_KEY");
      expectNoSecretIn(error);
      expectNoWrite();
    });

    it("passes the repository's duplicate issuer and client ID error through unchanged", async () => {
      const duplicate = ErrorWithCode.Factory.BadRequest(KEYS.duplicateIssuerAndClientId);
      providerRepository.create.mockRejectedValue(duplicate);

      await expect(service.create(validCreateInput, ADMIN_ID)).rejects.toBe(duplicate);
    });

    it("replaces an unexpected repository error that prints the ciphertext with a generic one, and logs only its name", async () => {
      providerRepository.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          `Write failed. data: { clientSecretEncrypted: "${CIPHERTEXT}" }`,
          {
            code: "P2000",
            clientVersion: "test",
          }
        )
      );

      const error = await captureError(() => service.create(validCreateInput, ADMIN_ID));

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.InternalServerError);
      expect((error as Error).message).toBe("Could not create the OIDC provider");
      expect((error as Error).cause).toBeUndefined();
      expect(mockLog.error).toHaveBeenCalledWith("OIDC provider repository call failed", {
        operation: "create",
        errorName: "PrismaClientKnownRequestError",
      });
      expectNoSecretIn(error);
      expectNoSecretIn(mockLog.error.mock.calls);
    });
  });

  describe("update", () => {
    it("keeps the stored secret when no secret is given", async () => {
      await service.update("prov_1", { displayName: "Company SSO" }, ADMIN_ID);

      expect(providerRepository.update).toHaveBeenCalledWith("prov_1", {
        displayName: "Company SSO",
        updatedById: ADMIN_ID,
      });
      expect(providerRepository.update.mock.calls[0][1]).not.toHaveProperty("clientSecretEncrypted");
    });

    it.each([
      ["empty", ""],
      ["whitespace only", "   "],
    ])("keeps the stored secret when the secret field is %s", async (_, clientSecret) => {
      await service.update("prov_1", { clientSecret }, ADMIN_ID);

      expect(providerRepository.update.mock.calls[0][1]).not.toHaveProperty("clientSecretEncrypted");
    });

    it("encrypts and replaces the secret when a new one is given", async () => {
      const result = await service.update("prov_1", { clientSecret: SECRET }, ADMIN_ID);

      const changes = providerRepository.update.mock.calls[0][1];
      expect(symmetricDecrypt(changes.clientSecretEncrypted, KEY)).toBe(SECRET);
      expect(changes).not.toHaveProperty("clientSecret");
      expectNoSecretIn(result);
    });

    it("saves changes that need no encryption while the key is missing", async () => {
      vi.stubEnv("CALENDSO_ENCRYPTION_KEY", "");

      const result = await service.update("prov_1", { displayName: "Company SSO" }, ADMIN_ID);

      expect(result.saved).toBe(true);
    });

    it("refuses a new secret while the key is missing and saves nothing", async () => {
      vi.stubEnv("CALENDSO_ENCRYPTION_KEY", "");

      const error = await captureError(() => service.update("prov_1", { clientSecret: SECRET }, ADMIN_ID));

      expect((error as ErrorWithCode).code).toBe(ErrorCode.InternalServerError);
      expectNoSecretIn(error);
      expectNoWrite();
    });

    it("returns NOT_FOUND for an unknown provider and saves nothing", async () => {
      providerRepository.findById.mockResolvedValue(null);

      const error = await captureError(() => service.update("missing", { displayName: "x" }, ADMIN_ID));

      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);

      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
      expectNoWrite();
    });

    it("rejects invalid input before reading or writing anything", async () => {
      const error = await captureError(() => service.update("prov_1", { issuer: "not a url" }, ADMIN_ID));

      expect(error).toBeInstanceOf(ZodError);
      expect(providerRepository.findById).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("checks a new issuer of an enabled provider and saves it when discovery passes", async () => {
      providerRepository.findById.mockResolvedValue(providerRow({ enabled: true }));

      const result = await service.update("prov_1", { issuer: NEW_ISSUER }, ADMIN_ID);

      expect(discoveryService.testDiscovery).toHaveBeenCalledWith(NEW_ISSUER);
      expect(providerRepository.updateIfUnchanged).toHaveBeenCalledWith(
        "prov_1",
        { enabled: true, issuer: ISSUER },
        { issuer: NEW_ISSUER, updatedById: ADMIN_ID }
      );
      expect(providerRepository.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({ saved: true, discovery: { status: "ok" } });
    });

    it.each(
      FAILED_DISCOVERY_STATUSES
    )("saves nothing and returns the %s result when a new issuer of an enabled provider fails discovery", async (status) => {
      const enabled = providerRow({ enabled: true });
      providerRepository.findById.mockResolvedValue(enabled);
      discoveryService.testDiscovery.mockResolvedValue({ status });

      const result = await service.update("prov_1", { issuer: NEW_ISSUER, displayName: "x" }, ADMIN_ID);

      expect(result.saved).toBe(false);
      expect(result.discovery).toEqual({ status });
      expect(result.provider.issuer).toBe(ISSUER);
      expect(result.provider.enabled).toBe(true);
      expectNoWrite();
    });

    it.each([
      ["a new issuer of a disabled provider", providerRow({ enabled: false }), { issuer: NEW_ISSUER }],
      ["a new client ID of an enabled provider", providerRow({ enabled: true }), { clientId: "other" }],
      [
        "the same issuer sent again for an enabled provider",
        providerRow({ enabled: true }),
        { issuer: ISSUER },
      ],
    ])("saves %s without a discovery check", async (_, existing, input) => {
      providerRepository.findById.mockResolvedValue(existing);

      const result = await service.update("prov_1", input, ADMIN_ID);

      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
      expect(result).toMatchObject({ saved: true, discovery: null });
    });

    describe("concurrent changes (issuer guard)", () => {
      it("guards an issuer change of a disabled provider on the state it read", async () => {
        providerRepository.findById.mockResolvedValue(providerRow({ enabled: false }));

        await service.update("prov_1", { issuer: NEW_ISSUER }, ADMIN_ID);

        expect(providerRepository.updateIfUnchanged).toHaveBeenCalledWith(
          "prov_1",
          { enabled: false, issuer: ISSUER },
          { issuer: NEW_ISSUER, updatedById: ADMIN_ID }
        );
        expect(providerRepository.update).not.toHaveBeenCalled();
      });

      it("guards an issuer sent unchanged, so it cannot overwrite an issuer another admin just changed", async () => {
        providerRepository.findById.mockResolvedValue(providerRow({ enabled: true }));

        await service.update("prov_1", { issuer: ISSUER, displayName: "x" }, ADMIN_ID);

        expect(providerRepository.updateIfUnchanged).toHaveBeenCalledWith(
          "prov_1",
          { enabled: true, issuer: ISSUER },
          expect.objectContaining({ issuer: ISSUER })
        );
      });

      it("uses the plain update, last write wins, when the change has no issuer", async () => {
        providerRepository.findById.mockResolvedValue(providerRow({ enabled: true }));

        await service.update("prov_1", { clientId: "other", displayName: "x" }, ADMIN_ID);

        expect(providerRepository.update).toHaveBeenCalledTimes(1);
        expect(providerRepository.updateIfUnchanged).not.toHaveBeenCalled();
      });

      it.each([
        ["another admin enabled it after this update read it as disabled", providerRow({ enabled: false })],
        [
          "another admin changed its issuer after this update passed discovery",
          providerRow({ enabled: true }),
        ],
      ])("refuses the issuer change and saves nothing when %s", async (_, existing) => {
        providerRepository.findById.mockResolvedValue(existing);
        providerRepository.updateIfUnchanged.mockResolvedValue(null);

        const error = await captureError(() =>
          service.update("prov_1", { issuer: NEW_ISSUER, clientSecret: SECRET }, ADMIN_ID)
        );

        expect(error).toBeInstanceOf(ErrorWithCode);
        expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
        expect((error as Error).message).toBe(KEYS.changedConcurrently);
        expect(providerRepository.update).not.toHaveBeenCalled();
        expectNoSecretIn(error);
      });
    });
  });

  describe("update: duplicate issuer and client ID", () => {
    it.each([
      ["a client ID change, through the plain update", { clientId: "taken" }, "update"],
      ["an issuer change, through the guarded update", { issuer: NEW_ISSUER }, "updateIfUnchanged"],
    ] as const)("passes the repository's duplicate error through unchanged for %s", async (_, input, method) => {
      const duplicate = ErrorWithCode.Factory.BadRequest(KEYS.duplicateIssuerAndClientId);
      providerRepository[method].mockRejectedValue(duplicate);

      const error = await captureError(() =>
        service.update("prov_1", { ...input, clientSecret: SECRET }, ADMIN_ID)
      );

      expect(error).toBe(duplicate);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect(mockLog.error).not.toHaveBeenCalled();
      expectNoSecretIn(error);
    });
  });

  describe("update: unexpected repository errors", () => {
    it.each([
      ["the plain update", { displayName: "x" }, "update"],
      ["the guarded issuer update", { issuer: NEW_ISSUER }, "updateIfUnchanged"],
    ] as const)("replaces an error from %s that prints the new ciphertext, and logs only its name", async (_, input, method) => {
      // Mirrors Prisma, which prints the values of the failed write in its message.
      providerRepository[method].mockImplementation(async (...args: unknown[]) => {
        const data = args[args.length - 1] as { clientSecretEncrypted?: string };
        throw new Prisma.PrismaClientKnownRequestError(
          `Write failed. data: { clientSecretEncrypted: "${data.clientSecretEncrypted}" }`,
          { code: "P2000", clientVersion: "test" }
        );
      });

      const error = await captureError(() =>
        service.update("prov_1", { ...input, clientSecret: SECRET }, ADMIN_ID)
      );

      expect(ciphertextsWritten()).toHaveLength(1);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.InternalServerError);
      expect((error as Error).message).toBe("Could not update the OIDC provider");
      expect((error as Error).cause).toBeUndefined();
      expect(mockLog.error).toHaveBeenCalledTimes(1);
      expect(mockLog.error).toHaveBeenCalledWith("OIDC provider repository call failed", {
        operation: "update",
        errorName: "PrismaClientKnownRequestError",
      });
      expectNoSecretIn(error);
      expectNoSecretIn(mockLog.error.mock.calls);
    });
  });

  describe("setEnabled", () => {
    it("enables a provider only after its discovery check passes", async () => {
      const result = await service.setEnabled("prov_1", true, ADMIN_ID);

      expect(discoveryService.testDiscovery).toHaveBeenCalledWith(ISSUER);
      expect(providerRepository.setEnabledIfIssuerUnchanged).toHaveBeenCalledWith(
        "prov_1",
        ISSUER,
        true,
        ADMIN_ID
      );
      expect(providerRepository.setEnabled).not.toHaveBeenCalled();
      expect(result).toMatchObject({ saved: true, provider: { enabled: true }, discovery: { status: "ok" } });
      expect(result.provider.callbackUrl).toBe(callbackUrl("prov_1"));
    });

    it("does not enable when another admin changed the issuer after discovery passed", async () => {
      providerRepository.setEnabledIfIssuerUnchanged.mockResolvedValue(null);

      const error = await captureError(() => service.setEnabled("prov_1", true, ADMIN_ID));

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as Error).message).toBe(KEYS.changedConcurrently);
      expect(providerRepository.setEnabled).not.toHaveBeenCalled();
    });

    it.each(
      FAILED_DISCOVERY_STATUSES
    )("leaves the provider disabled and returns %s when discovery fails", async (status) => {
      discoveryService.testDiscovery.mockResolvedValue({ status });

      const result = await service.setEnabled("prov_1", true, ADMIN_ID);

      expect(result).toMatchObject({ saved: false, provider: { enabled: false }, discovery: { status } });
      expectNoWrite();
    });

    describe("enabling a provider that is already enabled", () => {
      beforeEach(() => {
        providerRepository.findById.mockResolvedValue(providerRow({ enabled: true }));
      });

      it("reruns discovery and saves when it passes", async () => {
        const result = await service.setEnabled("prov_1", true, ADMIN_ID);

        expect(discoveryService.testDiscovery).toHaveBeenCalledWith(ISSUER);
        expect(providerRepository.setEnabledIfIssuerUnchanged).toHaveBeenCalledWith(
          "prov_1",
          ISSUER,
          true,
          ADMIN_ID
        );
        expect(result).toMatchObject({
          saved: true,
          provider: { enabled: true },
          discovery: { status: "ok" },
        });
      });

      it.each(
        FAILED_DISCOVERY_STATUSES
      )("leaves the provider enabled and unchanged, and returns %s, when discovery fails", async (status) => {
        discoveryService.testDiscovery.mockResolvedValue({ status });

        const result = await service.setEnabled("prov_1", true, ADMIN_ID);

        expect(discoveryService.testDiscovery).toHaveBeenCalledWith(ISSUER);
        expect(result).toMatchObject({
          saved: false,
          provider: { enabled: true, issuer: ISSUER },
          discovery: { status },
        });
        expectNoWrite();
      });
    });

    it("returns NOT_FOUND for an unknown provider without running discovery", async () => {
      providerRepository.findById.mockResolvedValue(null);

      const error = await captureError(() => service.setEnabled("missing", true, ADMIN_ID));

      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);

      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("disables a provider without a discovery check and keeps its configuration", async () => {
      const result = await service.setEnabled("prov_1", false, ADMIN_ID);

      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
      expect(providerRepository.setEnabled).toHaveBeenCalledWith("prov_1", false, ADMIN_ID);
      expect(providerRepository.setEnabledIfIssuerUnchanged).not.toHaveBeenCalled();
      expect(providerRepository.update).not.toHaveBeenCalled();
      expect(providerRepository.deleteIfDisabledAndUnlinked).not.toHaveBeenCalled();
      expect(result).toMatchObject({ saved: true, provider: { enabled: false }, discovery: null });
    });

    it("passes the repository's NOT_FOUND through when disabling an unknown provider", async () => {
      const notFound = ErrorWithCode.Factory.NotFound(KEYS.notFound);
      providerRepository.setEnabled.mockRejectedValue(notFound);

      await expect(service.setEnabled("missing", false, ADMIN_ID)).rejects.toBe(notFound);
    });

    it("enables a provider while the encryption key is missing, because enabling encrypts nothing", async () => {
      vi.stubEnv("CALENDSO_ENCRYPTION_KEY", "");

      const result = await service.setEnabled("prov_1", true, ADMIN_ID);

      expect(result.saved).toBe(true);
    });
  });

  describe("delete", () => {
    it("deletes a disabled provider with no linked user", async () => {
      providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({ deleted: true });

      await expect(service.delete("prov_1")).resolves.toEqual({ deleted: true });
      expect(providerRepository.deleteIfDisabledAndUnlinked).toHaveBeenCalledWith("prov_1");
    });

    it("keeps a provider with linked users and reports how many", async () => {
      providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({
        deleted: false,
        reason: "linked_users",
        linkedUserCount: 3,
      });

      await expect(service.delete("prov_1")).resolves.toEqual({ deleted: false, linkedUserCount: 3 });
    });

    it("rejects deleting an enabled provider with a message to disable it first", async () => {
      providerRepository.deleteIfDisabledAndUnlinked.mockResolvedValue({ deleted: false, reason: "enabled" });

      const error = await captureError(() => service.delete("prov_1"));

      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as Error).message).toBe(KEYS.deleteEnabled);
    });

    it("passes the repository's NOT_FOUND through", async () => {
      const notFound = ErrorWithCode.Factory.NotFound(KEYS.notFound);
      providerRepository.deleteIfDisabledAndUnlinked.mockRejectedValue(notFound);

      await expect(service.delete("missing")).rejects.toBe(notFound);
    });

    it("replaces an unexpected repository error with a generic one", async () => {
      providerRepository.deleteIfDisabledAndUnlinked.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`));

      const error = await captureError(() => service.delete("prov_1"));

      expect((error as Error).message).toBe("Could not delete the OIDC provider");
      expectNoSecretIn(error);
    });
  });

  describe("unexpected repository errors on the other paths", () => {
    it.each([
      {
        path: "list",
        operation: "list",
        arrange: () => providerRepository.list.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`)),
        run: () => service.list(),
      },
      {
        path: "the provider count before create",
        operation: "list",
        arrange: () => providerRepository.list.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`)),
        run: () => service.create(validCreateInput, ADMIN_ID),
      },
      {
        path: "the lookup before enable",
        operation: "find",
        arrange: () => providerRepository.findById.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`)),
        run: () => service.setEnabled("prov_1", true, ADMIN_ID),
      },
      {
        path: "the enable write",
        operation: "enable",
        arrange: () =>
          providerRepository.setEnabledIfIssuerUnchanged.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`)),
        run: () => service.setEnabled("prov_1", true, ADMIN_ID),
      },
      {
        path: "disable",
        operation: "disable",
        arrange: () => providerRepository.setEnabled.mockRejectedValue(new Error(`boom ${CIPHERTEXT}`)),
        run: () => service.setEnabled("prov_1", false, ADMIN_ID),
      },
    ])("replaces an error from $path that prints the ciphertext with a generic one, and logs only its name", async ({
      operation,
      arrange,
      run,
    }) => {
      arrange();

      const error = await captureError(run);

      expect((error as ErrorWithCode).code).toBe(ErrorCode.InternalServerError);
      expect((error as Error).message).toBe(`Could not ${operation} the OIDC provider`);
      expect(mockLog.error).toHaveBeenCalledWith("OIDC provider repository call failed", {
        operation,
        errorName: "Error",
      });
      expectNoSecretIn(error);
    });
  });

  describe("testDiscovery", () => {
    it("validates the issuer and returns the discovery result without touching stored providers", async () => {
      discoveryService.testDiscovery.mockResolvedValue({ status: "issuer_mismatch" });

      await expect(service.testDiscovery(`  ${ISSUER}  `)).resolves.toEqual({ status: "issuer_mismatch" });

      expect(discoveryService.testDiscovery).toHaveBeenCalledWith(ISSUER);
      expect(providerRepository.list).not.toHaveBeenCalled();
      expect(providerRepository.findById).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("rejects an invalid issuer without sending a request", async () => {
      const error = await captureError(() => service.testDiscovery("https://user:pass@idp.example.com"));

      expect(error).toBeInstanceOf(ZodError);
      expect(discoveryService.testDiscovery).not.toHaveBeenCalled();
    });
  });
});
