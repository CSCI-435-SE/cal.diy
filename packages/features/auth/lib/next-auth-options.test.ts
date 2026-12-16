import process from "node:process";
import { IdentityProvider, UserPermissionRole } from "@calcom/prisma/enums";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCode } from "./ErrorCode";

// Mock dependencies
vi.mock("@calcom/prisma", () => ({
  prisma: {
    user: {
      update: vi.fn(),
    },
  },
  default: {
    user: {
      update: vi.fn(),
    },
  },
}));

const mockFindByEmailAndIncludeProfilesAndPassword = vi.fn();
const mockUserRepoFindById = vi.fn();

vi.mock("@calcom/features/users/repositories/UserRepository", () => {
  return {
    UserRepository: vi.fn().mockImplementation(function () {
      return {
        findByEmailAndIncludeProfilesAndPassword: mockFindByEmailAndIncludeProfilesAndPassword,
        findById: mockUserRepoFindById,
      };
    }),
  };
});

const mockRequiresTwoFactorSetup = vi.fn().mockResolvedValue(false);

vi.mock("./requiresTwoFactorSetup", () => ({
  requiresTwoFactorSetup: (...args: unknown[]) => mockRequiresTwoFactorSetup(...args),
}));

vi.mock("./verifyPassword", () => ({
  verifyPassword: vi.fn(),
}));

vi.mock("@calcom/lib/checkRateLimitAndThrowError", () => ({
  checkRateLimitAndThrowError: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@calcom/lib/server/PiiHasher", () => ({
  hashEmail: vi.fn((email: string) => `hashed_${email}`),
}));

vi.mock("@calcom/lib/totp", () => ({
  totpAuthenticatorCheck: vi.fn(),
}));

vi.mock("@calcom/lib/crypto", () => ({
  symmetricDecrypt: vi.fn(),
  symmetricEncrypt: vi.fn(),
}));

vi.mock("@calcom/lib/auth/isPasswordValid", () => ({
  isPasswordValid: vi.fn(),
}));

vi.mock("@calcom/lib/env", () => ({
  isENVDev: false,
}));

vi.mock("@calcom/lib/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@calcom/lib/constants")>();
  return {
    ...actual,
    IS_TEAM_BILLING_ENABLED: false,
    ENABLE_PROFILE_SWITCHER: false,
    WEBAPP_URL: "http://localhost:3000",
  };
});

vi.mock("@calcom/lib/logger", () => ({
  default: {
    getSubLogger: vi.fn(() => ({
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    })),
  },
}));

vi.mock("@calcom/lib/safeStringify", () => ({
  safeStringify: vi.fn((obj) => JSON.stringify(obj)),
}));

vi.mock("./next-auth-custom-adapter", () => ({
  default: vi.fn(() => ({
    linkAccount: vi.fn(),
  })),
}));

vi.mock("@calcom/i18n/server", () => ({
  getTranslation: vi.fn().mockResolvedValue((key: string) => key),
}));

vi.mock("@calcom/features/profile/repositories/ProfileRepository", () => ({
  ProfileRepository: {
    findAllProfilesForUserIncludingMovedUser: vi.fn(),
    findByUpIdWithAuth: vi.fn(),
  },
}));

// Additional mocks for signIn/JWT callback tests
const mockCredentialRepoFindFirst = vi.fn();
const mockCredentialRepoFindFirstByUserIdAndType = vi.fn();
const mockCredentialRepoCreate = vi.fn();
const mockBuildCredentialCreateData = vi.fn();
const mockUpdateProfilePhotoMicrosoft = vi.fn();
const mockUpdateProfilePhotoGoogle = vi.fn();
const mockGetIdentityProvider = vi.fn();
const mockWaitUntil = vi.fn();
const mockPrismaUserFindFirst = vi.fn();
const mockPrismaUserCreate = vi.fn();
const mockPrismaUserUpdate = vi.fn();
const mockPrismaTeamFindFirst = vi.fn();
const mockPrismaSelectedCalendarCreate = vi.fn();
const mockLinkAccount = vi.fn();
const mockPrismaAccountFindUnique = vi.fn();
const mockOidcSignIn = vi.fn();

vi.mock("@calcom/features/auth/oidc/di/OidcSignInService.container", () => ({
  getOidcSignInService: () => ({ signIn: (...args: unknown[]) => mockOidcSignIn(...args) }),
}));

const mockGetConnectedLoginService = vi.fn();

vi.mock("@calcom/features/auth/oidc/di/OidcConnectedLoginService.container", () => ({
  getOidcConnectedLoginService: () => mockGetConnectedLoginService(),
}));

vi.mock("@calcom/features/credentials/repositories/CredentialRepository", () => ({
  CredentialRepository: {
    findFirstByAppIdAndUserId: (...args: unknown[]) => mockCredentialRepoFindFirst(...args),
    findFirstByUserIdAndType: (...args: unknown[]) => mockCredentialRepoFindFirstByUserIdAndType(...args),
    create: (...args: unknown[]) => mockCredentialRepoCreate(...args),
  },
}));

vi.mock("@calcom/features/credentials/services/CredentialDataService", () => ({
  buildCredentialCreateData: (...args: unknown[]) => mockBuildCredentialCreateData(...args),
}));

vi.mock("@calcom/app-store/_utils/oauth/updateProfilePhotoMicrosoft", () => ({
  updateProfilePhotoMicrosoft: (...args: unknown[]) => mockUpdateProfilePhotoMicrosoft(...args),
}));

vi.mock("@calcom/app-store/_utils/oauth/updateProfilePhotoGoogle", () => ({
  updateProfilePhotoGoogle: (...args: unknown[]) => mockUpdateProfilePhotoGoogle(...args),
}));

vi.mock("@calcom/features/auth/lib/identityProviders", () => ({
  getIdentityProvider: (...args: unknown[]) => mockGetIdentityProvider(...args),
}));

vi.mock("@calcom/features/auth/lib/outlook", () => ({
  OUTLOOK_CLIENT_ID: "mock-client-id",
  OUTLOOK_CLIENT_SECRET: "mock-client-secret",
  OUTLOOK_LOGIN_ENABLED: true,
  IS_OUTLOOK_LOGIN_ENABLED: true,
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: (...args: unknown[]) => mockWaitUntil(...args),
}));

vi.mock("@calcom/lib/default-cookies", () => ({
  defaultCookies: vi.fn(() => ({})),
}));

vi.mock("@calcom/lib/random", () => ({
  randomString: vi.fn(() => "abc123"),
}));

vi.mock("@calcom/lib/slugify", () => ({
  default: vi.fn((s: string) => s.toLowerCase().replace(/\s+/g, "-")),
}));

vi.mock("@calcom/app-store/googlecalendar/lib/CalendarService", () => ({
  createGoogleCalendarServiceWithGoogleType: vi.fn(),
}));

vi.mock("googleapis-common", () => ({
  OAuth2Client: vi.fn(),
}));

vi.mock("@googleapis/calendar", () => ({
  calendar_v3: {
    Calendar: vi.fn(),
  },
}));

vi.mock("next-auth/jwt", () => ({
  encode: vi.fn(),
  decode: vi.fn(),
}));

vi.mock("./signJwt", () => ({
  default: vi.fn().mockResolvedValue("mock-jwt"),
}));

const mockVerifyJwt = vi.fn();

vi.mock("./verifyJwt", () => ({
  default: (...args: unknown[]) => mockVerifyJwt(...args),
}));

