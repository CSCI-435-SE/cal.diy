import { describe, expect, it } from "vitest";
import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "./oidcProviderErrorKeys";
import {
  OIDC_DEFAULT_SCOPES,
  oidcProviderCreateSchema,
  oidcProviderUpdateSchema,
} from "./oidcProviderSchemas";

const SECRET = "keycloak-client-secret-value";

const validCreateInput = {
  displayName: "University SSO",
  issuer: "https://idp.example.com/realms/cal",
  clientId: "cal-diy",
  clientSecret: SECRET,
};

function createErrors(overrides: Record<string, unknown>) {
  const result = oidcProviderCreateSchema.safeParse({ ...validCreateInput, ...overrides });
  if (result.success) throw new Error(`Expected invalid input: ${JSON.stringify(overrides)}`);
  return result.error.flatten().fieldErrors;
}

describe("oidcProviderCreateSchema", () => {
  it("applies the defaults and has no enabled field, so a new provider starts disabled", () => {
    const data = oidcProviderCreateSchema.parse(validCreateInput);

    expect(data).toEqual({
      ...validCreateInput,
      scopes: OIDC_DEFAULT_SCOPES,
      allowSignup: false,
      allowedDomains: [],
      position: 0,
    });
    expect(data).not.toHaveProperty("enabled");
  });

  describe("displayName", () => {
    it("trims the name", () => {
      expect(
        oidcProviderCreateSchema.parse({ ...validCreateInput, displayName: "  SSO  " }).displayName
      ).toBe("SSO");
    });

    it.each([
      ["one character", "A"],
      ["50 characters", "a".repeat(50)],
      ["50 characters after trimming", `  ${"a".repeat(50)}  `],
    ])("accepts %s", (_, displayName) => {
      expect(oidcProviderCreateSchema.safeParse({ ...validCreateInput, displayName }).success).toBe(true);
    });

    it.each([
      ["a missing name", undefined, KEYS.displayNameRequired],
      ["an empty name", "", KEYS.displayNameRequired],
      ["a name of only spaces", "   ", KEYS.displayNameRequired],
      ["51 characters", "a".repeat(51), KEYS.displayNameTooLong],
    ])("rejects %s", (_, displayName, key) => {
      expect(createErrors({ displayName }).displayName).toEqual([key]);
    });
  });

  describe("issuer", () => {
    it.each([
      "https://idp.example.com/realms/cal",
      "https://idp.example.com/",
      "http://localhost:8180/realms/cal-diy",
      "http://127.0.0.1:8180/realms/cal-diy",
      "http://keycloak.localhost/realms/cal-diy",
      "http://LOCALHOST:8180/realms/cal-diy",
    ])("accepts %s", (issuer) => {
      expect(oidcProviderCreateSchema.safeParse({ ...validCreateInput, issuer }).success).toBe(true);
    });

    it("keeps a trailing slash, because the discovery document must match the issuer exactly", () => {
      const issuer = "https://idp.example.com/";
      expect(oidcProviderCreateSchema.parse({ ...validCreateInput, issuer }).issuer).toBe(issuer);
    });

    it.each([
      ["http on a public host", "http://idp.example.com/realms/cal", KEYS.issuerMustUseHttps],
      [
        "http on a host that only starts with localhost",
        "http://localhost.example.com",
        KEYS.issuerMustUseHttps,
      ],
      [
        "http on a host that ends in localhost without a dot",
        "http://evillocalhost",
        KEYS.issuerMustUseHttps,
      ],
      [
        "http on IPv6 loopback, which the spec does not list",
        "http://[::1]:8180/realms/x",
        KEYS.issuerMustUseHttps,
      ],
      ["a non-http protocol", "ftp://localhost/realms/x", KEYS.issuerMustUseHttps],
      ["text that is not a URL", "idp.example.com", KEYS.issuerInvalidUrl],
      ["a missing issuer", undefined, KEYS.issuerRequired],
      ["an empty issuer", "", KEYS.issuerRequired],
      ["an issuer of only spaces", "   ", KEYS.issuerRequired],
      ["credentials in the URL", "https://admin:pw@idp.example.com", KEYS.issuerHasCredentials],
      ["a username without a password", "https://admin@idp.example.com", KEYS.issuerHasCredentials],
      ["a password without a username", "https://:pw@idp.example.com", KEYS.issuerHasCredentials],
      ["a query string", "https://idp.example.com/realms/cal?x=1", KEYS.issuerHasQueryOrFragment],
      ["a fragment", "https://idp.example.com/realms/cal#x", KEYS.issuerHasQueryOrFragment],
    ])("rejects %s", (_, issuer, key) => {
      expect(createErrors({ issuer }).issuer).toEqual([key]);
    });
  });

  it.each([undefined, "", "   "])("rejects the client ID %j", (clientId) => {
    expect(createErrors({ clientId }).clientId).toEqual([KEYS.clientIdRequired]);
  });

  describe("clientSecret", () => {
    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["only spaces", "   "],
    ])("rejects a secret that is %s", (_, clientSecret) => {
      expect(createErrors({ clientSecret }).clientSecret).toEqual([KEYS.clientSecretRequired]);
    });

    it("stores the secret exactly as entered", () => {
      const clientSecret = " secret with outer spaces ";
      expect(oidcProviderCreateSchema.parse({ ...validCreateInput, clientSecret }).clientSecret).toBe(
        clientSecret
      );
    });

    it("never includes the secret in validation errors", () => {
      const result = oidcProviderCreateSchema.safeParse({
        ...validCreateInput,
        issuer: "http://x.example.com",
      });

      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error)).not.toContain(SECRET);
    });
  });

  describe("scopes", () => {
    it("normalizes whitespace and removes repeated scopes", () => {
      expect(
        oidcProviderCreateSchema.parse({ ...validCreateInput, scopes: "  openid   email openid\tprofile " })
          .scopes
      ).toBe("openid email profile");
    });

    it.each([
      ["no openid scope", "email profile"],
      ["openid in the wrong case", "OPENID email"],
      ["openid only as part of another scope", "openid_extra email"],
      ["no scopes", "  "],
    ])("rejects %s", (_, scopes) => {
      expect(createErrors({ scopes }).scopes).toEqual([KEYS.scopesMissingOpenid]);
    });
  });

  describe("allowedDomains", () => {
    it("trims and lowercases each domain", () => {
      const data = oidcProviderCreateSchema.parse({
        ...validCreateInput,
        allowedDomains: ["  Example.COM ", "staff.example.org"],
      });
      expect(data.allowedDomains).toEqual(["example.com", "staff.example.org"]);
    });

    it.each([
      ["an email address", "user@example.com", KEYS.allowedDomainIsEmail],
      ["a URL scheme", "https://example.com", KEYS.allowedDomainHasScheme],
      ["a space inside the domain", "exa mple.com", KEYS.allowedDomainHasSpaces],
      ["an empty entry", "", KEYS.allowedDomainInvalid],
      ["a label that starts with a hyphen", "-bad.example.com", KEYS.allowedDomainInvalid],
      ["a wildcard", "*.example.com", KEYS.allowedDomainInvalid],
    ])("rejects %s", (_, domain, key) => {
      const result = oidcProviderCreateSchema.safeParse({ ...validCreateInput, allowedDomains: [domain] });

      expect(result.success).toBe(false);
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ["allowedDomains", 0], message: key }),
      ]);
    });

    it("rejects a domain listed twice, after lowercasing, at the second entry, without echoing the domain", () => {
      const result = oidcProviderCreateSchema.safeParse({
        ...validCreateInput,
        allowedDomains: ["example.com", "staff.example.org", "EXAMPLE.com"],
      });

      expect(result.error?.issues).toEqual([
        expect.objectContaining({
          path: ["allowedDomains", 2],
          message: KEYS.allowedDomainDuplicate,
        }),
      ]);
    });
  });

  it.each([
    ["a negative position", -1, KEYS.positionNegative],
    ["a fractional position", 1.5, KEYS.positionNotInteger],
  ])("rejects %s", (_, position, key) => {
    expect(createErrors({ position }).position).toEqual([key]);
  });

  it.each([
    ["enabled", true],
    ["trustUnverifiedEmail", true],
    ["groupRoleMapping", { admins: "ADMIN" }],
  ])("rejects the unknown setting %s instead of ignoring it", (key, value) => {
    const result = oidcProviderCreateSchema.safeParse({ ...validCreateInput, [key]: value });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ code: "unrecognized_keys", keys: [key] });
  });

  it("reports an error for each invalid field, keyed by field name", () => {
    const fieldErrors = createErrors({ displayName: "", issuer: "http://idp.example.com", scopes: "email" });

    expect(Object.keys(fieldErrors).sort()).toEqual(["displayName", "issuer", "scopes"]);
  });
});

