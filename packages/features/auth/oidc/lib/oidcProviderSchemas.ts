import { domainRegex } from "@calcom/lib/emailSchema";
import { z } from "zod";
import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "./oidcProviderErrorKeys";

const MAX_DISPLAY_NAME_LENGTH = 50;

// A local test provider (the Keycloak setup in #151) has no TLS certificate, so these hosts may use http.
const LOCAL_HTTP_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

function isLocalHttpHostname(hostname: string): boolean {
  return LOCAL_HTTP_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost");
}

const displayNameSchema = z
  .string({ required_error: KEYS.displayNameRequired })
  .trim()
  .min(1, KEYS.displayNameRequired)
  .max(MAX_DISPLAY_NAME_LENGTH, KEYS.displayNameTooLong);

const clientIdSchema = z
  .string({ required_error: KEYS.clientIdRequired })
  .trim()
  .min(1, KEYS.clientIdRequired);

// The secret is stored exactly as entered: trimming could silently change a valid secret.
const newClientSecretSchema = z
  .string({ required_error: KEYS.clientSecretRequired })
  .refine((value) => value.trim().length > 0, { message: KEYS.clientSecretRequired });

// On update, an empty secret field means "keep the stored secret" (#152, Client Secret Encryption).
const replacementClientSecretSchema = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value : undefined));

const scopesSchema = z
  .string()
  .transform((value) => Array.from(new Set(value.split(/\s+/).filter(Boolean))).join(" "))
  .refine((value) => value.split(" ").includes("openid"), { message: KEYS.scopesMissingOpenid });

const allowedDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((domain, ctx) => {
    if (domain.includes("@")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.allowedDomainIsEmail });
      return;
    }
    if (domain.includes("://")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.allowedDomainHasScheme });
      return;
    }
    if (/\s/.test(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.allowedDomainHasSpaces });
      return;
    }
    if (!domainRegex.test(domain)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.allowedDomainInvalid });
    }
  });

const allowedDomainsSchema = z.array(allowedDomainSchema).superRefine((domains, ctx) => {
  const seen = new Set<string>();
  domains.forEach((domain, index) => {
    if (seen.has(domain)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index],
        message: KEYS.allowedDomainDuplicate,
      });
    }
    seen.add(domain);
  });
});

const positionSchema = z.number().int(KEYS.positionNotInteger).min(0, KEYS.positionNegative);

export const OIDC_DEFAULT_SCOPES = "openid email profile";

// Shared with the admin page (#174), which hides Add at the limit, so it lives here rather than in the
// service: importing the service would bundle its server-only imports into the page.
export const MAX_OIDC_PROVIDERS = 10;

export const oidcIssuerSchema = z
  .string({ required_error: KEYS.issuerRequired })
  .trim()
  .superRefine((value, ctx) => {
    if (value === "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.issuerRequired });
      return;
    }
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.issuerInvalidUrl });
      return;
    }

    const isHttps = url.protocol === "https:";
    const isLocalHttp = url.protocol === "http:" && isLocalHttpHostname(url.hostname);
    if (!isHttps && !isLocalHttp) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.issuerMustUseHttps });
    }
    // Credentials in the URL would end up in logs and in the discovery request.
    if (url.username || url.password) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.issuerHasCredentials });
    }
    // OpenID Connect Discovery 1.0 section 4.1: an issuer has no query or fragment component.
    if (/[?#]/.test(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: KEYS.issuerHasQueryOrFragment });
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