vi.mock("./dub", () => ({
  dub: { track: { lead: vi.fn() } },
}));

vi.mock("../signup/utils/getOrgUsernameFromEmail", () => ({
  getOrgUsernameFromEmail: vi.fn((email: string) => email.split("@")[0]),
}));

vi.mock("next-auth/providers/azure-ad", () => ({ default: vi.fn() }));
vi.mock("next-auth/providers/credentials", () => ({ default: vi.fn(() => ({ id: "credentials" })) }));
vi.mock("next-auth/providers/email", () => ({ default: vi.fn() }));
vi.mock("next-auth/providers/google", () => ({ default: vi.fn() }));

describe("CredentialsProvider authorize", () => {
  let authorizeCredentials: typeof import("./next-auth-options").authorizeCredentials;
  let verifyPassword: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockFindByEmailAndIncludeProfilesAndPassword.mockReset();

    const verifyPasswordModule = await import("./verifyPassword");
    verifyPassword = verifyPasswordModule.verifyPassword;

    // Import the exported authorize function directly
    const authModule = await import("./next-auth-options");
    authorizeCredentials = authModule.authorizeCredentials;
  });

  const createMockUser = (overrides: Partial<any> = {}) => ({
    id: 1,
    email: "test@example.com",
    name: "Test User",
    username: "testuser",
    role: UserPermissionRole.USER,
    locked: false,
    identityProvider: IdentityProvider.CAL,
    twoFactorEnabled: false,
    twoFactorSecret: null,
    backupCodes: null,
    password: {
      hash: "$2a$10$hashedpassword",
    },
    allProfiles: [
      {
        id: 1,
        upId: "usr_123",
        username: "testuser",
      },
    ],
    teams: [],
    ...overrides,
  });

  describe("Password validation", () => {
    it("should throw error when user has no password hash with CAL identity provider", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.CAL,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("should throw error when user has no password hash with Google identity provider", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.GOOGLE,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("should throw error when user has no password hash with SAML identity provider", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.SAML,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("should throw error when user has no password hash even with TOTP code provided", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.CAL,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
          totpCode: "123456",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("should throw error when user has no password hash with Google identity provider and TOTP code", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.GOOGLE,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
          totpCode: "123456",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("should throw error when user has no password hash with SAML identity provider and TOTP code", async () => {
      const mockUser = createMockUser({
        password: null,
        identityProvider: IdentityProvider.SAML,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "password123",
          totpCode: "123456",
        } as any)
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });
  });

  describe("TOTP step after an identity-provider login", () => {
    const originalKey = process.env.CALENDSO_ENCRYPTION_KEY;

    beforeEach(async () => {
      process.env.CALENDSO_ENCRYPTION_KEY = "test";
      const { symmetricDecrypt } = await import("@calcom/lib/crypto");
      vi.mocked(symmetricDecrypt).mockReturnValue("a".repeat(32));
      mockVerifyJwt.mockResolvedValue({ payload: { email: "test@example.com" } });
    });

    afterEach(() => {
      process.env.CALENDSO_ENCRYPTION_KEY = originalKey;
    });

    type Credentials = Parameters<typeof authorizeCredentials>[0];

    const createTwoFactorUser = (overrides: Parameters<typeof createMockUser>[0] = {}) =>
      createMockUser({ twoFactorEnabled: true, twoFactorSecret: "encrypted_secret", ...overrides });

    // What login-view sends after the provider redirect: no password, just the code and the signed token
    const submitCode = (totpToken?: string) =>
      authorizeCredentials({
        email: "test@example.com",
        totpCode: "123456",
        ...(totpToken && { totpToken }),
      } as Credentials);

    it("signs in a Google user with no password when the token and the code are valid", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(
        createTwoFactorUser({ password: null, identityProvider: IdentityProvider.GOOGLE })
      );

      const result = await submitCode("signed-token");

      expect(mockVerifyJwt).toHaveBeenCalledWith("signed-token");
      expect(result?.email).toBe("test@example.com");
    });

    it("signs in a user who has a password without asking for it again", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      const result = await submitCode("signed-token");

      expect(verifyPassword).not.toHaveBeenCalled();
      expect(result?.email).toBe("test@example.com");
    });

    it("rejects a wrong code even with a valid token", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(false);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(
        createTwoFactorUser({ password: null, identityProvider: IdentityProvider.GOOGLE })
      );

      await expect(submitCode("signed-token")).rejects.toThrow(ErrorCode.IncorrectTwoFactorCode);
    });

    it("rejects a valid token with no code", async () => {
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      await expect(
        authorizeCredentials({ email: "test@example.com", totpToken: "signed-token" } as Credentials)
      ).rejects.toThrow(ErrorCode.SecondFactorRequired);
    });

    it("rejects an email and a valid code without a token for a user with a password", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      vi.mocked(verifyPassword).mockResolvedValue(false);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      await expect(submitCode()).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("rejects a token that was signed for another email", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      mockVerifyJwt.mockResolvedValue({ payload: { email: "attacker@example.com" } });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      await expect(submitCode("signed-token")).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("rejects a token that fails verification (forged, tampered or expired)", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      mockVerifyJwt.mockRejectedValue(new Error("JWTExpired"));
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      await expect(submitCode("signed-token")).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("rejects a valid token for a user without 2FA, so the token alone never signs anyone in", async () => {
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createMockUser({ password: null }));

      await expect(submitCode("signed-token")).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
    });

    it("still checks the password for a password login with 2FA", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      vi.mocked(verifyPassword).mockResolvedValue(false);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      await expect(
        authorizeCredentials({
          email: "test@example.com",
          password: "wrong",
          totpCode: "123456",
          backupCode: "",
        })
      ).rejects.toThrow(ErrorCode.IncorrectEmailPassword);
      expect(mockVerifyJwt).not.toHaveBeenCalled();
    });

    it("signs in a password login with 2FA when the password and the code are valid", async () => {
      const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
      vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);
      vi.mocked(verifyPassword).mockResolvedValue(true);
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(createTwoFactorUser());

      const result = await authorizeCredentials({
        email: "test@example.com",
        password: "password123",
        totpCode: "123456",
        backupCode: "",
      });

      expect(verifyPassword).toHaveBeenCalledWith("password123", "$2a$10$hashedpassword");
      expect(result?.email).toBe("test@example.com");
    });
  });

  describe("Inactive admin reason", () => {
    it("sets reason to 'both' when password is invalid and 2FA is disabled", async () => {
      const { isPasswordValid } = await import("@calcom/lib/auth/isPasswordValid");
      vi.mocked(isPasswordValid).mockReturnValue(false);
      vi.mocked(verifyPassword).mockResolvedValue(true);

      const mockUser = createMockUser({
        role: UserPermissionRole.ADMIN,
        identityProvider: IdentityProvider.CAL,
        twoFactorEnabled: false,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      const result = await authorizeCredentials({
        email: mockUser.email,
        password: "password123",
        totpCode: "",
        backupCode: "",
      });

      expect(result?.role).toBe("INACTIVE_ADMIN");
      expect(result?.inactiveAdminReason).toBe("both");
    });

    it("sets reason to '2fa' when password is valid and 2FA is disabled", async () => {
      const { isPasswordValid } = await import("@calcom/lib/auth/isPasswordValid");
      vi.mocked(isPasswordValid).mockReturnValue(true);
      vi.mocked(verifyPassword).mockResolvedValue(true);

      const mockUser = createMockUser({
        role: UserPermissionRole.ADMIN,
        identityProvider: IdentityProvider.CAL,
        twoFactorEnabled: false,
      });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      const result = await authorizeCredentials({
        email: mockUser.email,
        password: "password123",
        totpCode: "",
        backupCode: "",
      });

      expect(result?.role).toBe("INACTIVE_ADMIN");
      expect(result?.inactiveAdminReason).toBe("2fa");
    });

    it("sets reason to 'password' when password is invalid and 2FA is enabled", async () => {
      const originalKey = process.env.CALENDSO_ENCRYPTION_KEY;
      process.env.CALENDSO_ENCRYPTION_KEY = "test";

      try {
        const { isPasswordValid } = await import("@calcom/lib/auth/isPasswordValid");
        vi.mocked(isPasswordValid).mockReturnValue(false);
        vi.mocked(verifyPassword).mockResolvedValue(true);

        const { symmetricDecrypt } = await import("@calcom/lib/crypto");
        vi.mocked(symmetricDecrypt).mockReturnValue("a".repeat(32));

        const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
        vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);

        const mockUser = createMockUser({
          role: UserPermissionRole.ADMIN,
          identityProvider: IdentityProvider.CAL,
          twoFactorEnabled: true,
          twoFactorSecret: "encrypted_secret",
        });
        mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

        const result = await authorizeCredentials({
          email: mockUser.email,
          password: "password123",
          totpCode: "123456",
          backupCode: "",
        });

        expect(result?.role).toBe("INACTIVE_ADMIN");
        expect(result?.inactiveAdminReason).toBe("password");
      } finally {
        process.env.CALENDSO_ENCRYPTION_KEY = originalKey;
      }
    });

    it("does not set inactiveAdminReason when admin requirements are met", async () => {
      const originalKey = process.env.CALENDSO_ENCRYPTION_KEY;
      process.env.CALENDSO_ENCRYPTION_KEY = "test";

      try {
        const { isPasswordValid } = await import("@calcom/lib/auth/isPasswordValid");
        vi.mocked(isPasswordValid).mockReturnValue(true);
        vi.mocked(verifyPassword).mockResolvedValue(true);

        const { symmetricDecrypt } = await import("@calcom/lib/crypto");
        vi.mocked(symmetricDecrypt).mockReturnValue("a".repeat(32));

        const { totpAuthenticatorCheck } = await import("@calcom/lib/totp");
        vi.mocked(totpAuthenticatorCheck).mockReturnValue(true);

        const mockUser = createMockUser({
          role: UserPermissionRole.ADMIN,
          identityProvider: IdentityProvider.CAL,
          twoFactorEnabled: true,
          twoFactorSecret: "encrypted_secret",
        });
        mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

        const result = await authorizeCredentials({
          email: mockUser.email,
          password: "password123",
          totpCode: "123456",
          backupCode: "",
        });

        expect(result?.role).toBe(UserPermissionRole.ADMIN);
        expect(result?.inactiveAdminReason).toBeUndefined();
      } finally {
        process.env.CALENDSO_ENCRYPTION_KEY = originalKey;
      }
    });
  });

  describe("Two-factor setup requirement", () => {
    const signIn = (email: string) =>
      authorizeCredentials({ email, password: "password123", totpCode: "", backupCode: "" });

    beforeEach(async () => {
      const { isPasswordValid } = await import("@calcom/lib/auth/isPasswordValid");
      vi.mocked(isPasswordValid).mockReturnValue(true);
      vi.mocked(verifyPassword).mockResolvedValue(true);
    });

    it("asks the rule about the logged-in user and returns its answer", async () => {
      mockRequiresTwoFactorSetup.mockResolvedValueOnce(true);
      const mockUser = createMockUser();
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      const result = await signIn(mockUser.email);

      expect(mockRequiresTwoFactorSetup).toHaveBeenCalledWith(
        expect.objectContaining({ identityProvider: IdentityProvider.CAL, twoFactorEnabled: false })
      );
      expect(result?.requiresTwoFactorSetup).toBe(true);
    });

    it("is false when the rule does not apply", async () => {
      mockRequiresTwoFactorSetup.mockResolvedValueOnce(false);
      const mockUser = createMockUser();
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      const result = await signIn(mockUser.email);

      expect(result?.requiresTwoFactorSetup).toBe(false);
    });

    it("is kept alongside the inactive admin reason", async () => {
      mockRequiresTwoFactorSetup.mockResolvedValueOnce(true);
      const mockUser = createMockUser({ role: UserPermissionRole.ADMIN });
      mockFindByEmailAndIncludeProfilesAndPassword.mockResolvedValue(mockUser);

      const result = await signIn(mockUser.email);

      expect(result?.inactiveAdminReason).toBe("2fa");
      expect(result?.requiresTwoFactorSetup).toBe(true);
    });
  });
});

describe("Azure AD signIn callback", () => {
  let getOptions: typeof import("./next-auth-options").getOptions;
  let signInCallback: NonNullable<ReturnType<typeof getOptions>["callbacks"]>["signIn"];

  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetIdentityProvider.mockImplementation((provider: string) => {
      const map: Record<string, string> = {
        "azure-ad": "AZUREAD",
        google: "GOOGLE",
        saml: "SAML",
        "saml-idp": "SAML",
        cal: "CAL",
      };
      return map[provider] ?? null;
    });

    // Mock prisma methods used in signIn callback
    const prismaModule = await import("@calcom/prisma");
    const prismaDefault = (prismaModule as any).default;
    prismaDefault.user = {
      ...prismaDefault.user,
      findFirst: mockPrismaUserFindFirst,
      create: mockPrismaUserCreate,
      update: mockPrismaUserUpdate,
    };
    prismaDefault.team = {
      findFirst: mockPrismaTeamFindFirst,
    };
    prismaDefault.selectedCalendar = {
      create: mockPrismaSelectedCalendarCreate,
    };

    mockPrismaUserFindFirst.mockResolvedValue(null);
    mockPrismaUserCreate.mockResolvedValue({ id: 100, email: "new@example.com", twoFactorEnabled: false });
    mockPrismaUserUpdate.mockResolvedValue({});
    mockPrismaTeamFindFirst.mockResolvedValue(null);
    mockUpdateProfilePhotoMicrosoft.mockResolvedValue(undefined);

    // Setup mock adapter
    const adapterModule = await import("./next-auth-custom-adapter");
    (adapterModule.default as any).mockReturnValue({ linkAccount: mockLinkAccount });
    mockLinkAccount.mockResolvedValue(undefined);

    mockWaitUntil.mockImplementation((p: Promise<any>) => p.catch(() => {}));

    const authModule = await import("./next-auth-options");
    getOptions = authModule.getOptions;
    const options = getOptions({ getDubId: () => undefined, getTrackingData: () => ({}) as any });
    signInCallback = options.callbacks!.signIn! as any;
  });

  describe("Azure AD email verification (xms_edov)", () => {
    const baseParams = {
      user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
      account: {
        provider: "azure-ad",
        providerAccountId: "azure-123",
        type: "oauth" as const,
      },
      credentials: undefined,
      email: undefined,
    };

    it("allows login when xms_edov is true (boolean)", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        accounts: [{ provider: "azure-ad" }],
        twoFactorEnabled: false,
        identityProvider: "AZUREAD",
      });

      const result = await signInCallback({
        ...baseParams,
        profile: { email_verified: false, xms_edov: true } as any,
      } as any);

      expect(result).toBe(true);
    });

    it("allows login when xms_edov is string 'true'", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        accounts: [{ provider: "azure-ad" }],
        twoFactorEnabled: false,
        identityProvider: "AZUREAD",
      });

      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: "true" } as any,
      } as any);

      expect(result).toBe(true);
    });

    it("allows login when xms_edov is string '1'", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        accounts: [{ provider: "azure-ad" }],
        twoFactorEnabled: false,
        identityProvider: "AZUREAD",
      });

      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: "1" } as any,
      } as any);

      expect(result).toBe(true);
    });

    it("allows login when xms_edov is number 1", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        accounts: [{ provider: "azure-ad" }],
        twoFactorEnabled: false,
        identityProvider: "AZUREAD",
      });

      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: 1 } as any,
      } as any);

      expect(result).toBe(true);
    });

    it("rejects login when xms_edov is false", async () => {
      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: false } as any,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });

    it("rejects login when xms_edov is undefined", async () => {
      const result = await signInCallback({
        ...baseParams,
        profile: {} as any,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });

    it("rejects login when xms_edov is 0", async () => {
      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: 0 } as any,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });

    it("rejects login when xms_edov is string '0'", async () => {
      const result = await signInCallback({
        ...baseParams,
        profile: { xms_edov: "0" } as any,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });

    it("allows non-AZUREAD with email_verified=true", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        accounts: [{ provider: "google" }],
        twoFactorEnabled: false,
        identityProvider: "GOOGLE",
      });

      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "google", providerAccountId: "google-123", type: "oauth" as const },
        profile: { email_verified: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(result).toBe(true);
    });

    it("rejects non-AZUREAD with email_verified=false", async () => {
      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "google", providerAccountId: "google-123", type: "oauth" as const },
        profile: { email_verified: false } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });
  });

  describe("Azure AD profile photo on new user (signIn callback)", () => {
    const baseUser = { id: "1", email: "newuser@example.com", name: "New User", emailVerified: null };

    it("calls updateProfilePhotoMicrosoft for new Azure AD user with access_token", async () => {
      // No existing user
      mockPrismaUserFindFirst.mockResolvedValue(null);
      mockPrismaUserCreate.mockResolvedValue({
        id: 100,
        email: "newuser@example.com",
        twoFactorEnabled: false,
      });

      await signInCallback({
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-new-123",
          type: "oauth" as const,
          access_token: "new-user-token",
        },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(mockUpdateProfilePhotoMicrosoft).toHaveBeenCalledWith("new-user-token", 100);
    });

    it("skips updateProfilePhotoMicrosoft for new Azure AD user without access_token", async () => {
      mockPrismaUserFindFirst.mockResolvedValue(null);
      mockPrismaUserCreate.mockResolvedValue({
        id: 101,
        email: "newuser@example.com",
        twoFactorEnabled: false,
      });

      await signInCallback({
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-new-456",
          type: "oauth" as const,
        },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(mockUpdateProfilePhotoMicrosoft).not.toHaveBeenCalled();
    });

    it("skips updateProfilePhotoMicrosoft for new Google user", async () => {
      mockPrismaUserFindFirst.mockResolvedValue(null);
      mockPrismaUserCreate.mockResolvedValue({
        id: 102,
        email: "newuser@example.com",
        twoFactorEnabled: false,
      });

      await signInCallback({
        user: baseUser,
        account: {
          provider: "google",
          providerAccountId: "google-new-789",
          type: "oauth" as const,
          access_token: "google-token",
        },
        profile: { email_verified: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(mockUpdateProfilePhotoMicrosoft).not.toHaveBeenCalled();
    });

    it("photo update failure does not crash signup", async () => {
      mockPrismaUserFindFirst.mockResolvedValue(null);
      mockPrismaUserCreate.mockResolvedValue({
        id: 103,
        email: "newuser@example.com",
        twoFactorEnabled: false,
      });
      mockUpdateProfilePhotoMicrosoft.mockRejectedValue(new Error("Photo update failed"));

      const result = await signInCallback({
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-fail-123",
          type: "oauth" as const,
          access_token: "fail-token",
        },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      // Should still return something (true or error redirect), not throw
      expect(result).toBeDefined();
    });
  });

  describe("Azure AD identity provider conversion (signIn callback)", () => {
    it("CAL user with verified email converts to AZUREAD on Azure AD login", async () => {
      // No existing user with AZUREAD identity
      mockPrismaUserFindFirst
        .mockResolvedValueOnce(null) // First call: lookup by identityProvider + providerAccountId
        .mockResolvedValueOnce(null) // Legacy lookup
        .mockResolvedValueOnce({
          // Lookup by email
          id: 50,
          email: "user@example.com",
          emailVerified: new Date(),
          identityProvider: "CAL",
          password: { hash: "hashed" },
          twoFactorEnabled: false,
        });

      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "azure-ad", providerAccountId: "azure-conv-1", type: "oauth" as const },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(mockPrismaUserUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            identityProvider: "AZUREAD",
            identityProviderId: "azure-conv-1",
          }),
        })
      );
      expect(result).toBe(true);
    });

    it("GOOGLE user auto-merges on Azure AD login when email is verified", async () => {
      mockPrismaUserFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 51,
        email: "user@example.com",
        emailVerified: new Date(),
        identityProvider: "GOOGLE",
        password: null,
        twoFactorEnabled: false,
      });

      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "azure-ad", providerAccountId: "azure-conv-2", type: "oauth" as const },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      // With isVerified=true and non-CAL provider, auto-merge path is taken (returns true directly)
      expect(result).toBe(true);
    });

    it("AZUREAD user auto-merges on Google login when email is verified", async () => {
      mockPrismaUserFindFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 52,
        email: "user@example.com",
        emailVerified: new Date(),
        identityProvider: "AZUREAD",
        password: null,
        twoFactorEnabled: false,
      });

      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "google", providerAccountId: "google-conv-1", type: "oauth" as const },
        profile: { email_verified: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      // With isVerified=true and non-CAL provider, auto-merge path is taken (returns true directly)
      expect(result).toBe(true);
    });

    it("unverified CAL account blocks Azure AD linking (anti-hijack)", async () => {
      mockPrismaUserFindFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 53,
          email: "user@example.com",
          emailVerified: null,
          identityProvider: "CAL",
          password: { hash: "hashed" },
          twoFactorEnabled: false,
        });

      const result = await signInCallback({
        user: { id: "1", email: "user@example.com", name: "User", emailVerified: null },
        account: { provider: "azure-ad", providerAccountId: "azure-hijack-1", type: "oauth" as const },
        profile: { xms_edov: true } as any,
        credentials: undefined,
        email: undefined,
      } as any);

      expect(result).toBe("/auth/error?error=unverified-email");
    });
  });
});

