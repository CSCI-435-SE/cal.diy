import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOidcAccountProviderId, PrismaOidcProviderRepository } from "./PrismaOidcProviderRepository";

const CIPHERTEXT = "iv:ciphertext-of-the-client-secret";

const tx = {
  $queryRaw: vi.fn(),
  oidcProvider: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
  account: { deleteMany: vi.fn(), findMany: vi.fn() },
};

const ADMIN_ID = 42;

const prismaMock = {
  oidcProvider: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  account: { findMany: vi.fn() },
  $transaction: vi.fn(),
};

const repository = new PrismaOidcProviderRepository(prismaMock as unknown as PrismaClient);

function prismaError(code: string, message: string) {
  return new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: "test" });
}

const adminRow = {
  id: "prov_1",
  displayName: "Keycloak",
  issuer: "https://idp.example.com/realms/cal",
  clientId: "cal-diy",
  scopes: "openid email profile",
  allowSignup: false,
  allowedDomains: [],
  enabled: false,
  position: 0,
  createdAt: new Date("2026-11-19T00:00:00Z"),
  updatedAt: new Date("2026-11-19T00:00:00Z"),
};

beforeEach(() => {
  vi.resetAllMocks();
  // Runs the callback against the transaction client, as Prisma does. A throw inside
  // the callback rejects the whole call, which is how Prisma rolls back.
  prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<void>) =>
    callback(tx)
  );
});