describe("oidcProviderUpdateSchema", () => {
  it("accepts an empty update and applies no defaults, so fields left out are not reset", () => {
    expect(oidcProviderUpdateSchema.parse({})).toEqual({ clientSecret: undefined });
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["only spaces", "   "],
  ])("treats a %s secret as 'keep the stored secret'", (_, clientSecret) => {
    expect(oidcProviderUpdateSchema.parse({ clientSecret }).clientSecret).toBeUndefined();
  });

  it("passes a new secret through unchanged", () => {
    expect(oidcProviderUpdateSchema.parse({ clientSecret: "rotated-secret" }).clientSecret).toBe(
      "rotated-secret"
    );
  });

  it("validates the fields it is given with the same rules as create", () => {
    const result = oidcProviderUpdateSchema.safeParse({
      issuer: "http://idp.example.com",
      scopes: "email",
      allowedDomains: ["a@b.com"],
    });

    expect(Object.keys(result.error?.flatten().fieldErrors ?? {}).sort()).toEqual([
      "allowedDomains",
      "issuer",
      "scopes",
    ]);
  });

  it("rejects enabled, which only the enable procedure may change after a discovery check", () => {
    expect(oidcProviderUpdateSchema.safeParse({ enabled: true }).success).toBe(false);
  });
});