describe("Azure AD JWT callback", () => {
  let getOptions: typeof import("./next-auth-options").getOptions;
  let jwtCallback: NonNullable<ReturnType<typeof getOptions>["callbacks"]>["jwt"];
  let originalFetch: typeof globalThis.fetch;

  beforeEach(async () => {
    vi.clearAllMocks();
    originalFetch = globalThis.fetch;
    mockGetIdentityProvider.mockImplementation((provider: string) => {
      const map: Record<string, string> = {
        "azure-ad": "AZUREAD",
        google: "GOOGLE",
        saml: "SAML",
        "saml-idp": "SAML",
        cal: "CAL",
      };
      return map[provider] ?? null;
    });
    mockCredentialRepoCreate.mockResolvedValue({ id: 1 });
    mockBuildCredentialCreateData.mockImplementation((data: any) => data);
    mockUpdateProfilePhotoMicrosoft.mockResolvedValue(undefined);

    // Setup prisma mocks
    const prismaModule = await import("@calcom/prisma");
    const prismaDefault = (prismaModule as any).default;
    prismaDefault.user = {
      ...prismaDefault.user,
      findFirst: mockPrismaUserFindFirst,
    };
    prismaDefault.selectedCalendar = {
      create: mockPrismaSelectedCalendarCreate,
    };
    prismaDefault.membership = {
      findUnique: vi.fn().mockResolvedValue(null),
    };

    mockPrismaSelectedCalendarCreate.mockResolvedValue({});

    const { ProfileRepository } = await import("@calcom/features/profile/repositories/ProfileRepository");
    (ProfileRepository.findAllProfilesForUserIncludingMovedUser as any).mockResolvedValue([
      { id: 1, upId: "usr_1" },
    ]);
    (ProfileRepository.findByUpIdWithAuth as any).mockResolvedValue({
      id: 1,
      username: "testuser",
      organization: null,
    });

    const authModule = await import("./next-auth-options");
    getOptions = authModule.getOptions;
    const options = getOptions({ getDubId: () => undefined, getTrackingData: () => ({}) as any });
    jwtCallback = options.callbacks!.jwt! as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("Azure AD calendar auto-install", () => {
    const baseToken = { sub: "1", email: "user@example.com", upId: "usr_1" } as any;
    const baseUser = {
      id: "1",
      email: "user@example.com",
      name: "Test",
      username: "test",
      role: "USER",
      locale: "en",
    } as any;

    it("creates office365-calendar credential on first login with all scopes", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ value: [{ id: "cal-id-1", isDefaultCalendar: true }] }),
      }) as unknown as typeof fetch;

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          refresh_token: "rt-123",
          expires_at: 1700000000,
          scope: "User.Read Calendars.Read Calendars.ReadWrite offline_access",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockBuildCredentialCreateData).toHaveBeenCalledWith(
        expect.objectContaining({
          appId: "office365-calendar",
          type: "office365_calendar",
        })
      );
      expect(mockCredentialRepoCreate).toHaveBeenCalled();
    });

    it("skips creation when office365-calendar credential already exists", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue({ id: 99 });

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockBuildCredentialCreateData).not.toHaveBeenCalledWith(
        expect.objectContaining({ appId: "office365-calendar" })
      );
    });

    it("skips creation when calendar scopes are missing", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          scope: "User.Read",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockCredentialRepoCreate).not.toHaveBeenCalled();
    });

    it("offline_access is excluded from scope check", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      }) as unknown as typeof fetch;

      // Scope without offline_access — should still pass scope check
      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockCredentialRepoCreate).toHaveBeenCalled();
    });

    it("fetches default calendar and creates selectedCalendar", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      mockCredentialRepoCreate.mockResolvedValue({ id: 77 });
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            value: [
              { id: "non-default-cal", isDefaultCalendar: false },
              { id: "default-cal-id", isDefaultCalendar: true },
            ],
          }),
      }) as unknown as typeof fetch;

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockPrismaSelectedCalendarCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          integration: "office365_calendar",
          externalId: "default-cal-id",
          credentialId: 77,
        }),
      });
    });

    it("Graph API fetch failure logs error but does not crash", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("Network error")) as unknown as typeof fetch;

      // Should not throw
      const result = await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(result).toBeDefined();
    });

    it("calls updateProfilePhotoMicrosoft after calendar install", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      }) as unknown as typeof fetch;

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "photo-token",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockUpdateProfilePhotoMicrosoft).toHaveBeenCalledWith("photo-token", 1);
    });

    it("calls updateProfilePhotoMicrosoft even when calendar already installed (else-if branch)", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      // Calendar credential already exists
      mockCredentialRepoFindFirst.mockResolvedValue({ id: 99 });

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "photo-token-2",
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockUpdateProfilePhotoMicrosoft).toHaveBeenCalledWith("photo-token-2", 1);
    });

    it("converts expires_at from seconds to milliseconds in credential key", async () => {
      mockPrismaUserFindFirst.mockResolvedValue({
        id: 1,
        email: "user@example.com",
        name: "Test",
        username: "test",
        role: "USER",
        locale: "en",
        avatarUrl: null,
        identityProvider: "AZUREAD",
        identityProviderId: "azure-123",
        teams: [],
        movedToProfileId: null,
      });
      mockCredentialRepoFindFirst.mockResolvedValue(null);
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      }) as unknown as typeof fetch;

      const expiresAtSeconds = 1700000000;

      await jwtCallback({
        token: baseToken,
        user: baseUser,
        account: {
          provider: "azure-ad",
          providerAccountId: "azure-123",
          type: "oauth",
          access_token: "at-123",
          refresh_token: "rt-123",
          expires_at: expiresAtSeconds,
          scope: "User.Read Calendars.Read Calendars.ReadWrite",
        },
        trigger: undefined,
        session: undefined,
      } as any);

      expect(mockBuildCredentialCreateData).toHaveBeenCalledWith(
        expect.objectContaining({
          key: expect.objectContaining({
            expiry_date: expiresAtSeconds * 1000,
          }),
        })
      );
    });
  });
});

