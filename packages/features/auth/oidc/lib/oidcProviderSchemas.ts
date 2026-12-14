import { domainRegex } from "@calcom/lib/emailSchema";
import { z } from "zod";

const MAX_DISPLAY_NAME_LENGTH = 50;

// A local test provider (the Keycloak setup in #151) has no TLS certificate, so these hosts may use http.
const LOCAL_HTTP_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

function isLocalHttpHostname(hostname: string): boolean {
  return LOCAL_HTTP_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost");
}

const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Display name is required")
  .max(MAX_DISPLAY_NAME_LENGTH, `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer`);

const clientIdSchema = z.string().trim().min(1, "Client ID is required");

// The secret is stored exactly as entered: trimming could silently change a valid secret.
const newClientSecretSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: "Client secret is required" });

// On update, an empty secret field means "keep the stored secret" (#152, Client Secret Encryption).
const replacementClientSecretSchema = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value : undefined));

const scopesSchema = z
  .string()
  .transform((value) => Array.from(new Set(value.split(/\s+/).filter(Boolean))).join(" "))
  .refine((value) => value.split(" ").includes("openid"), { message: "Scopes must include openid" });

const allowedDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((domain, ctx) => {
    if (domain.includes("@")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enter a domain such as example.com, not an email",
      });
      return;
    }
    if (domain.includes("://")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a domain without http:// or https://" });
      return;
    }
    if (/\s/.test(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A domain cannot contain spaces" });
      return;
    }
    if (!domainRegex.test(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a valid domain such as example.com" });
    }
  });

const allowedDomainsSchema = z.array(allowedDomainSchema).superRefine((domains, ctx) => {
  const seen = new Set<string>();
  domains.forEach((domain, index) => {
    if (seen.has(domain)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index],
        message: `${domain} is listed more than once`,
      });
    }
    seen.add(domain);
  });
});

const positionSchema = z
  .number()
  .int("Position must be a whole number")
  .min(0, "Position cannot be negative");

export const OIDC_DEFAULT_SCOPES = "openid email profile";

export const oidcIssuerSchema = z
  .string()
  .trim()
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Issuer must be a valid URL" });
      return;
    }

    const isHttps = url.protocol === "https:";
    const isLocalHttp = url.protocol === "http:" && isLocalHttpHostname(url.hostname);
    if (!isHttps && !isLocalHttp) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Issuer must use https (http is allowed only for localhost)",
      });
    }
    // Credentials in the URL would end up in logs and in the discovery request.
    if (url.username || url.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Issuer must not contain a username or password",
      });
    }
    // OpenID Connect Discovery 1.0 section 4.1: an issuer has no query or fragment component.
    if (/[?#]/.test(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Issuer must not contain a query string or fragment",
      });
    }
  });

// strict() rejects unknown keys, so a request cannot set `enabled` on create (enabling needs a discovery
// check) or slip in settings the spec rules out, such as trusting unverified emails or mapping groups to roles.
export const oidcProviderCreateSchema = z
  .object({
    displayName: displayNameSchema,
    issuer: oidcIssuerSchema,
    clientId: clientIdSchema,
    clientSecret: newClientSecretSchema,
    scopes: scopesSchema.default(OIDC_DEFAULT_SCOPES),
    allowSignup: z.boolean().default(false),
    allowedDomains: allowedDomainsSchema.default([]),
    position: positionSchema.default(0),
  })
  .strict();

// No defaults here: an update that leaves a field out must not reset it.
export const oidcProviderUpdateSchema = z
  .object({
    displayName: displayNameSchema.optional(),
    issuer: oidcIssuerSchema.optional(),
    clientId: clientIdSchema.optional(),
    clientSecret: replacementClientSecretSchema,
    scopes: scopesSchema.optional(),
    allowSignup: z.boolean().optional(),
    allowedDomains: allowedDomainsSchema.optional(),
    position: positionSchema.optional(),
  })
  .strict();

export type OidcProviderCreateData = z.output<typeof oidcProviderCreateSchema>;
export type OidcProviderUpdateData = z.output<typeof oidcProviderUpdateSchema>;
