import type { OidcProviderPublicDto } from "@calcom/lib/dto/OidcProviderDto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OidcSignInService } from "./OidcSignInService";

const { createOrUpdateMemberships } = vi.hoisted(() => ({ createOrUpdateMemberships: vi.fn() }));
vi.mock("@calcom/features/auth/signup/utils/createOrUpdateMemberships", () => ({
  createOrUpdateMemberships,
}));

const providerRepository = { findEnabled: vi.fn() };
const signInRepository = {
  findUserByAccount: vi.fn(),
  findUserIdByEmailIncludeSecondaryEmails: vi.fn(),
  findUserByEmail: vi.fn(),
  findUserIdBySecondaryEmail: vi.fn(),
  findUserIdByEmailIgnoreCaseIncludeSecondaryEmails: vi.fn(),
  updateEmail: vi.fn(),
  saveEmailChangeNotice: vi.fn(),
  findTeamByIdAndMemberUserId: vi.fn(),
  acceptInviteWithAccount: vi.fn(),
  createAccount: vi.fn(),
  createUserWithAccount: vi.fn(),
};
const featureRepository = { checkIfFeatureIsEnabledGlobally: vi.fn() };

const service = new OidcSignInService({ providerRepository, signInRepository, featureRepository });

const uniProvider: OidcProviderPublicDto = {
  id: "prov_1",
  displayName: "University SSO",
  issuer: "https://idp.uni.edu/realms/main",
  clientId: "cal-diy",
  scopes: "openid email profile",
  allowSignup: true,
  allowedDomains: [],
};

const linkedUser = { id: 7, email: "ada@uni.edu", twoFactorEnabled: false, locked: false };
const createdUser = { id: 8, email: "ada@uni.edu", twoFactorEnabled: false, locked: false };

const owningProvider = { ...uniProvider, ownedDomains: ["uni.edu"] };
const existingUser = {
  id: 42,
  email: "ada@uni.edu",
  twoFactorEnabled: false,
  locked: false,
  role: "USER" as const,
  emailVerified: true,
  hasOidcAccount: false,
  hasPassword: true,
  hasUsername: true,
  invitedTo: null as number | null,
};
const invitedUser = {
  ...existingUser,
  id: 51,
  emailVerified: false,
  hasPassword: false,
  hasUsername: false,
  invitedTo: 300 as number | null,
};
const invitedTeam = {
  id: 300,
  parentId: null,
  isOrganization: false,
  organizationSettings: null,
  parent: null,
};

const verifiedClaims = { sub: "sub-123", email: "ada@uni.edu", email_verified: true, name: "Ada Lovelace" };

function signIn(
  claims: Record<string, unknown> = verifiedClaims,
  provider = "oidc-prov_1",
  providerAccountId = "sub-123"
) {
  return service.signIn({ provider, providerAccountId, claims });
}

function expectNoUserLookupAndNoWrite() {
  expect(signInRepository.findUserByAccount).not.toHaveBeenCalled();
  expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).not.toHaveBeenCalled();
  expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
  expectNoWrite();
}

function expectNoWrite() {
  expect(signInRepository.updateEmail).not.toHaveBeenCalled();
  expect(signInRepository.saveEmailChangeNotice).not.toHaveBeenCalled();
  expect(signInRepository.acceptInviteWithAccount).not.toHaveBeenCalled();
  expect(createOrUpdateMemberships).not.toHaveBeenCalled();
  expect(signInRepository.createAccount).not.toHaveBeenCalled();
  expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
}