describe("requiresTwoFactorSetup in the token and session callbacks", () => {
  type Callbacks = NonNullable<ReturnType<typeof import("./next-auth-options").getOptions>["callbacks"]>;
  type JwtParams = Parameters<NonNullable<Callbacks["jwt"]>>[0];
  type SessionParams = Parameters<NonNullable<Callbacks["session"]>>[0];
  let callbacks: Callbacks;

  beforeEach(async () => {
    vi.clearAllMocks();

    const prismaModule = await import("@calcom/prisma");
    Object.assign(prismaModule.default.user, { findFirst: mockPrismaUserFindFirst });
    Object.assign(prismaModule.default, { membership: { findUnique: vi.fn().mockResolvedValue(null) } });

    const { ProfileRepository } = await import("@calcom/features/profile/repositories/ProfileRepository");
    vi.mocked(ProfileRepository.findAllProfilesForUserIncludingMovedUser).mockResolvedValue([
      { id: 1, upId: "usr_1" },
    ] as Awaited<ReturnType<typeof ProfileRepository.findAllProfilesForUserIncludingMovedUser>>);
    vi.mocked(ProfileRepository.findByUpIdWithAuth).mockResolvedValue({
      id: 1,
      username: "testuser",
      organization: null,
    } as Awaited<ReturnType<typeof ProfileRepository.findByUpIdWithAuth>>);

    const { getOptions } = await import("./next-auth-options");
    callbacks = getOptions({ getDubId: () => undefined, getTrackingData: () => ({}) }).callbacks as Callbacks;
  });

  const runJwt = (params: Partial<JwtParams>) => callbacks.jwt!(params as JwtParams);

  it("copies the login decision onto the token at credentials sign-in", async () => {
    const result = await runJwt({
      token: { sub: "1", email: "user@example.com" },
      user: { id: 1, email: "user@example.com", requiresTwoFactorSetup: true },
      account: { type: "credentials", provider: "credentials", providerAccountId: "1" },
    });

    expect(result.requiresTwoFactorSetup).toBe(true);
  });

  it("recomputes on refresh and overrides a stale value saved in the token", async () => {
    mockPrismaUserFindFirst.mockResolvedValue({
      id: 1,
      email: "user@example.com",
      username: "testuser",
      name: "Test",
      role: "USER",
      locale: "en",
      avatarUrl: null,
      movedToProfileId: null,
      twoFactorEnabled: true,
      identityProvider: IdentityProvider.CAL,
      teams: [],
    });
    mockRequiresTwoFactorSetup.mockResolvedValueOnce(false);

    const result = await runJwt({
      token: { sub: "1", email: "user@example.com", upId: "usr_1", requiresTwoFactorSetup: true },
    });

    expect(mockRequiresTwoFactorSetup).toHaveBeenCalledWith({
      twoFactorEnabled: true,
      identityProvider: IdentityProvider.CAL,
    });
    expect(result.requiresTwoFactorSetup).toBe(false);
    expect(result).not.toHaveProperty("twoFactorEnabled");
    expect(result).not.toHaveProperty("identityProvider");
  });

  it("ignores the flag in the client-supplied update payload", async () => {
    mockUserRepoFindById.mockResolvedValue({
      id: 1,
      twoFactorEnabled: false,
      identityProvider: IdentityProvider.CAL,
    });
    mockRequiresTwoFactorSetup.mockResolvedValueOnce(true);

    const result = await runJwt({
      token: { id: 1, sub: "1", email: "user@example.com", requiresTwoFactorSetup: true },
      trigger: "update",
      session: { requiresTwoFactorSetup: false },
    });

    expect(mockUserRepoFindById).toHaveBeenCalledWith({ id: 1 });
    expect(result.requiresTwoFactorSetup).toBe(true);
  });

  it("exposes the flag on session.user", async () => {
    const session = await callbacks.session!({
      session: { user: {} },
      token: { id: 1, requiresTwoFactorSetup: true },
    } as SessionParams);

    expect(session.user.requiresTwoFactorSetup).toBe(true);
  });
});