describe("PrismaOidcProviderRepository", () => {
  describe("listSummaries (#177)", () => {
    it("selects only the id, display name, enabled state and position, in the admin's order", async () => {
      const summary = { id: "prov_1", displayName: "Keycloak", enabled: true, position: 0 };
      prismaMock.oidcProvider.findMany.mockResolvedValue([summary]);

      await expect(repository.listSummaries()).resolves.toEqual([summary]);
      expect(prismaMock.oidcProvider.findMany).toHaveBeenCalledWith({
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, displayName: true, enabled: true, position: true },
      });
    });
  });

  describe("findEnabled (criterion 5)", () => {
    it("asks only for enabled providers, by position and then createdAt", async () => {
      prismaMock.oidcProvider.findMany.mockResolvedValue([]);

      await repository.findEnabled();

      const args = prismaMock.oidcProvider.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ enabled: true });
      expect(args.orderBy).toEqual([{ position: "asc" }, { createdAt: "asc" }]);
    });

    it("selects the public fields and never the secret", async () => {
      prismaMock.oidcProvider.findMany.mockResolvedValue([]);

      await repository.findEnabled();

      const { select } = prismaMock.oidcProvider.findMany.mock.calls[0][0];
      expect(Object.keys(select).sort()).toEqual(
        ["allowSignup", "allowedDomains", "clientId", "displayName", "id", "issuer", "scopes"].sort()
      );
      expect(select).not.toHaveProperty("clientSecretEncrypted");
    });
  });

  describe("list (criterion 6)", () => {
    it("asks for every provider in the same order", async () => {
      prismaMock.oidcProvider.findMany.mockResolvedValue([adminRow]);

      const result = await repository.list();

      const args = prismaMock.oidcProvider.findMany.mock.calls[0][0];
      expect(args.where).toBeUndefined();
      expect(args.orderBy).toEqual([{ position: "asc" }, { createdAt: "asc" }]);
      expect(result).toEqual([adminRow]);
    });

    it("selects the public fields plus enabled, position, createdAt and updatedAt, and never the secret", async () => {
      prismaMock.oidcProvider.findMany.mockResolvedValue([]);

      await repository.list();

      const { select } = prismaMock.oidcProvider.findMany.mock.calls[0][0];
      expect(Object.keys(select).sort()).toEqual(
        [
          "allowSignup",
          "allowedDomains",
          "clientId",
          "createdAt",
          "displayName",
          "enabled",
          "id",
          "issuer",
          "position",
          "scopes",
          "updatedAt",
        ].sort()
      );
      expect(select).not.toHaveProperty("clientSecretEncrypted");
    });
  });

  describe("findById (#152)", () => {
    it("returns the admin fields for a known id, without the secret", async () => {
      prismaMock.oidcProvider.findUnique.mockResolvedValue(adminRow);

      const result = await repository.findById("prov_1");

      const args = prismaMock.oidcProvider.findUnique.mock.calls[0][0];
      expect(args.where).toEqual({ id: "prov_1" });
      expect(args.select).not.toHaveProperty("clientSecretEncrypted");
      expect(args.select.position).toBe(true);
      expect(result).toEqual(adminRow);
    });

    it("returns null for an unknown id", async () => {
      prismaMock.oidcProvider.findUnique.mockResolvedValue(null);

      await expect(repository.findById("missing")).resolves.toBeNull();
    });
  });

  describe("findByIdWithEncryptedSecret (criterion 7)", () => {
    it("returns the ciphertext for a known id", async () => {
      prismaMock.oidcProvider.findUnique.mockResolvedValue({
        ...adminRow,
        clientSecretEncrypted: CIPHERTEXT,
      });

      const result = await repository.findByIdWithEncryptedSecret("prov_1");

      const args = prismaMock.oidcProvider.findUnique.mock.calls[0][0];
      expect(args.where).toEqual({ id: "prov_1" });
      expect(args.select.clientSecretEncrypted).toBe(true);
      expect(result?.clientSecretEncrypted).toBe(CIPHERTEXT);
    });

    it("returns null for an unknown id", async () => {
      prismaMock.oidcProvider.findUnique.mockResolvedValue(null);

      await expect(repository.findByIdWithEncryptedSecret("missing")).resolves.toBeNull();
    });
  });

  describe("create (criteria 3 and 8)", () => {
    const input = {
      displayName: "Keycloak",
      issuer: "https://idp.example.com/realms/cal",
      clientId: "cal-diy",
      clientSecretEncrypted: CIPHERTEXT,
    };

    it("writes only the fields it is given and returns no secret", async () => {
      prismaMock.oidcProvider.create.mockResolvedValue(adminRow);

      const result = await repository.create(input);

      const args = prismaMock.oidcProvider.create.mock.calls[0][0];
      expect(args.data).toEqual(input);
      expect(args.select).not.toHaveProperty("clientSecretEncrypted");
      expect(result).toEqual(adminRow);
    });

    it("turns a duplicate issuer and client ID into the duplicate key, with nothing from the Prisma error", async () => {
      // Prisma prints the failed write in its message, so the raw error holds the ciphertext.
      prismaMock.oidcProvider.create.mockRejectedValue(
        prismaError("P2002", `Unique constraint failed. data: { clientSecretEncrypted: "${CIPHERTEXT}" }`)
      );

      const error = await repository.create(input).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as ErrorWithCode).message).toBe(KEYS.duplicateIssuerAndClientId);
    });

    it("passes an error that is not a unique-constraint error through unchanged", async () => {
      const dbDown = prismaError("P1001", "Can't reach database server");
      prismaMock.oidcProvider.create.mockRejectedValue(dbDown);

      await expect(repository.create(input)).rejects.toBe(dbDown);
    });
  });

  describe("update (criterion 8)", () => {
    it("leaves the secret unchanged when no new secret is given", async () => {
      prismaMock.oidcProvider.update.mockResolvedValue({ ...adminRow, displayName: "Company SSO" });

      await repository.update("prov_1", { displayName: "Company SSO" });

      const args = prismaMock.oidcProvider.update.mock.calls[0][0];
      expect(args.where).toEqual({ id: "prov_1" });
      expect(args.data).toEqual({ displayName: "Company SSO" });
      expect(args.data).not.toHaveProperty("clientSecretEncrypted");
      expect(args.select).not.toHaveProperty("clientSecretEncrypted");
    });

    it("writes a new secret when one is given", async () => {
      prismaMock.oidcProvider.update.mockResolvedValue(adminRow);

      await repository.update("prov_1", { clientSecretEncrypted: "iv:new-ciphertext" });

      expect(prismaMock.oidcProvider.update.mock.calls[0][0].data).toEqual({
        clientSecretEncrypted: "iv:new-ciphertext",
      });
    });

    it("turns a duplicate issuer and client ID into a BadRequest with the duplicate key", async () => {
      prismaMock.oidcProvider.update.mockRejectedValue(prismaError("P2002", "Unique constraint failed"));

      const error = await repository
        .update("prov_1", { issuer: "https://other.example.com" })
        .catch((e: unknown) => e);

      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as ErrorWithCode).message).toBe(KEYS.duplicateIssuerAndClientId);
    });

    it("turns an unknown id into a NotFound error", async () => {
      prismaMock.oidcProvider.update.mockRejectedValue(prismaError("P2025", "Record to update not found"));

      const error = await repository.update("missing", { displayName: "x" }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);
      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
    });
  });

  describe("setEnabled (criterion 8, #152)", () => {
    it.each([true, false])("writes only enabled = %s and the admin who changed it", async (enabled) => {
      prismaMock.oidcProvider.update.mockResolvedValue({ ...adminRow, enabled });

      const result = await repository.setEnabled("prov_1", enabled, ADMIN_ID);

      const args = prismaMock.oidcProvider.update.mock.calls[0][0];
      expect(args.where).toEqual({ id: "prov_1" });
      expect(args.data).toEqual({ enabled, updatedById: ADMIN_ID });
      expect(args.select).not.toHaveProperty("clientSecretEncrypted");
      expect(result.enabled).toBe(enabled);
    });

    it("turns an unknown id into a NotFound error", async () => {
      prismaMock.oidcProvider.update.mockRejectedValue(prismaError("P2025", "Record to update not found"));

      const error = await repository.setEnabled("missing", true, ADMIN_ID).catch((e: unknown) => e);

      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);

      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
    });
  });

  describe("guarded writes (#152 issuer guard)", () => {
    const NEW_ISSUER = "https://other.example.com/realms/cal";

    function givenCurrentState(state: { enabled: boolean; issuer: string } | null) {
      tx.$queryRaw.mockResolvedValue([]);
      tx.oidcProvider.findUnique.mockResolvedValue(state);
      tx.oidcProvider.update.mockImplementation(async ({ data }) => ({ ...adminRow, ...data }));
    }

    function expectRowLockedBeforeRead(id: string) {
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      const [sqlParts, ...values] = tx.$queryRaw.mock.calls[0];
      expect(sqlParts.join("?")).toBe('SELECT id FROM "OidcProvider" WHERE id = ? FOR UPDATE');
      expect(values).toEqual([id]);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.oidcProvider.findUnique.mock.invocationCallOrder[0]
      );
      expect(tx.oidcProvider.findUnique).toHaveBeenCalledWith({
        where: { id },
        select: { enabled: true, issuer: true },
      });
    }

    describe("updateIfUnchanged", () => {
      const expected = { enabled: false, issuer: adminRow.issuer };
      const changes = { issuer: NEW_ISSUER, updatedById: ADMIN_ID };

      it("locks the row, re-reads it in the same transaction, and updates when nothing changed", async () => {
        givenCurrentState({ enabled: false, issuer: adminRow.issuer });

        const result = await repository.updateIfUnchanged("prov_1", expected, changes);

        expectRowLockedBeforeRead("prov_1");
        const args = tx.oidcProvider.update.mock.calls[0][0];
        expect(args.where).toEqual({ id: "prov_1" });
        expect(args.data).toEqual(changes);
        expect(args.select).not.toHaveProperty("clientSecretEncrypted");
        expect(args.select.position).toBe(true);
        expect(result?.issuer).toBe(NEW_ISSUER);
        expect(prismaMock.oidcProvider.update).not.toHaveBeenCalled();
      });

      it("returns null and writes nothing when another admin enabled the provider in the meantime", async () => {
        givenCurrentState({ enabled: true, issuer: adminRow.issuer });

        await expect(repository.updateIfUnchanged("prov_1", expected, changes)).resolves.toBeNull();
        expect(tx.oidcProvider.update).not.toHaveBeenCalled();
      });

      it("returns null and writes nothing when another admin changed the issuer in the meantime", async () => {
        givenCurrentState({ enabled: false, issuer: "https://changed.example.com" });

        await expect(repository.updateIfUnchanged("prov_1", expected, changes)).resolves.toBeNull();
        expect(tx.oidcProvider.update).not.toHaveBeenCalled();
      });

      it("throws NotFound and writes nothing for an unknown id", async () => {
        givenCurrentState(null);

        const error = await repository
          .updateIfUnchanged("missing", expected, changes)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ErrorWithCode);
        expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);
        expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
        expect(tx.oidcProvider.update).not.toHaveBeenCalled();
      });

      it("turns a duplicate issuer and client ID into a BadRequest with the duplicate key, with nothing from the Prisma error", async () => {
        givenCurrentState({ enabled: false, issuer: adminRow.issuer });
        tx.oidcProvider.update.mockRejectedValue(
          prismaError("P2002", `Unique constraint failed. data: { clientSecretEncrypted: "${CIPHERTEXT}" }`)
        );

        const error = await repository
          .updateIfUnchanged("prov_1", expected, { ...changes, clientSecretEncrypted: CIPHERTEXT })
          .catch((e: unknown) => e);

        expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
        expect((error as ErrorWithCode).message).toBe(KEYS.duplicateIssuerAndClientId);
      });
    });

    describe("setEnabledIfIssuerUnchanged", () => {
      it("locks the row and enables the provider when the issuer is still the checked one", async () => {
        givenCurrentState({ enabled: false, issuer: adminRow.issuer });

        const result = await repository.setEnabledIfIssuerUnchanged(
          "prov_1",
          adminRow.issuer,
          true,
          ADMIN_ID
        );

        expectRowLockedBeforeRead("prov_1");
        expect(tx.oidcProvider.update.mock.calls[0][0].data).toEqual({
          enabled: true,
          updatedById: ADMIN_ID,
        });
        expect(result?.enabled).toBe(true);
      });

      it("returns null and does not enable when the issuer changed after it was checked", async () => {
        givenCurrentState({ enabled: false, issuer: NEW_ISSUER });

        await expect(
          repository.setEnabledIfIssuerUnchanged("prov_1", adminRow.issuer, true, ADMIN_ID)
        ).resolves.toBeNull();
        expect(tx.oidcProvider.update).not.toHaveBeenCalled();
      });

      it("does not compare the enabled state, so enabling an already enabled provider still succeeds", async () => {
        givenCurrentState({ enabled: true, issuer: adminRow.issuer });

        const result = await repository.setEnabledIfIssuerUnchanged(
          "prov_1",
          adminRow.issuer,
          true,
          ADMIN_ID
        );

        expect(result?.enabled).toBe(true);
      });

      it("throws NotFound for an unknown id", async () => {
        givenCurrentState(null);

        const error = await repository
          .setEnabledIfIssuerUnchanged("missing", adminRow.issuer, true, ADMIN_ID)
          .catch((e: unknown) => e);

        expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);

        expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
      });
    });
  });

  describe("countLinkedAccounts (criterion 9)", () => {
    it("counts distinct users whose account provider is oidc-<id>", async () => {
      // The database applies `distinct`, so two rows back means two users.
      prismaMock.account.findMany.mockResolvedValue([{ userId: 7 }, { userId: 9 }]);

      const count = await repository.countLinkedAccounts("prov_1");

      const args = prismaMock.account.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ provider: "oidc-prov_1" });
      expect(args.distinct).toEqual(["userId"]);
      expect(count).toBe(2);
    });

    it("returns 0 when no user is linked", async () => {
      prismaMock.account.findMany.mockResolvedValue([]);

      await expect(repository.countLinkedAccounts("prov_1")).resolves.toBe(0);
    });
  });

  describe("deleteIfDisabledAndUnlinked (#152)", () => {
    function givenProvider(provider: { enabled: boolean } | null, linkedUserIds: number[] = []) {
      tx.oidcProvider.findUnique.mockResolvedValue(provider);
      tx.account.findMany.mockResolvedValue(linkedUserIds.map((userId) => ({ userId })));
      tx.oidcProvider.deleteMany.mockResolvedValue({ count: 1 });
    }

    it("deletes a disabled provider with no linked user inside one transaction", async () => {
      givenProvider({ enabled: false });

      const result = await repository.deleteIfDisabledAndUnlinked("prov_1");

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.account.findMany).toHaveBeenCalledWith({
        where: { provider: "oidc-prov_1" },
        distinct: ["userId"],
        select: { userId: true },
      });
      expect(tx.oidcProvider.deleteMany).toHaveBeenCalledWith({ where: { id: "prov_1", enabled: false } });
      expect(tx.account.deleteMany).not.toHaveBeenCalled();
      expect(result).toEqual({ deleted: true });
    });

    it("throws NotFound and deletes nothing for an unknown id", async () => {
      givenProvider(null);

      const error = await repository.deleteIfDisabledAndUnlinked("missing").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);
      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
      expect(tx.oidcProvider.deleteMany).not.toHaveBeenCalled();
    });

    it("keeps an enabled provider and says so, without counting users", async () => {
      givenProvider({ enabled: true });

      const result = await repository.deleteIfDisabledAndUnlinked("prov_1");

      expect(result).toEqual({ deleted: false, reason: "enabled" });
      expect(tx.oidcProvider.findUnique).toHaveBeenCalledWith({
        where: { id: "prov_1" },
        select: { enabled: true },
      });
      expect(tx.account.findMany).not.toHaveBeenCalled();
      expect(tx.oidcProvider.deleteMany).not.toHaveBeenCalled();
    });

    it("keeps a provider with linked users and reports how many distinct users are linked", async () => {
      givenProvider({ enabled: false }, [7, 9]);

      const result = await repository.deleteIfDisabledAndUnlinked("prov_1");

      expect(result).toEqual({ deleted: false, reason: "linked_users", linkedUserCount: 2 });
      expect(tx.oidcProvider.deleteMany).not.toHaveBeenCalled();
      expect(tx.account.deleteMany).not.toHaveBeenCalled();
    });

    it("throws BadRequest when the provider was enabled or removed between the read and the delete", async () => {
      givenProvider({ enabled: false });
      tx.oidcProvider.deleteMany.mockResolvedValue({ count: 0 });

      const error = await repository.deleteIfDisabledAndUnlinked("prov_1").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as ErrorWithCode).message).toBe(KEYS.changedConcurrently);
    });

    it("rejects the transaction and deletes nothing when counting the linked users fails", async () => {
      givenProvider({ enabled: false });
      const failure = new Error("account query failed");
      tx.account.findMany.mockRejectedValue(failure);

      await expect(repository.deleteIfDisabledAndUnlinked("prov_1")).rejects.toBe(failure);
      expect(tx.oidcProvider.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe("deleteWithAccounts (criterion 10)", () => {
    it("deletes the linked accounts and the provider inside one transaction", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: "prov_1" }]);

      await repository.deleteWithAccounts("prov_1");

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.account.deleteMany).toHaveBeenCalledWith({ where: { provider: "oidc-prov_1" } });
      expect(tx.oidcProvider.delete).toHaveBeenCalledWith({ where: { id: "prov_1" } });
    });

    it("locks the provider row FOR UPDATE before it deletes the linked accounts (#177)", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: "prov_1" }]);

      await repository.deleteWithAccounts("prov_1");

      const [strings, id] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, string];
      expect(strings.join("?")).toMatch(/SELECT id FROM "OidcProvider" WHERE id = \? FOR UPDATE/);
      expect(id).toBe("prov_1");
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.account.deleteMany.mock.invocationCallOrder[0]
      );
    });

    it("throws NotFound and deletes nothing for an unknown id", async () => {
      tx.$queryRaw.mockResolvedValue([]);

      const error = await repository.deleteWithAccounts("missing").catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);
      expect(tx.account.deleteMany).not.toHaveBeenCalled();
      expect(tx.oidcProvider.delete).not.toHaveBeenCalled();
    });

    it("rejects the transaction when the account delete fails, so the provider is kept", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: "prov_1" }]);
      const failure = new Error("account delete failed");
      tx.account.deleteMany.mockRejectedValue(failure);

      await expect(repository.deleteWithAccounts("prov_1")).rejects.toBe(failure);
      expect(tx.oidcProvider.delete).not.toHaveBeenCalled();
    });

    it("rejects the transaction when the provider delete fails", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: "prov_1" }]);
      const failure = new Error("provider delete failed");
      tx.oidcProvider.delete.mockRejectedValue(failure);

      await expect(repository.deleteWithAccounts("prov_1")).rejects.toBe(failure);
    });
  });

  it("builds the account provider id as oidc-<id>", () => {
    expect(getOidcAccountProviderId("abc")).toBe("oidc-abc");
  });
});
