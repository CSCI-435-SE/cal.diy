import {
  oidcIssuerSchema,
  oidcProviderUpdateSchema,
} from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import { z } from "zod";

const providerIdSchema = z.string().min(1);

export const ZOidcProviderIdInputSchema = z.object({ id: providerIdSchema }).strict();

// Flat rather than { id, data }: tRPC reports field errors under the first segment of their path, so a
// nested input would file every field error under "data" and the admin page (#174) could not show it
// next to its field.
export const ZOidcProviderUpdateInputSchema = oidcProviderUpdateSchema.extend({ id: providerIdSchema });

export const ZOidcProviderSetEnabledInputSchema = z
  .object({ id: providerIdSchema, enabled: z.boolean() })
  .strict();

// The issuer, not a provider id, so a connection can be tested before the provider is saved (#152).
export const ZOidcProviderTestDiscoveryInputSchema = z.object({ issuer: oidcIssuerSchema }).strict();