describe("token refresh and session update pick the user by id (#184)", () => {
  type Callbacks = NonNullable<ReturnType<typeof import("./next-auth-options").getOptions>["callbacks"]>;
  type JwtParams = Parameters<NonNullable<Callbacks["jwt"]>>[0];
  let callbacks: Callbacks;

  const dbUser = {
    id: 1,
    email: "user@example.com",
    username: "testuser",
    name: "Test",
    role: "USER",
    locale: "en",
    avatarUrl: null,
    movedToProfileId: null,
    twoFactorEnabled: false,
    identityProvider: IdentityProvider.CAL,
    teams: [],
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const prismaModule = await import("@calcom/prisma");
    Object.assign(prismaModule.default.user, { findFirst: mockPrismaUserFindFirst });
    Object.assign(prismaModule.default, { membership: { findUnique: vi.fn().mockResolvedValue(null) } });
    mockPrismaUserFindFirst.mockResolvedValue(dbUser);

    const { ProfileRepository } = await import("@calcom/features/profile/repositories/ProfileRepository");
    vi.mocked(ProfileRepository.findAllProfilesForUserIncludingMovedUser).mockResolvedValue([
      { id: 1, upId: "usr_1" },
    ] as Awaited<ReturnType<typeof ProfileRepository.findAllProfilesForUserIncludingMovedUser>>);
    vi.mocked(ProfileRepository.findByUpIdWithAuth).mockResolvedValue({
      id: 1,
      username: "testuser",
      organization: null,
    } as Awaited<ReturnType<typeof ProfileRepository.findByUpIdWithAuth>>);

    const { getOptions } = await import("./next-auth-options");
    callbacks = getOptions({ getDubId: () => undefined, getTrackingData: () => ({}) }).callbacks as Callbacks;
  });

  const runJwt = (params: Partial<JwtParams>) => callbacks.jwt!(params as JwtParams);

  it("reads the user on refresh by token.sub and replaces an email the client set", async () => {
    const result = await runJwt({
      token: { sub: "1", id: 1, email: "victim@example.com", upId: "usr_1" },
    });

    expect(mockPrismaUserFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1 } }));
    expect(result.email).toBe("user@example.com");
    expect(result.sub).toBe("1");
  });

  it("returns the token unchanged on refresh when it has no user id", async () => {
    const token = { email: "user@example.com" };

    const result = await runJwt({ token });

    expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    expect(result).toBe(token);
  });

  it("takes the email from the database on update, not from the client payload", async () => {
    mockUserRepoFindById.mockResolvedValue(dbUser);

    const result = await runJwt({
      token: { sub: "1", id: 1, email: "user@example.com" },
      trigger: "update",
      session: { email: "victim@example.com" },
    });

    expect(mockUserRepoFindById).toHaveBeenCalledWith({ id: 1 });
    expect(result.email).toBe("user@example.com");
  });

  it("keeps the token's email on update when the user row is not found", async () => {
    mockUserRepoFindById.mockResolvedValue(null);

    const result = await runJwt({
      token: { sub: "1", id: 1, email: "user@example.com" },
      trigger: "update",
      session: { email: "victim@example.com" },
    });

    expect(result.email).toBe("user@example.com");
  });

  it("still looks up by email for an email-link sign-in", async () => {
    await runJwt({
      token: { sub: "1", email: "user@example.com" },
      user: { id: 1, email: "user@example.com" },
      account: { type: "email", provider: "email", providerAccountId: "user@example.com" },
    });

    expect(mockPrismaUserFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "user@example.com" } })
    );
  });
});

