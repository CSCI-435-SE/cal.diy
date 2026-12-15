import { describe, expect, it } from "vitest";
import { OIDC_PROVIDER_ERROR_KEYS } from "./oidcProviderErrorKeys";
import { oidcIssuerSchema, oidcProviderCreateSchema, oidcProviderUpdateSchema } from "./oidcProviderSchemas";

const KEY_VALUES = Object.values(OIDC_PROVIDER_ERROR_KEYS);
const KNOWN_KEYS = new Set<string>(KEY_VALUES);

// Every field the admin form (#174) sends, each set to a value the form could produce that breaks a rule.
const INVALID_FORM_INPUTS: Record<string, unknown>[] = [
  { displayName: "" },
  { displayName: "a".repeat(51) },
  { issuer: "" },
  { issuer: "not a url" },
  { issuer: "http://idp.example.com" },
  { issuer: "https://user:pw@idp.example.com" },
  { issuer: "https://idp.example.com/?a=1" },
  { clientId: " " },
  { clientSecret: " " },
  { scopes: "email" },
  { allowedDomains: ["a@b.com"] },
  { allowedDomains: ["https://b.com"] },
  { allowedDomains: ["b .com"] },
  { allowedDomains: ["*.b.com"] },
  { allowedDomains: ["b.com", "B.com"] },
  { position: -1 },
  { position: 0.5 },
];

const VALID_CREATE_INPUT = {
  displayName: "SSO",
  issuer: "https://idp.example.com/realms/cal",
  clientId: "cal-diy",
  clientSecret: "secret",
};

function messagesOf(result: { success: boolean; error?: { issues: { message: string }[] } }): string[] {
  return result.error?.issues.map((issue) => issue.message) ?? [];
}

describe("OIDC_PROVIDER_ERROR_KEYS", () => {
  it("has unique keys, all under the oidc_provider_ prefix that #174 adds to common.json", () => {
    expect(new Set(KEY_VALUES).size).toBe(KEY_VALUES.length);
    for (const key of KEY_VALUES) {
      expect(key).toMatch(/^oidc_provider_[a-z0-9]+(_[a-z0-9]+)*$/);
    }
  });

  it.each(
    INVALID_FORM_INPUTS
  )("returns only translation keys for the invalid form input %j, on create and update", (input) => {
    const created = messagesOf(oidcProviderCreateSchema.safeParse({ ...VALID_CREATE_INPUT, ...input }));
    const updated = messagesOf(oidcProviderUpdateSchema.safeParse(input));

    // The update schema treats a blank secret as "keep the stored one", so that input is valid there.
    expect(created.length).toBeGreaterThan(0);
    for (const message of [...created, ...updated]) {
      expect(KNOWN_KEYS).toContain(message);
    }
  });

  it("returns a translation key when the issuer is tested before the provider is saved", () => {
    const messages = messagesOf(oidcIssuerSchema.safeParse("http://idp.example.com"));

    expect(messages).toEqual([OIDC_PROVIDER_ERROR_KEYS.issuerMustUseHttps]);
  });
});
