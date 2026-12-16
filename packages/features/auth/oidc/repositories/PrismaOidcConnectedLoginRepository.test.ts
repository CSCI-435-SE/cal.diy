import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OidcLinkTakenError, PrismaOidcConnectedLoginRepository } from "./PrismaOidcConnectedLoginRepository";

const tx = {
  $queryRaw: vi.fn(),
  account: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  user: { findUnique: vi.fn() },
};

const prismaMock = {
  account: { findMany: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  $transaction: vi.fn(),
};

const repository = new PrismaOidcConnectedLoginRepository(prismaMock as unknown as PrismaClient);

function sqlOf(call: unknown[]): string {
  return (call[0] as TemplateStringsArray).join("?");
}

beforeEach(() => {
  vi.resetAllMocks();
  prismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<unknown>) =>
    callback(tx)
  );
});

describe("PrismaOidcConnectedLoginRepository (#177)", () => {
  it("reads only the user's oidc-* rows, without token fields", async () => {
    const createdAt = new Date("2026-12-15T10:00:00Z");
    prismaMock.account.findMany.mockResolvedValue([
      {
        id: "acc_1",
        provider: "oidc-prov_1",
        providerAccountId: "sub-1",
        providerEmail: "maria@corp.example",
        createdAt,
      },
    ]);

    await expect(repository.findLinksByUserId(7)).resolves.toEqual([
      {
        accountId: "acc_1",
        provider: "oidc-prov_1",
        providerAccountId: "sub-1",
        providerEmail: "maria@corp.example",
        createdAt,
      },
    ]);
    const query = prismaMock.account.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ userId: 7, provider: { startsWith: "oidc-" } });
    expect(Object.keys(query.select)).toEqual([
      "id",
      "provider",
      "providerAccountId",
      "providerEmail",
      "createdAt",
    ]);
  });

  it.each([
    [{ hash: "bcrypt-hash" }, true],
    [{ hash: "" }, false],
    [null, false],
  ])("reports a password %j as hasPassword %s", async (password, hasPassword) => {
    prismaMock.user.findUnique.mockResolvedValue({ identityProvider: "OIDC", password });

    await expect(repository.findLoginMethodsByUserId(7)).resolves.toEqual({
      hasPassword,
      identityProvider: "OIDC",
    });
  });

  it("returns null login methods for a user that does not exist", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);

    await expect(repository.findLoginMethodsByUserId(7)).resolves.toBeNull();
  });

  it("finds the owner of a (provider, sub) through the Account row", async () => {
    prismaMock.account.findUnique.mockResolvedValue({ userId: 9 });

    await expect(
      repository.findOwnerUserId({ provider: "oidc-prov_1", providerAccountId: "sub-1" })
    ).resolves.toBe(9);
    expect(prismaMock.account.findUnique).toHaveBeenCalledWith({
      where: { provider_providerAccountId: { provider: "oidc-prov_1", providerAccountId: "sub-1" } },
      select: { userId: true },
    });
  });

  describe("withUserLock", () => {
    it("locks the user's row FOR NO KEY UPDATE before the work runs", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 7 }]);
      const work = vi.fn().mockResolvedValue("done");

      await expect(repository.withUserLock(7, work)).resolves.toEqual({ result: "done" });
      expect(sqlOf(tx.$queryRaw.mock.calls[0])).toMatch(
        /SELECT id FROM "users" WHERE id = \? FOR NO KEY UPDATE/
      );
      expect(tx.$queryRaw.mock.calls[0][1]).toBe(7);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(work.mock.invocationCallOrder[0]);
    });

    it("runs nothing and returns null when the user does not exist", async () => {
      tx.$queryRaw.mockResolvedValue([]);
      const work = vi.fn();

      await expect(repository.withUserLock(7, work)).resolves.toBeNull();
      expect(work).not.toHaveBeenCalled();
    });

    it("reads the provider FOR SHARE and reports a missing provider as null", async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 7 }]).mockResolvedValueOnce([{ enabled: true }]);
      tx.$queryRaw.mockResolvedValueOnce([]);

      const result = await repository.withUserLock(7, async (queries) => [
        await queries.findProviderEnabledForShare("prov_1"),
        await queries.findProviderEnabledForShare("gone"),
      ]);

      expect(result).toEqual({ result: [true, null] });
      expect(sqlOf(tx.$queryRaw.mock.calls[1])).toMatch(
        /SELECT "enabled" FROM "OidcProvider" WHERE id = \? FOR SHARE/
      );
    });

    it("creates the link with the provider email", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 7 }]);

      await repository.withUserLock(7, (queries) =>
        queries.createLink({
          userId: 7,
          provider: "oidc-prov_1",
          providerAccountId: "sub-1",
          providerEmail: "maria@corp.example",
        })
      );

      expect(tx.account.create).toHaveBeenCalledWith({
        data: {
          userId: 7,
          type: "oauth",
          provider: "oidc-prov_1",
          providerAccountId: "sub-1",
          providerEmail: "maria@corp.example",
        },
        select: { id: true },
      });
    });

    it("turns a unique violation into OidcLinkTakenError and keeps other errors", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 7 }]);
      tx.account.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        })
      );
      const link = {
        userId: 7,
        provider: "oidc-prov_1",
        providerAccountId: "sub-1",
        providerEmail: "a@b.co",
      };

      await expect(repository.withUserLock(7, (queries) => queries.createLink(link))).rejects.toBeInstanceOf(
        OidcLinkTakenError
      );

      const failure = new Error("connection lost");
      tx.account.create.mockRejectedValueOnce(failure);
      await expect(repository.withUserLock(7, (queries) => queries.createLink(link))).rejects.toBe(failure);
    });

    it("deletes only an oidc-* row of the user and reports whether it did", async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 7 }]);
      tx.account.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

      const result = await repository.withUserLock(7, async (queries) => [
        await queries.deleteLink(7, "acc_1"),
        await queries.deleteLink(7, "acc_2"),
      ]);

      expect(result).toEqual({ result: [true, false] });
      expect(tx.account.deleteMany).toHaveBeenCalledWith({
        where: { id: "acc_1", userId: 7, provider: { startsWith: "oidc-" } },
      });
    });
  });
});