/** A first login whose email is the primary email of an existing user, at a provider that owns the domain. */
function givenLinkableUser(user: Partial<typeof existingUser> & { role?: "USER" | "ADMIN" } = {}) {
  providerRepository.findEnabled.mockResolvedValue([owningProvider]);
  signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(42);
  signInRepository.findUserByEmail.mockResolvedValue({ ...existingUser, ...user });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "");
  // The default is a first login that is allowed to create a user.
  providerRepository.findEnabled.mockResolvedValue([uniProvider]);
  signInRepository.findUserByAccount.mockResolvedValue(null);
  signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(null);
  signInRepository.findUserByEmail.mockResolvedValue(null);
  signInRepository.findUserIdBySecondaryEmail.mockResolvedValue(null);
  signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails.mockResolvedValue(null);
  signInRepository.updateEmail.mockResolvedValue(true);
  signInRepository.saveEmailChangeNotice.mockResolvedValue(undefined);
  signInRepository.findTeamByIdAndMemberUserId.mockResolvedValue(null);
  signInRepository.acceptInviteWithAccount.mockResolvedValue(true);
  signInRepository.createAccount.mockResolvedValue(true);
  signInRepository.createUserWithAccount.mockResolvedValue(createdUser);
  featureRepository.checkIfFeatureIsEnabledGlobally.mockResolvedValue(false);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("OidcSignInService", () => {
  describe("provider (#175 criterion 4)", () => {
    it("rejects a provider that is not among the enabled providers, with no lookup and no write", async () => {
      providerRepository.findEnabled.mockResolvedValue([]);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "unknown-provider" });
      expectNoUserLookupAndNoWrite();
    });

    it("rejects a provider id that only starts like an enabled one", async () => {
      await expect(signIn(verifiedClaims, "oidc-prov_10")).resolves.toEqual({
        allowed: false,
        error: "unknown-provider",
      });
    });
  });

  describe("email claim (#175 criterion 6)", () => {
    it.each([
      ["no email claim", { sub: "sub-123", email_verified: true }],
      ["an empty email", { ...verifiedClaims, email: "   " }],
      ["an email that is not a string", { ...verifiedClaims, email: 42 }],
      ["an email with no domain", { ...verifiedClaims, email: "ada@" }],
      ["an email with no local part", { ...verifiedClaims, email: "@uni.edu" }],
      ["an email with no @", { ...verifiedClaims, email: "ada" }],
    ])("rejects %s with missing-email, with no lookup and no write", async (_case, claims) => {
      await expect(signIn(claims)).resolves.toEqual({ allowed: false, error: "missing-email" });
      expectNoUserLookupAndNoWrite();
    });
  });

  describe("email_verified claim (#175 criterion 5)", () => {
    it.each([
      ["missing", undefined],
      ["false", false],
      ["the string true", "true"],
      ["the number 1", 1],
      ["null", null],
    ])("rejects a first login when email_verified is %s, before any user lookup", async (_case, value) => {
      await expect(signIn({ ...verifiedClaims, email_verified: value })).resolves.toEqual({
        allowed: false,
        error: "unverified-email",
      });
      expectNoUserLookupAndNoWrite();
    });

    it("rejects a returning linked user whose email is no longer verified", async () => {
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await expect(signIn({ ...verifiedClaims, email_verified: false })).resolves.toEqual({
        allowed: false,
        error: "unverified-email",
      });
      expect(signInRepository.findUserByAccount).not.toHaveBeenCalled();
    });
  });

  describe("returning linked user (#175 criteria 8 and 16)", () => {
    it("signs in the user that owns the Account row for this provider and this sub", async () => {
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await expect(signIn()).resolves.toEqual({ allowed: true, user: linkedUser, isNewUser: false });
      expect(signInRepository.findUserByAccount).toHaveBeenCalledWith({
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
      });
    });

    it("rejects a linked user that is locked, with no email lookup and no write", async () => {
      signInRepository.findUserByAccount.mockResolvedValue({ ...linkedUser, locked: true });

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "user-account-locked" });
      expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).not.toHaveBeenCalled();
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("does not look a returning user up by email and does not write", async () => {
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await signIn();

      expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).not.toHaveBeenCalled();
      expect(signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails).not.toHaveBeenCalled();
      expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("signs a returning user in when new accounts are off and sign-up is disabled site-wide", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowSignup: false }]);
      featureRepository.checkIfFeatureIsEnabledGlobally.mockResolvedValue(true);
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await expect(signIn()).resolves.toEqual({ allowed: true, user: linkedUser, isNewUser: false });
    });

    it("asks for the Account row of the provider that sent the login, not of another provider", async () => {
      providerRepository.findEnabled.mockResolvedValue([uniProvider, { ...uniProvider, id: "prov_2" }]);

      await signIn(verifiedClaims, "oidc-prov_2", "sub-123");

      expect(signInRepository.findUserByAccount).toHaveBeenCalledWith({
        provider: "oidc-prov_2",
        providerAccountId: "sub-123",
      });
    });
  });

  describe("email change at the provider (#176, #131 criterion 31)", () => {
    const newEmailClaims = { ...verifiedClaims, email: "ada.king@uni.edu" };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-13T10:00:00.000Z"));
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function expectNoticeAndOldEmail(newEmail: string) {
      expect(signInRepository.updateEmail).not.toHaveBeenCalled();
      expect(signInRepository.saveEmailChangeNotice).toHaveBeenCalledTimes(1);
      expect(signInRepository.saveEmailChangeNotice).toHaveBeenCalledWith(7, {
        providerName: "University SSO",
        newEmail,
        date: "2026-12-13T10:00:00.000Z",
      });
    }

    it("updates the email of the user that owns the Account row, and signs that user in", async () => {
      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: true,
        user: { ...linkedUser, email: "ada.king@uni.edu" },
        isNewUser: false,
      });
      expect(signInRepository.updateEmail).toHaveBeenCalledTimes(1);
      expect(signInRepository.updateEmail).toHaveBeenCalledWith(7, "ada.king@uni.edu");
      expect(signInRepository.saveEmailChangeNotice).not.toHaveBeenCalled();
    });

    it("finds the user by the Account row only, and never by the new or the old email", async () => {
      await signIn(newEmailClaims);

      expect(signInRepository.findUserByAccount).toHaveBeenCalledWith({
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
      });
      expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).not.toHaveBeenCalled();
      expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
      expect(signInRepository.createAccount).not.toHaveBeenCalled();
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("stores the new email trimmed and lower-cased", async () => {
      await signIn({ ...verifiedClaims, email: "  Ada.King@UNI.edu " });

      expect(signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails).toHaveBeenCalledWith(
        "ada.king@uni.edu"
      );
      expect(signInRepository.updateEmail).toHaveBeenCalledWith(7, "ada.king@uni.edu");
    });

    it("does not treat a difference in case only as a change", async () => {
      signInRepository.findUserByAccount.mockResolvedValue({ ...linkedUser, email: "Ada@Uni.edu" });

      await expect(signIn()).resolves.toEqual({
        allowed: true,
        user: { ...linkedUser, email: "Ada@Uni.edu" },
        isNewUser: false,
      });
      expect(signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("keeps the old email and stores a notice when another user has the new email", async () => {
      signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails.mockResolvedValue(99);

      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
      expectNoticeAndOldEmail("ada.king@uni.edu");
    });

    it("keeps the old email and stores a notice when the new email is a secondary email of the user", async () => {
      signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails.mockResolvedValue(7);

      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
      expectNoticeAndOldEmail("ada.king@uni.edu");
    });

    it("keeps the old email and stores a notice when the new domain is not on the allowed list", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["uni.edu"] }]);

      await expect(signIn({ ...verifiedClaims, email: "ada@other.org" })).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
      expectNoticeAndOldEmail("ada@other.org");
      expect(signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails).not.toHaveBeenCalled();
    });

    it("updates the email when the new domain is on the allowed list", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["uni.edu"] }]);

      await signIn(newEmailClaims);

      expect(signInRepository.updateEmail).toHaveBeenCalledWith(7, "ada.king@uni.edu");
    });

    it("keeps the old email and stores a notice when the write loses a race for the new email", async () => {
      signInRepository.updateEmail.mockResolvedValue(false);

      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
      expect(signInRepository.saveEmailChangeNotice).toHaveBeenCalledWith(7, {
        providerName: "University SSO",
        newEmail: "ada.king@uni.edu",
        date: "2026-12-13T10:00:00.000Z",
      });
    });

    it("updates the email when new accounts are off and sign-up is disabled site-wide", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowSignup: false }]);
      featureRepository.checkIfFeatureIsEnabledGlobally.mockResolvedValue(true);

      await signIn(newEmailClaims);

      expect(signInRepository.updateEmail).toHaveBeenCalledWith(7, "ada.king@uni.edu");
    });

    it("rejects a new email that the provider did not verify, and changes nothing", async () => {
      await expect(signIn({ ...newEmailClaims, email_verified: false })).resolves.toEqual({
        allowed: false,
        error: "unverified-email",
      });
      expectNoWrite();
    });

    it("rejects a locked user before the email change, and changes nothing", async () => {
      signInRepository.findUserByAccount.mockResolvedValue({ ...linkedUser, locked: true });

      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: false,
        error: "user-account-locked",
      });
      expect(signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("signs the user in with the old email when the notice cannot be saved", async () => {
      signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails.mockResolvedValue(99);
      signInRepository.saveEmailChangeNotice.mockRejectedValue(new Error("database is down"));

      await expect(signIn(newEmailClaims)).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
    });

    it("passes a database error from the email update on, and does not allow the login", async () => {
      signInRepository.updateEmail.mockRejectedValue(new Error("database is down"));

      await expect(signIn(newEmailClaims)).rejects.toThrow("database is down");
    });
  });

  describe("invited user (#176, #131 criterion 29)", () => {
    /** A first login whose email is the primary email of an invited row. The provider owns no domain. */
    function givenInvitedUser(user: Partial<typeof invitedUser> & { role?: "USER" | "ADMIN" } = {}) {
      signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(51);
      signInRepository.findUserByEmail.mockResolvedValue({ ...invitedUser, ...user });
      signInRepository.findTeamByIdAndMemberUserId.mockResolvedValue(invitedTeam);
    }

    async function expectNotAccepted() {
      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-account-exists" });
      expectNoWrite();
    }

    it("accepts the invite: one write adds the Account key, the name and a username to the invited user", async () => {
      givenInvitedUser();

      await expect(signIn()).resolves.toEqual({
        allowed: true,
        user: { id: 51, email: "ada@uni.edu", twoFactorEnabled: false, locked: false },
        isNewUser: false,
      });
      expect(signInRepository.acceptInviteWithAccount).toHaveBeenCalledTimes(1);
      expect(signInRepository.acceptInviteWithAccount).toHaveBeenCalledWith({
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
        userId: 51,
        email: "ada@uni.edu",
        name: "Ada Lovelace",
        username: expect.stringMatching(/^ada-lovelace-[a-z0-9]{6}$/),
      });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
      expect(signInRepository.createAccount).not.toHaveBeenCalled();
    });

    it("accepts the membership of the team of the invite, as the invite link does", async () => {
      givenInvitedUser();

      await signIn();

      expect(signInRepository.findTeamByIdAndMemberUserId).toHaveBeenCalledWith(300, 51);
      expect(createOrUpdateMemberships).toHaveBeenCalledTimes(1);
      expect(createOrUpdateMemberships).toHaveBeenCalledWith({ user: { id: 51 }, team: invitedTeam });
    });

    it("accepts the invite when new accounts are off, sign-up is disabled site-wide and the domain is not allowed", async () => {
      givenInvitedUser();
      providerRepository.findEnabled.mockResolvedValue([
        { ...uniProvider, allowSignup: false, allowedDomains: ["other.org"] },
      ]);
      vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "true");
      featureRepository.checkIfFeatureIsEnabledGlobally.mockResolvedValue(true);

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 51 } });
    });

    it("falls back to preferred_username and then to the local part for the name", async () => {
      givenInvitedUser();

      await signIn({
        sub: "sub-123",
        email: "ada@uni.edu",
        email_verified: true,
        preferred_username: "adal",
      });
      await signIn({ sub: "sub-123", email: "ada@uni.edu", email_verified: true });

      expect(signInRepository.acceptInviteWithAccount.mock.calls[0][0].name).toBe("adal");
      expect(signInRepository.acceptInviteWithAccount.mock.calls[1][0].name).toBe("ada");
    });

    it("does not accept when the provider did not verify the email", async () => {
      givenInvitedUser();

      await expect(signIn({ ...verifiedClaims, email_verified: false })).resolves.toEqual({
        allowed: false,
        error: "unverified-email",
      });
      expectNoWrite();
    });

    it("does not treat a user with a password as invited", async () => {
      givenInvitedUser({ hasPassword: true });
      await expectNotAccepted();
    });

    it("does not treat a user with a username as invited", async () => {
      givenInvitedUser({ hasUsername: true });
      await expectNotAccepted();
    });

    it("does not treat a user with a verified email as invited, and leaves that user to the auto-link rule", async () => {
      givenInvitedUser({ emailVerified: true });
      await expectNotAccepted();
    });

    it("does not treat a user with the ADMIN role as invited", async () => {
      givenInvitedUser({ role: "ADMIN" });
      await expectNotAccepted();
    });

    it("does not treat a user with an OIDC login as invited", async () => {
      givenInvitedUser({ hasOidcAccount: true });
      await expectNotAccepted();
    });

    it("does not treat a user with 2FA as invited", async () => {
      givenInvitedUser({ twoFactorEnabled: true });
      await expectNotAccepted();
    });

    it("does not accept when the email is only a secondary email of the user", async () => {
      signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(51);
      signInRepository.findUserByEmail.mockResolvedValue(null);

      await expectNotAccepted();
    });

    it("does not accept when a secondary email row has the address", async () => {
      givenInvitedUser();
      signInRepository.findUserIdBySecondaryEmail.mockResolvedValue(77);

      await expectNotAccepted();
    });

    it("does not accept an email with a letter that lower-cases to an ASCII letter", async () => {
      givenInvitedUser({ email: "kim@uni.edu" });

      // U+212A, the Kelvin sign, becomes "k" in lower case.
      await expect(signIn({ ...verifiedClaims, email: "\u212aim@uni.edu" })).resolves.toEqual({
        allowed: false,
        error: "oidc-account-exists",
      });
      expect(signInRepository.findUserByEmail).toHaveBeenCalledWith("kim@uni.edu");
      expectNoWrite();
    });

    it("rejects a locked invited user, and writes nothing", async () => {
      givenInvitedUser({ locked: true });

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "user-account-locked" });
      expectNoWrite();
    });

    it("creates no membership when the user has no membership row in the team of the invite", async () => {
      givenInvitedUser();
      signInRepository.findTeamByIdAndMemberUserId.mockResolvedValue(null);

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 51 } });
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
    });

    it("looks for no team when the invited user has no team", async () => {
      givenInvitedUser({ invitedTo: null });

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 51 } });
      expect(signInRepository.findTeamByIdAndMemberUserId).not.toHaveBeenCalled();
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
    });

    it("signs the user in when the membership cannot be accepted", async () => {
      givenInvitedUser();
      createOrUpdateMemberships.mockRejectedValue(new Error("database is down"));

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 51 } });
    });

    it("rejects when the row changed or the sub was taken since the lookup, and touches no membership", async () => {
      givenInvitedUser();
      signInRepository.acceptInviteWithAccount.mockResolvedValue(false);
      signInRepository.findUserByAccount
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...linkedUser, id: 9 });

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-account-exists" });
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
    });

    it("allows the login when the same login accepted the invite first", async () => {
      givenInvitedUser();
      signInRepository.acceptInviteWithAccount.mockResolvedValue(false);
      signInRepository.findUserByAccount
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...linkedUser, id: 51 });

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 51 } });
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
    });

    it("passes a database error from the write on, and does not allow the login", async () => {
      givenInvitedUser();
      signInRepository.acceptInviteWithAccount.mockRejectedValue(new Error("database is down"));

      await expect(signIn()).rejects.toThrow("database is down");
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
    });

    it("does not use the invite path for a user that the auto-link rule links", async () => {
      givenLinkableUser();

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 42 } });
      expect(signInRepository.acceptInviteWithAccount).not.toHaveBeenCalled();
      expect(createOrUpdateMemberships).not.toHaveBeenCalled();
      expect(signInRepository.createAccount).toHaveBeenCalledTimes(1);
    });
  });

  describe("email of an existing user (#175 criterion 9)", () => {
    it("rejects a first login whose email belongs to an existing user, and writes nothing", async () => {
      signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(42);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-account-exists" });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("looks the email up trimmed and lower-cased", async () => {
      await signIn({ ...verifiedClaims, email: "  Ada@Uni.EDU " });

      expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).toHaveBeenCalledWith("ada@uni.edu");
    });

    it("reports the existing account before the sign-up rules", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowSignup: false }]);
      signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(42);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-account-exists" });
    });
  });

  describe("sign-up rules (#175 criteria 10 and 11)", () => {
    it("rejects a first login when the provider does not allow new accounts", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowSignup: false }]);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-signup-not-allowed" });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("rejects a first login when the email domain is not on the allowed list", async () => {
      providerRepository.findEnabled.mockResolvedValue([
        { ...uniProvider, allowedDomains: ["staff.uni.edu"] },
      ]);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-signup-not-allowed" });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("does not accept a subdomain of an allowed domain", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["uni.edu"] }]);

      await expect(signIn({ ...verifiedClaims, email: "ada@mail.uni.edu" })).resolves.toEqual({
        allowed: false,
        error: "oidc-signup-not-allowed",
      });
    });

    it("uses the part after the last @ as the domain", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["uni.edu"] }]);

      await expect(signIn({ ...verifiedClaims, email: "ada@uni.edu@evil.org" })).resolves.toEqual({
        allowed: false,
        error: "oidc-signup-not-allowed",
      });
    });

    it("matches the allowed domain without regard to case", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["Uni.EDU"] }]);

      await expect(signIn({ ...verifiedClaims, email: "Ada@UNI.edu" })).resolves.toEqual({
        allowed: true,
        user: createdUser,
        isNewUser: true,
      });
    });

    it("rejects a first login when the environment disables sign-up, even if the provider allows it", async () => {
      vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "true");

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-signup-not-allowed" });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("rejects a first login when the disable-signup feature is on, even if the provider allows it", async () => {
      featureRepository.checkIfFeatureIsEnabledGlobally.mockResolvedValue(true);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-signup-not-allowed" });
      expect(featureRepository.checkIfFeatureIsEnabledGlobally).toHaveBeenCalledWith("disable-signup");
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });
  });

  describe("new user (#175 criteria 7, 12 and 13)", () => {
    it("creates the user with the lower-cased email and the Account key, and allows the login", async () => {
      await expect(signIn({ ...verifiedClaims, email: "Ada@Uni.edu" })).resolves.toEqual({
        allowed: true,
        user: createdUser,
        isNewUser: true,
      });

      expect(signInRepository.createUserWithAccount).toHaveBeenCalledTimes(1);
      expect(signInRepository.createUserWithAccount.mock.calls[0][0]).toMatchObject({
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
        email: "ada@uni.edu",
        name: "Ada Lovelace",
      });
    });

    it("builds the username from the name and six random characters", async () => {
      await signIn();

      const { username } = signInRepository.createUserWithAccount.mock.calls[0][0];
      expect(username).toMatch(/^ada-lovelace-[a-z0-9]{6}$/);
    });

    it.each([
      ["the name claim", { name: " Ada Lovelace ", preferred_username: "alovelace" }, "Ada Lovelace"],
      [
        "preferred_username when there is no name",
        { name: undefined, preferred_username: "alovelace" },
        "alovelace",
      ],
      [
        "preferred_username when the name is only spaces",
        { name: "  ", preferred_username: "alovelace" },
        "alovelace",
      ],
      ["the part of the email before @ when both are missing", { name: undefined }, "ada"],
      ["the part of the email before @ when the name is not a string", { name: 42 }, "ada"],
    ])("takes the name from %s", async (_case, claims, expected) => {
      await signIn({ ...verifiedClaims, ...claims });

      expect(signInRepository.createUserWithAccount.mock.calls[0][0].name).toBe(expected);
    });

    it("rejects with oidc-account-exists when the write loses a race for the email or the sub", async () => {
      signInRepository.createUserWithAccount.mockResolvedValue(null);

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "oidc-account-exists" });
    });
  });

  describe("auto-link to an existing user (#176, #131 criterion 27a)", () => {
    const exists = { allowed: false, error: "oidc-account-exists" };

    it("links the login to the user that has the email as primary email, and signs that user in", async () => {
      givenLinkableUser();

      await expect(signIn()).resolves.toEqual({
        allowed: true,
        user: { id: 42, email: "ada@uni.edu", twoFactorEnabled: false, locked: false },
        isNewUser: false,
      });
      expect(signInRepository.createAccount).toHaveBeenCalledTimes(1);
      expect(signInRepository.createAccount).toHaveBeenCalledWith({
        provider: "oidc-prov_1",
        providerAccountId: "sub-123",
        userId: 42,
        email: "ada@uni.edu",
      });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("gives the 2FA state of the linked user to the caller", async () => {
      givenLinkableUser({ twoFactorEnabled: true });

      const result = await signIn();

      expect(result).toMatchObject({ allowed: true, user: { twoFactorEnabled: true } });
    });

    it("links when new accounts are off and sign-up is disabled site-wide", async () => {
      givenLinkableUser();
      providerRepository.findEnabled.mockResolvedValue([{ ...owningProvider, allowSignup: false }]);
      vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "true");

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 42 } });
    });

    it("matches the owned domain without regard to case or surrounding spaces", async () => {
      givenLinkableUser();
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, ownedDomains: [" Uni.EDU "] }]);

      await expect(signIn()).resolves.toMatchObject({ allowed: true });
    });

    it.each([
      ["the provider has no owned-domain field", uniProvider],
      ["the owned list is empty", { ...uniProvider, ownedDomains: [] }],
      ["the domain is not on the owned list", { ...uniProvider, ownedDomains: ["other.edu"] }],
      ["the domain is a subdomain of an owned domain", { ...uniProvider, ownedDomains: ["edu"] }],
      ["an owned domain is a subdomain of the domain", { ...uniProvider, ownedDomains: ["cs.uni.edu"] }],
      ["the domain only ends like an owned domain", { ...uniProvider, ownedDomains: ["i.edu"] }],
      [
        "the domain is allowed for sign-up but not owned",
        { ...uniProvider, allowedDomains: ["uni.edu"], ownedDomains: [] },
      ],
    ])("rejects and writes nothing when %s", async (_case, provider) => {
      givenLinkableUser();
      providerRepository.findEnabled.mockResolvedValue([provider]);

      await expect(signIn()).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("uses the part after the last @ as the domain", async () => {
      givenLinkableUser({ email: '"uni.edu@"@evil.example' });
      providerRepository.findEnabled.mockResolvedValue([owningProvider]);

      await expect(signIn({ ...verifiedClaims, email: '"uni.edu@"@evil.example' })).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("never links a user with the ADMIN role", async () => {
      givenLinkableUser({ role: "ADMIN" });

      await expect(signIn()).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("does not link a user whose own email was never verified", async () => {
      givenLinkableUser({ emailVerified: false });

      await expect(signIn()).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("does not link when the email is only a secondary email of the user", async () => {
      givenLinkableUser();
      signInRepository.findUserByEmail.mockResolvedValue(null);

      await expect(signIn()).resolves.toEqual(exists);
      expect(signInRepository.findUserByEmail).toHaveBeenCalledWith("ada@uni.edu");
      expectNoWrite();
    });

    it.each([
      ["another user", 43],
      ["the same user", 42],
    ])("does not link when %s also holds the address as a secondary email", async (_case, userId) => {
      givenLinkableUser();
      signInRepository.findUserIdBySecondaryEmail.mockResolvedValue(userId);

      await expect(signIn()).resolves.toEqual(exists);
      expect(signInRepository.findUserIdBySecondaryEmail).toHaveBeenCalledWith("ada@uni.edu");
      expectNoWrite();
    });

    it("does not link a user that already has an OIDC login, at this provider or another", async () => {
      givenLinkableUser({ hasOidcAccount: true });

      await expect(signIn()).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("does not link a role that is not the plain user role", async () => {
      givenLinkableUser({ role: "OWNER" as "ADMIN" });

      await expect(signIn()).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("does not link an email with a letter that lower-cases to an ASCII letter", async () => {
      givenLinkableUser();

      // U+212A, the Kelvin sign, becomes "k" in lower case.
      await expect(
        signIn({ ...verifiedClaims, email: "ada@uni.edu".replace("a@", "a\u212A@") })
      ).resolves.toEqual(exists);
      expectNoWrite();
    });

    it("looks the user up and links with the trimmed, lower-cased email", async () => {
      givenLinkableUser();

      await signIn({ ...verifiedClaims, email: "  Ada@Uni.EDU " });

      expect(signInRepository.findUserByEmail).toHaveBeenCalledWith("ada@uni.edu");
      expect(signInRepository.createAccount.mock.calls[0][0].email).toBe("ada@uni.edu");
    });

    it("passes a database error from the write on, and does not allow the login", async () => {
      givenLinkableUser();
      signInRepository.createAccount.mockRejectedValue(new Error("connection lost"));

      await expect(signIn()).rejects.toThrow("connection lost");
    });

    it("rejects a locked user that could link, and writes nothing", async () => {
      givenLinkableUser({ locked: true });

      await expect(signIn()).resolves.toEqual({ allowed: false, error: "user-account-locked" });
      expectNoWrite();
    });

    it.each([
      ["the domain is not owned", { ...uniProvider, ownedDomains: [] }, {}],
      ["the user is an admin", owningProvider, { role: "ADMIN" as const }],
      ["the user's email is not verified", owningProvider, { emailVerified: false }],
    ])("does not tell that the user is locked when %s", async (_case, provider, user) => {
      givenLinkableUser({ ...user, locked: true });
      providerRepository.findEnabled.mockResolvedValue([provider]);

      await expect(signIn()).resolves.toEqual(exists);
    });

    it("does not link when the provider did not verify the email", async () => {
      givenLinkableUser();

      await expect(signIn({ ...verifiedClaims, email_verified: "true" })).resolves.toEqual({
        allowed: false,
        error: "unverified-email",
      });
      expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
      expectNoWrite();
    });

    it("allows the login when the same login wrote the Account row first", async () => {
      givenLinkableUser();
      signInRepository.createAccount.mockResolvedValue(false);
      signInRepository.findUserByAccount.mockResolvedValueOnce(null).mockResolvedValueOnce(linkedUser);
      signInRepository.findUserByEmail.mockResolvedValue({ ...existingUser, id: 7 });

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 7 }, isNewUser: false });
    });

    it.each([
      ["another user", { ...linkedUser, id: 99 }],
      ["no user", null],
    ])("rejects when the write fails and the Account row belongs to %s", async (_case, winner) => {
      givenLinkableUser();
      signInRepository.createAccount.mockResolvedValue(false);
      signInRepository.findUserByAccount.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);

      await expect(signIn()).resolves.toEqual(exists);
    });

    it("does not look for a user to link when no user holds the email", async () => {
      providerRepository.findEnabled.mockResolvedValue([owningProvider]);

      await expect(signIn()).resolves.toMatchObject({ allowed: true, isNewUser: true });
      expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
      expect(signInRepository.createAccount).not.toHaveBeenCalled();
    });

    it("does not look for a user to link when the Account row already exists", async () => {
      providerRepository.findEnabled.mockResolvedValue([owningProvider]);
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await expect(signIn()).resolves.toMatchObject({ allowed: true, user: { id: 7 } });
      expect(signInRepository.findUserByEmail).not.toHaveBeenCalled();
      expect(signInRepository.createAccount).not.toHaveBeenCalled();
    });
  });
});
