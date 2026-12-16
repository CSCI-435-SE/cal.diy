import type { OidcProviderPublicDto } from "@calcom/lib/dto/OidcProviderDto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OidcSignInService } from "./OidcSignInService";

const providerRepository = { findEnabled: vi.fn() };
const signInRepository = {
  findUserByAccount: vi.fn(),
  findUserIdByEmailIncludeSecondaryEmails: vi.fn(),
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
  expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_DISABLE_SIGNUP", "");
  // The default is a first login that is allowed to create a user.
  providerRepository.findEnabled.mockResolvedValue([uniProvider]);
  signInRepository.findUserByAccount.mockResolvedValue(null);
  signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(null);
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

      await signIn({ ...verifiedClaims, email: "changed@other.org" });

      expect(signInRepository.findUserIdByEmailIncludeSecondaryEmails).not.toHaveBeenCalled();
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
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

  describe("email format of a new user", () => {
    it.each([
      ["two addresses in one claim", "victim@corp.com,ada@uni.edu"],
      ["a space inside the address", "ada king@uni.edu"],
      ["a line break inside the address", "ada\nbcc:x@uni.edu"],
      ["a domain with no dot", "ada@localhost"],
      ["a display name around the address", "Ada <ada@uni.edu>"],
      // U+212A, the Kelvin sign, becomes "k" in lower case.
      ["a letter that lower-cases to an ASCII letter", "\u212aim@uni.edu"],
      ["more than 254 characters", `${"a".repeat(250)}@uni.edu`],
    ])("creates no user for an email that is not one plain address: %s", async (_case, email) => {
      await expect(signIn({ ...verifiedClaims, email })).resolves.toEqual({
        allowed: false,
        error: "missing-email",
      });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it("does not let a second address pass the allowed-domains list", async () => {
      providerRepository.findEnabled.mockResolvedValue([{ ...uniProvider, allowedDomains: ["uni.edu"] }]);

      await expect(signIn({ ...verifiedClaims, email: "victim@corp.com,ada@uni.edu" })).resolves.toEqual({
        allowed: false,
        error: "missing-email",
      });
      expect(signInRepository.createUserWithAccount).not.toHaveBeenCalled();
    });

    it.each([
      ["ada+calendar@uni.edu"],
      ["o'brien@uni.edu"],
      ["Ada.Lovelace@Mail.Uni.EDU"],
    ])("creates the user for the plain address %s", async (email) => {
      await expect(signIn({ ...verifiedClaims, email })).resolves.toMatchObject({ allowed: true });
      expect(signInRepository.createUserWithAccount.mock.calls[0][0].email).toBe(email.toLowerCase());
    });

    it("still signs in a returning linked user whose provider sends such an email", async () => {
      signInRepository.findUserByAccount.mockResolvedValue(linkedUser);

      await expect(signIn({ ...verifiedClaims, email: "ada@localhost" })).resolves.toEqual({
        allowed: true,
        user: linkedUser,
        isNewUser: false,
      });
    });

    it("reports an existing account before the format", async () => {
      signInRepository.findUserIdByEmailIncludeSecondaryEmails.mockResolvedValue(42);

      await expect(signIn({ ...verifiedClaims, email: "ada@localhost" })).resolves.toEqual({
        allowed: false,
        error: "oidc-account-exists",
      });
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
});