describe("OIDC providers (#164, #175)", () => {
  type Options = ReturnType<typeof import("./next-auth-options").getOptions>;
  type OptionCallbacks = NonNullable<Options["callbacks"]>;
  type SignInParams = Parameters<NonNullable<OptionCallbacks["signIn"]>>[0];
  type JwtParams = Parameters<NonNullable<OptionCallbacks["jwt"]>>[0];
  let getOptions: typeof import("./next-auth-options").getOptions;

  const baseArgs = { getDubId: () => undefined, getTrackingData: () => ({}) };
  const oidcProvider = {
    id: "oidc-clx123abc",
    name: "Acme SSO",
    type: "oauth" as const,
    profile: () => ({ id: "kc-user-1" }),
  };
  const linkedUser = { id: 42, email: "stored@example.com", twoFactorEnabled: false, locked: false };
  const storedUser = {
    id: 42,
    name: "Stored Name",
    username: "stored-user",
    email: "stored@example.com",
    avatarUrl: null,
    role: UserPermissionRole.USER,
    locale: "en",
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetIdentityProvider.mockImplementation((provider: string) =>
      provider === "google" ? "GOOGLE" : null
    );
    mockOidcSignIn.mockResolvedValue({ allowed: true, user: linkedUser, isNewUser: false });

    const prismaModule = await import("@calcom/prisma");
    Object.assign(prismaModule.default.user, {
      findFirst: mockPrismaUserFindFirst,
      create: mockPrismaUserCreate,
      update: mockPrismaUserUpdate,
    });
    Object.assign(prismaModule.default, { account: { findUnique: mockPrismaAccountFindUnique } });
    // An account with the same email as the login: every lookup by email would find it.
    mockPrismaUserFindFirst.mockResolvedValue({
      id: 1,
      email: "admin@example.com",
      role: UserPermissionRole.ADMIN,
      identityProvider: IdentityProvider.CAL,
    });
    mockPrismaAccountFindUnique.mockResolvedValue({ user: storedUser });

    const { ProfileRepository } = await import("@calcom/features/profile/repositories/ProfileRepository");
    vi.mocked(ProfileRepository.findAllProfilesForUserIncludingMovedUser).mockResolvedValue([
      { id: 1, upId: "usr-42" },
    ] as Awaited<ReturnType<typeof ProfileRepository.findAllProfilesForUserIncludingMovedUser>>);

    getOptions = (await import("./next-auth-options")).getOptions;
  });

  const runSignIn = (provider: string, type = "oauth") =>
    getOptions(baseArgs).callbacks!.signIn!({
      user: { id: "kc-user-1", name: "Alex Doe", email: "admin@example.com", emailVerified: new Date() },
      account: { provider, type, providerAccountId: "kc-user-1" },
      profile: { sub: "kc-user-1", email: "admin@example.com", email_verified: true },
    } as SignInParams);

  const runJwt = (userId: unknown, provider = "oidc-clx123abc") =>
    getOptions(baseArgs).callbacks!.jwt!({
      token: { sub: "42", email: "admin@example.com" },
      user: { id: userId, email: "admin@example.com", name: "Alex Doe" },
      account: { provider, type: "oauth", providerAccountId: "kc-user-1" },
    } as JwtParams);

  const expectNoSharedSignInPath = () => {
    expect(mockGetIdentityProvider).not.toHaveBeenCalled();
    expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    expect(mockPrismaUserCreate).not.toHaveBeenCalled();
    expect(mockPrismaUserUpdate).not.toHaveBeenCalled();
    expect(mockLinkAccount).not.toHaveBeenCalled();
  };

  describe("signIn", () => {
    it("gives the provider id, the subject and the claims to OidcSignInService", async () => {
      await runSignIn("oidc-clx123abc");

      expect(mockOidcSignIn).toHaveBeenCalledTimes(1);
      expect(mockOidcSignIn).toHaveBeenCalledWith({
        provider: "oidc-clx123abc",
        providerAccountId: "kc-user-1",
        claims: { sub: "kc-user-1", email: "admin@example.com", email_verified: true },
      });
    });

    it("allows the login and uses no shared lookup, write or link", async () => {
      expect(await runSignIn("oidc-clx123abc")).toBe(true);
      expectNoSharedSignInPath();
    });

    it.each([
      "unknown-provider",
      "missing-email",
      "unverified-email",
      "oidc-account-exists",
      "oidc-signup-not-allowed",
      "user-account-locked",
    ])("sends a rejected login to the error page with the code %s", async (error) => {
      mockOidcSignIn.mockResolvedValue({ allowed: false, error });

      expect(await runSignIn("oidc-clx123abc")).toBe(`/auth/error?error=${error}`);
      expectNoSharedSignInPath();
    });

    it("asks for the TOTP code with the stored email, not the email claim", async () => {
      mockOidcSignIn.mockResolvedValue({
        allowed: true,
        user: { ...linkedUser, twoFactorEnabled: true },
        isNewUser: false,
      });

      const result = await runSignIn("oidc-clx123abc");

      expect(result).toBe(`/auth/login?totp=mock-jwt`);
      const signJwt = (await import("./signJwt")).default;
      expect(signJwt).toHaveBeenCalledWith({ email: "stored@example.com" });
      expectNoSharedSignInPath();
    });

    it("hides the message of a service error and does not fall through", async () => {
      mockOidcSignIn.mockRejectedValue(new Error("Unique constraint failed: secret@example.com"));

      const result = await runSignIn("oidc-clx123abc");

      expect(result).toBe("/auth/error?error=oidc-sign-in-failed");
      expectNoSharedSignInPath();
    });

    it("rejects an oidc-* provider id that is not an OAuth account before the service", async () => {
      expect(await runSignIn("oidc-clx123abc", "credentials")).toBe("/auth/error?error=unknown-provider");
      expect(mockOidcSignIn).not.toHaveBeenCalled();
      expectNoSharedSignInPath();
    });

    it("does not call the service for other providers", async () => {
      await runSignIn("google");

      expect(mockOidcSignIn).not.toHaveBeenCalled();
    });
  });

  describe("jwt", () => {
    it("builds the token from the user of the Account row", async () => {
      const token = await runJwt("42");

      expect(mockPrismaAccountFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            provider_providerAccountId: { provider: "oidc-clx123abc", providerAccountId: "kc-user-1" },
          },
        })
      );
      expect(token).toMatchObject({
        id: 42,
        email: "stored@example.com",
        username: "stored-user",
        name: "Stored Name",
        role: UserPermissionRole.USER,
        upId: "usr-42",
      });
    });

    it("makes no lookup by identityProviderId or by email", async () => {
      await runJwt("42");

      expect(mockGetIdentityProvider).not.toHaveBeenCalled();
      expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    });

    it("throws when the Account row is missing and does not fall back to the email", async () => {
      mockPrismaAccountFindUnique.mockResolvedValue(null);

      await expect(runJwt("42")).rejects.toThrow("oidc-user-not-found");
      expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    });

    it("throws when the Account row has no user", async () => {
      mockPrismaAccountFindUnique.mockResolvedValue({ user: null });

      await expect(runJwt("42")).rejects.toThrow("oidc-user-not-found");
      expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    });

    it.each([
      "1",
      "0x2a",
      " 42 ",
      "kc-user-1",
    ])("throws when next-auth gives the user id %j and the Account row belongs to user 42", async (userId) => {
      await expect(runJwt(userId)).rejects.toThrow("oidc-user-not-found");
      expect(mockPrismaUserFindFirst).not.toHaveBeenCalled();
    });

    it("leaves other OAuth providers on the existing identity provider lookup", async () => {
      await runJwt("1", "google");

      expect(mockGetIdentityProvider).toHaveBeenCalledWith("google");
      expect(mockPrismaAccountFindUnique).not.toHaveBeenCalled();
    });
  });

  it("still sends other OAuth providers through the existing identity provider lookup", async () => {
    await runSignIn("google");

    expect(mockGetIdentityProvider).toHaveBeenCalledWith("google");
  });

  it("keeps the built-in providers unchanged when no dynamic providers are passed", () => {
    const withoutArg = getOptions(baseArgs).providers;
    const withEmpty = getOptions({ ...baseArgs, dynamicProviders: [] }).providers;

    expect(withEmpty).toEqual(withoutArg);
    expect(withoutArg.some((provider) => provider?.id?.startsWith("oidc-"))).toBe(false);
  });

  it("adds dynamic providers after the built-in ones", () => {
    const builtIn = getOptions(baseArgs).providers;
    const providers = getOptions({ ...baseArgs, dynamicProviders: [oidcProvider] }).providers;

    expect(providers).toHaveLength(builtIn.length + 1);
    expect(providers.slice(0, builtIn.length)).toEqual(builtIn);
    expect(providers[providers.length - 1]).toBe(oidcProvider);
  });

  it("does not keep dynamic providers between calls", () => {
    getOptions({ ...baseArgs, dynamicProviders: [oidcProvider] });

    expect(getOptions(baseArgs).providers).not.toContain(oidcProvider);
  });

  // The real service over in-memory repositories, so these tests cover the link step's own decisions
  // and not only that signIn calls it.
  describe("the link step for a signed-in user (#177 criteria 8–12)", () => {
    const SESSION_USER = { userId: 7, isImpersonated: false };
    const PROVIDER = "oidc-clx123abc";
    const links: { provider: string; providerAccountId: string }[] = [];
    const otherOwners = new Map<string, number>();
    let providers: { id: string; displayName: string; enabled: boolean; position: number }[];
    let mockEncode: ReturnType<typeof vi.fn>;

    const claimsWith = (overrides: Record<string, unknown> = {}) => ({
      sub: "kc-user-1",
      email: "Alex@Corp.Example",
      email_verified: true,
      ...overrides,
    });

    const runLinkStep = (
      getSessionUser: (() => Promise<typeof SESSION_USER | null>) | undefined,
      profile: Record<string, unknown> = claimsWith(),
      provider = PROVIDER
    ) =>
      getOptions({ ...baseArgs, getSessionUser }).callbacks!.signIn!({
        user: { id: "kc-user-1", name: "Alex Doe", email: "alex@corp.example", emailVerified: new Date() },
        account: { provider, type: "oauth", providerAccountId: "kc-user-1" },
        profile,
      } as SignInParams);
    const signedIn =
      (user = SESSION_USER) =>
      async () =>
        user;

    beforeEach(async () => {
      links.length = 0;
      otherOwners.clear();
      providers = [{ id: "clx123abc", displayName: "Acme SSO", enabled: true, position: 0 }];
      const jwt = await import("next-auth/jwt");
      mockEncode = vi.mocked(jwt.encode);
      mockEncode.mockResolvedValue("encrypted-link-token");

      const { OidcConnectedLoginService } = await import("../oidc/services/OidcConnectedLoginService");
      const connectedLoginRepository = {
        findLinksByUserId: vi.fn(async () =>
          links.map((row, index) => ({
            accountId: `acc_${index}`,
            ...row,
            providerEmail: "old@corp.example",
            createdAt: null,
          }))
        ),
        findLoginMethodsByUserId: vi.fn(async () => ({
          hasPassword: true,
          identityProvider: "CAL" as const,
        })),
        findOwnerUserId: vi.fn(
          async ({ provider, providerAccountId }: { provider: string; providerAccountId: string }) => {
            if (links.some((row) => row.provider === provider && row.providerAccountId === providerAccountId))
              return 7;
            return otherOwners.get(`${provider}|${providerAccountId}`) ?? null;
          }
        ),
        withUserLock: vi.fn(),
      };
      mockGetConnectedLoginService.mockReturnValue(
        new OidcConnectedLoginService(
          { connectedLoginRepository, providerRepository: { listSummaries: async () => providers } },
          { isGoogleLoginEnabled: false, isOutlookLoginEnabled: false, linkTokenSecret: "test-secret" }
        )
      );
    });

    const expectNothingWritten = () => {
      expect(mockOidcSignIn).not.toHaveBeenCalled();
      expectNoSharedSignInPath();
    };

    it("sends a link with a different email to the confirm page, with the email only in the encrypted token", async () => {
      const target = await runLinkStep(signedIn());

      expect(target).toBe("/settings/security/connected-logins/confirm?token=encrypted-link-token");
      expect(mockEncode).toHaveBeenCalledWith(
        expect.objectContaining({
          token: {
            linkUserId: 7,
            linkProvider: PROVIDER,
            linkProviderAccountId: "kc-user-1",
            linkProviderEmail: "alex@corp.example",
          },
          maxAge: 600,
        })
      );
      expectNothingWritten();
    });

    type LinkStepCase = {
      label: string;
      session?: Partial<typeof SESSION_USER>;
      claims?: Record<string, unknown>;
      arrange?: () => void;
      error: string;
    };
    const rejectedCases: LinkStepCase[] = [
      { label: "an impersonated session", session: { isImpersonated: true }, error: "oidc-link-not-allowed" },
      {
        label: "a disabled provider",
        arrange: () => {
          providers[0].enabled = false;
        },
        error: "unknown-provider",
      },
      {
        label: "a removed provider",
        arrange: () => {
          providers.splice(0, 1);
        },
        error: "unknown-provider",
      },
      { label: "a missing email claim", claims: { email: undefined }, error: "missing-email" },
      { label: "an unverified email", claims: { email_verified: false }, error: "unverified-email" },
      {
        label: 'email_verified "true" as a string',
        claims: { email_verified: "true" },
        error: "unverified-email",
      },
      { label: "two addresses", claims: { email: "a@b.com,c@d.com" }, error: "missing-email" },
      { label: "a display name", claims: { email: "Ada <ada@uni.edu>" }, error: "missing-email" },
      { label: "a domain with no dot", claims: { email: "ada@localhost" }, error: "missing-email" },
      { label: "a non-ASCII letter", claims: { email: "\u212Aada@uni.edu" }, error: "missing-email" },
      {
        label: "more than 254 characters",
        claims: { email: `${"a".repeat(64)}@${"b".repeat(186)}.com` },
        error: "missing-email",
      },
      {
        label: "an identity linked to another user",
        arrange: () => {
          otherOwners.set(`${PROVIDER}|kc-user-1`, 99);
        },
        error: "oidc-link-already-linked",
      },
      {
        label: "a second identity at a provider the user is linked to",
        arrange: () => {
          links.push({ provider: PROVIDER, providerAccountId: "kc-user-OLD" });
        },
        error: "oidc-link-provider-already-linked",
      },
    ];

    it.each(rejectedCases)("rejects $label and writes nothing", async ({
      session,
      claims,
      arrange,
      error,
    }) => {
      arrange?.();

      expect(await runLinkStep(signedIn({ ...SESSION_USER, ...session }), claimsWith(claims))).toBe(
        `/auth/error?error=${error}`
      );
      expect(mockEncode).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it("sends an identity already linked to the user back to the page with a notice", async () => {
      links.push({ provider: PROVIDER, providerAccountId: "kc-user-1" });

      expect(await runLinkStep(signedIn())).toBe("/settings/security/connected-logins?notice=already-linked");
      expectNothingWritten();
    });

    it("keeps a signed-out OIDC login on the login path", async () => {
      expect(await runLinkStep(async () => null)).toBe(true);

      expect(mockOidcSignIn).toHaveBeenCalledTimes(1);
      expect(mockGetConnectedLoginService).not.toHaveBeenCalled();
    });

    it("treats getOptions without the getter as signed out", async () => {
      expect(await runLinkStep(undefined)).toBe(true);

      expect(mockOidcSignIn).toHaveBeenCalledTimes(1);
      expect(mockGetConnectedLoginService).not.toHaveBeenCalled();
    });

    it("does not read the session for a sign-in that is not OIDC", async () => {
      const getSessionUser = vi.fn(signedIn());

      await runLinkStep(getSessionUser, claimsWith(), "google");

      expect(getSessionUser).not.toHaveBeenCalled();
      expect(mockGetConnectedLoginService).not.toHaveBeenCalled();
    });

    it("sends a failed link step to the error page without the error's message", async () => {
      mockEncode.mockRejectedValue(new Error("secret detail alex@corp.example"));

      const target = await runLinkStep(signedIn());

      expect(target).toBe("/auth/error?error=oidc-sign-in-failed");
      expectNothingWritten();
    });
  });
});
