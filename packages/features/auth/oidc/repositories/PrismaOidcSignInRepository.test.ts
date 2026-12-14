import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaOidcSignInRepository } from "./PrismaOidcSignInRepository";

const prismaMock = {
  account: { findUnique: vi.fn(), create: vi.fn() },
  user: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  secondaryEmail: { findUnique: vi.fn() },
  membership: { updateMany: vi.fn() },
  verificationToken: { deleteMany: vi.fn() },
  $transaction: vi.fn(),
};

const repository = new PrismaOidcSignInRepository(prismaMock as unknown as PrismaClient);

function prismaError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("failed", { code, clientVersion: "test" });
}

const accountKey = { provider: "oidc-prov_1", providerAccountId: "sub-123" };
const linkedUser = { id: 7, email: "ada@uni.edu", twoFactorEnabled: false, locked: false };
const newUser = {
  ...accountKey,
  email: "ada@uni.edu",
  name: "Ada Lovelace",
  username: "ada-lovelace-x1y2z3",
};

beforeEach(() => {
  vi.resetAllMocks();
  // The array form: every statement runs, and one failure fails the whole call.
  prismaMock.$transaction.mockImplementation((statements: Promise<unknown>[]) => Promise.all(statements));
});

describe("PrismaOidcSignInRepository", () => {
  describe("findUserByAccount (#175 criteria 8 and 16)", () => {
    it("looks the user up by the provider and the sub together, and by nothing else", async () => {
      prismaMock.account.findUnique.mockResolvedValue({ user: linkedUser });

      await repository.findUserByAccount(accountKey);

      expect(prismaMock.account.findUnique.mock.calls[0][0].where).toEqual({
        provider_providerAccountId: { provider: "oidc-prov_1", providerAccountId: "sub-123" },
      });
      expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
    });

    it("returns the user that owns the Account row", async () => {
      prismaMock.account.findUnique.mockResolvedValue({ user: linkedUser });

      await expect(repository.findUserByAccount(accountKey)).resolves.toEqual({
        id: 7,
        email: "ada@uni.edu",
        twoFactorEnabled: false,
        locked: false,
      });
    });

    it("returns null when no Account row has this provider and sub", async () => {
      prismaMock.account.findUnique.mockResolvedValue(null);

      await expect(repository.findUserByAccount(accountKey)).resolves.toBeNull();
    });

    it("selects only the id, the email and the 2FA state of the user", async () => {
      prismaMock.account.findUnique.mockResolvedValue(null);

      await repository.findUserByAccount(accountKey);

      const { select } = prismaMock.account.findUnique.mock.calls[0][0];
      expect(select).toEqual({
        user: { select: { id: true, email: true, twoFactorEnabled: true, locked: true } },
      });
    });
  });

  describe("findUserIdByEmailIncludeSecondaryEmails (#175 criterion 9)", () => {
    it("matches the primary email or a secondary email", async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);

      await repository.findUserIdByEmailIncludeSecondaryEmails("ada@uni.edu");

      const args = prismaMock.user.findFirst.mock.calls[0][0];
      expect(args.where).toEqual({
        OR: [{ email: "ada@uni.edu" }, { secondaryEmails: { some: { email: "ada@uni.edu" } } }],
      });
      expect(args.select).toEqual({ id: true });
    });

    it("returns the id of the user that holds the email", async () => {
      prismaMock.user.findFirst.mockResolvedValue({ id: 42 });

      await expect(repository.findUserIdByEmailIncludeSecondaryEmails("ada@uni.edu")).resolves.toBe(42);
    });

    it("returns null when no user holds the email", async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);

      await expect(repository.findUserIdByEmailIncludeSecondaryEmails("ada@uni.edu")).resolves.toBeNull();
    });
  });

  describe("findUserByEmail (#176, #131 criterion 27a)", () => {
    const row = {
      id: 42,
      email: "ada@uni.edu",
      twoFactorEnabled: true,
      locked: false,
      role: "ADMIN",
      emailVerified: new Date("2026-01-01T00:00:00Z"),
      username: "ada",
      invitedTo: null,
      identityProvider: "CAL",
      _count: { accounts: 0 },
      password: { userId: 42 },
      accounts: [],
    };

    it("matches the primary email only", async () => {
      prismaMock.user.findUnique.mockResolvedValue(row);

      await repository.findUserByEmail("ada@uni.edu");

      expect(prismaMock.user.findUnique.mock.calls[0][0].where).toEqual({ email: "ada@uni.edu" });
    });

    it("returns the role and whether the email of the user is verified", async () => {
      prismaMock.user.findUnique.mockResolvedValue(row);

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toEqual({
        id: 42,
        email: "ada@uni.edu",
        twoFactorEnabled: true,
        locked: false,
        role: "ADMIN",
        emailVerified: true,
        hasOidcAccount: false,
        hasAccount: false,
        identityProvider: "CAL",
        hasPassword: true,
        hasUsername: true,
        invitedTo: null,
      });
    });

    it("reports a user with an Account row of a provider that is not OIDC, and the identity provider", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...row,
        identityProvider: "GOOGLE",
        _count: { accounts: 1 },
      });

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toMatchObject({
        hasOidcAccount: false,
        hasAccount: true,
        identityProvider: "GOOGLE",
      });
    });

    it("reports an invited row: no password, no username, and the team of the invite (#131 criterion 29)", async () => {
      prismaMock.user.findUnique.mockResolvedValue({
        ...row,
        emailVerified: null,
        username: null,
        password: null,
        invitedTo: 300,
      });

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toMatchObject({
        emailVerified: false,
        hasPassword: false,
        hasUsername: false,
        invitedTo: 300,
      });
    });

    it("reports a user that has an Account row of an OIDC provider", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ ...row, accounts: [{ id: "acc_1" }] });

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toMatchObject({
        hasOidcAccount: true,
      });
    });

    it("reports an email that was never verified", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ ...row, emailVerified: null });

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toMatchObject({
        emailVerified: false,
      });
    });

    it("returns null when no user has the email as primary email", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(repository.findUserByEmail("ada@uni.edu")).resolves.toBeNull();
    });

    it("selects no password hash and no other field", async () => {
      prismaMock.user.findUnique.mockResolvedValue(row);

      await repository.findUserByEmail("ada@uni.edu");

      expect(prismaMock.user.findUnique.mock.calls[0][0].select).toEqual({
        id: true,
        email: true,
        twoFactorEnabled: true,
        locked: true,
        role: true,
        emailVerified: true,
        username: true,
        invitedTo: true,
        identityProvider: true,
        _count: { select: { accounts: true } },
        password: { select: { userId: true } },
        accounts: { where: { provider: { startsWith: "oidc-" } }, select: { id: true }, take: 1 },
      });
    });
  });

  describe("acceptInviteWithAccount (#176, #131 criterion 29)", () => {
    const invite = { ...newUser, userId: 51, invitedTo: 300 as number | null };

    beforeEach(() => {
      prismaMock.user.update.mockResolvedValue({ id: 51 });
      prismaMock.membership.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.verificationToken.deleteMany.mockResolvedValue({ count: 1 });
    });

    it("writes only to the user that is still the invited row of the lookup", async () => {
      await expect(repository.acceptInviteWithAccount(invite)).resolves.toBe(true);

      expect(prismaMock.user.update.mock.calls[0][0].where).toEqual({
        id: 51,
        email: "ada@uni.edu",
        emailVerified: null,
        username: null,
        invitedTo: 300,
        identityProvider: "CAL",
        role: "USER",
        twoFactorEnabled: false,
        locked: false,
        password: { is: null },
        accounts: { none: {} },
      });
    });

    it("sets the verified date, the name and the username, and creates the Account row in the same write", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-13T10:00:00.000Z"));

      await repository.acceptInviteWithAccount(invite);

      expect(prismaMock.user.update.mock.calls[0][0].data).toEqual({
        emailVerified: new Date("2026-12-13T10:00:00.000Z"),
        name: "Ada Lovelace",
        username: "ada-lovelace-x1y2z3",
        accounts: {
          create: {
            type: "oauth",
            provider: "oidc-prov_1",
            providerAccountId: "sub-123",
            providerEmail: "ada@uni.edu",
          },
        },
      });
      expect(prismaMock.account.create).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it("does not change the email, the password, the role or the identity provider", async () => {
      await repository.acceptInviteWithAccount(invite);

      expect(Object.keys(prismaMock.user.update.mock.calls[0][0].data).sort()).toEqual([
        "accounts",
        "emailVerified",
        "name",
        "username",
      ]);
    });

    it("accepts only the pending membership row of the user in the team of the invite", async () => {
      await repository.acceptInviteWithAccount(invite);

      expect(prismaMock.membership.updateMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.membership.updateMany).toHaveBeenCalledWith({
        where: { userId: 51, teamId: 300, accepted: false },
        data: { accepted: true },
      });
    });

    it("touches no membership when the user has no team", async () => {
      await expect(repository.acceptInviteWithAccount({ ...invite, invitedTo: null })).resolves.toBe(true);

      expect(prismaMock.membership.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.user.update.mock.calls[0][0].where.invitedTo).toBeNull();
    });

    it("deletes the team invite tokens of that email, and no other token", async () => {
      await repository.acceptInviteWithAccount(invite);

      expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({
        where: { identifier: "ada@uni.edu", teamId: { not: null } },
      });
    });

    it("runs the three statements as one transaction", async () => {
      await repository.acceptInviteWithAccount(invite);

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(prismaMock.$transaction.mock.calls[0][0]).toHaveLength(3);
    });

    it.each([
      ["P2002", "the username or the provider and sub are taken"],
      ["P2025", "the user is no longer the invited row"],
    ])("returns false on %s, when %s", async (code) => {
      prismaMock.user.update.mockRejectedValue(prismaError(code));

      await expect(repository.acceptInviteWithAccount(invite)).resolves.toBe(false);
    });

    it("passes every other database error on", async () => {
      prismaMock.user.update.mockRejectedValue(prismaError("P1001"));

      await expect(repository.acceptInviteWithAccount(invite)).rejects.toThrow();
    });
  });

  describe("findUserIdBySecondaryEmail (#176, #131 criterion 27a)", () => {
    it("returns the id of the user that has the address as a secondary email", async () => {
      prismaMock.secondaryEmail.findUnique.mockResolvedValue({ userId: 43 });

      await expect(repository.findUserIdBySecondaryEmail("ada@uni.edu")).resolves.toBe(43);
      expect(prismaMock.secondaryEmail.findUnique.mock.calls[0][0]).toEqual({
        where: { email: "ada@uni.edu" },
        select: { userId: true },
      });
    });

    it("returns null when no secondary email row has the address", async () => {
      prismaMock.secondaryEmail.findUnique.mockResolvedValue(null);

      await expect(repository.findUserIdBySecondaryEmail("ada@uni.edu")).resolves.toBeNull();
    });
  });

  describe("findUserIdByEmailIgnoreCaseIncludeSecondaryEmails (#176, #131 criterion 31)", () => {
    it("matches the primary email or a secondary email, without regard to case", async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);

      await repository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails("ada@uni.edu");

      expect(prismaMock.user.findFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { email: { equals: "ada@uni.edu", mode: "insensitive" } },
            { secondaryEmails: { some: { email: { equals: "ada@uni.edu", mode: "insensitive" } } } },
          ],
        },
        select: { id: true },
      });
    });

    it("returns the id of the user that holds the email", async () => {
      prismaMock.user.findFirst.mockResolvedValue({ id: 42 });

      await expect(repository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails("ada@uni.edu")).resolves.toBe(
        42
      );
    });

    it("returns null when no user holds the email", async () => {
      prismaMock.user.findFirst.mockResolvedValue(null);

      await expect(
        repository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails("ada@uni.edu")
      ).resolves.toBeNull();
    });
  });

  describe("updateVerifiedEmail (#176, #131 criterion 31)", () => {
    it("sets the email and the verified date of that user, and nothing else", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-13T10:00:00.000Z"));
      prismaMock.user.update.mockResolvedValue({ id: 7 });

      await expect(repository.updateVerifiedEmail(7, "ada.king@uni.edu")).resolves.toBe(true);

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { email: "ada.king@uni.edu", emailVerified: new Date("2026-12-13T10:00:00.000Z") },
        select: { id: true },
      });
      vi.useRealTimers();
    });

    it("returns false when another user already has the email", async () => {
      prismaMock.user.update.mockRejectedValue(prismaError("P2002"));

      await expect(repository.updateVerifiedEmail(7, "ada.king@uni.edu")).resolves.toBe(false);
    });

    it("passes every other database error on", async () => {
      prismaMock.user.update.mockRejectedValue(prismaError("P1001"));

      await expect(repository.updateVerifiedEmail(7, "ada.king@uni.edu")).rejects.toThrow();
    });
  });

  describe("findMetadataById (#176, #131 criterion 31)", () => {
    it("returns the metadata object of that user, and selects nothing else", async () => {
      prismaMock.user.findUnique.mockResolvedValue({ metadata: { sessionTimeout: 30 } });

      await expect(repository.findMetadataById(7)).resolves.toEqual({ sessionTimeout: 30 });
      expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
        where: { id: 7 },
        select: { metadata: true },
      });
    });

    it.each([
      [null],
      [[]],
      ["text"],
    ])("returns an empty object when the stored value is %j", async (stored) => {
      prismaMock.user.findUnique.mockResolvedValue({ metadata: stored });

      await expect(repository.findMetadataById(7)).resolves.toEqual({});
    });

    it("returns null when the user does not exist", async () => {
      prismaMock.user.findUnique.mockResolvedValue(null);

      await expect(repository.findMetadataById(7)).resolves.toBeNull();
    });
  });

  describe("updateMetadata (#176, #131 criterion 31)", () => {
    it("writes the metadata of that user, and no other field", async () => {
      prismaMock.user.update.mockResolvedValue({ id: 7 });

      await repository.updateMetadata(7, { sessionTimeout: 30 });

      expect(prismaMock.user.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { metadata: { sessionTimeout: 30 } },
        select: { id: true },
      });
    });
  });

  describe("createAccount (#176, #131 criterion 27a)", () => {
    const link = { ...accountKey, userId: 42, email: "ada@uni.edu" };

    it("creates the Account row for the user, the provider and the sub, with no token", async () => {
      prismaMock.account.create.mockResolvedValue({ id: "acc_1" });

      await expect(repository.createAccount(link)).resolves.toBe(true);
      expect(prismaMock.account.create.mock.calls[0][0].data).toEqual({
        userId: 42,
        type: "oauth",
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
        providerEmail: "ada@uni.edu",
      });
    });

    it("does not change the user", async () => {
      prismaMock.account.create.mockResolvedValue({ id: "acc_1" });

      await repository.createAccount(link);

      expect(prismaMock.user.create).not.toHaveBeenCalled();
      expect(prismaMock.account.create.mock.calls[0][0].data.user).toBeUndefined();
    });

    it("returns false when the provider and the sub already have an Account row", async () => {
      prismaMock.account.create.mockRejectedValue(prismaError("P2002"));

      await expect(repository.createAccount(link)).resolves.toBe(false);
    });

    it("passes every other database error on", async () => {
      prismaMock.account.create.mockRejectedValue(prismaError("P2003"));

      await expect(repository.createAccount(link)).rejects.toThrow();
    });
  });

  describe("createUserWithAccount (#175 criteria 12 and 13)", () => {
    it("creates the user as an OIDC user with a verified email and no identityProviderId", async () => {
      prismaMock.user.create.mockResolvedValue(linkedUser);

      await repository.createUserWithAccount(newUser);

      const { data } = prismaMock.user.create.mock.calls[0][0];
      expect(data.email).toBe("ada@uni.edu");
      expect(data.name).toBe("Ada Lovelace");
      expect(data.username).toBe("ada-lovelace-x1y2z3");
      expect(data.identityProvider).toBe("OIDC");
      expect(data.identityProviderId).toBeNull();
      expect(data.emailVerified).toBeInstanceOf(Date);
      expect(data.creationSource).toBe("WEBAPP");
    });

    it("creates the Account row in the same write, for the provider and the sub", async () => {
      prismaMock.user.create.mockResolvedValue(linkedUser);

      await repository.createUserWithAccount(newUser);

      expect(prismaMock.user.create).toHaveBeenCalledTimes(1);
      expect(prismaMock.user.create.mock.calls[0][0].data.accounts).toEqual({
        create: {
          type: "oauth",
          provider: "oidc-prov_1",
          providerAccountId: "sub-123",
          providerEmail: "ada@uni.edu",
        },
      });
    });

    it("stores no access token, refresh token or ID token on the Account row", async () => {
      prismaMock.user.create.mockResolvedValue(linkedUser);

      await repository.createUserWithAccount(newUser);

      const account = prismaMock.user.create.mock.calls[0][0].data.accounts.create;
      expect(account).not.toHaveProperty("access_token");
      expect(account).not.toHaveProperty("refresh_token");
      expect(account).not.toHaveProperty("id_token");
    });

    it("does not join the user to an organization or a team", async () => {
      prismaMock.user.create.mockResolvedValue(linkedUser);

      await repository.createUserWithAccount(newUser);

      const { data } = prismaMock.user.create.mock.calls[0][0];
      expect(data).not.toHaveProperty("organization");
      expect(data).not.toHaveProperty("teams");
    });

    it("returns the id, the email, the 2FA state and the lock state of the new user", async () => {
      prismaMock.user.create.mockResolvedValue(linkedUser);

      await expect(repository.createUserWithAccount(newUser)).resolves.toEqual({
        id: 7,
        email: "ada@uni.edu",
        twoFactorEnabled: false,
        locked: false,
      });
      expect(prismaMock.user.create.mock.calls[0][0].select).toEqual({
        id: true,
        email: true,
        twoFactorEnabled: true,
        locked: true,
      });
    });

    it("returns null when a unique value is already taken", async () => {
      prismaMock.user.create.mockRejectedValue(prismaError("P2002"));

      await expect(repository.createUserWithAccount(newUser)).resolves.toBeNull();
    });

    it("passes every other database error on", async () => {
      const failure = prismaError("P1001");
      prismaMock.user.create.mockRejectedValue(failure);

      await expect(repository.createUserWithAccount(newUser)).rejects.toBe(failure);
    });
  });
});
