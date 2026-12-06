import { IdentityProvider } from "@calcom/prisma/enums";

/**
 * Maps NextAuth provider names to IdentityProvider enum values.
 * Includes aliases (e.g., "saml-idp" -> SAML).
 */
export const NEXTAUTH_TO_IDENTITY_PROVIDER: Record<string, IdentityProvider> = {
  "azure-ad": IdentityProvider.AZUREAD,
  google: IdentityProvider.GOOGLE,
  saml: IdentityProvider.SAML,
  "saml-idp": IdentityProvider.SAML,
  cal: IdentityProvider.CAL,
};

/**
 * Get IdentityProvider enum from NextAuth provider name.
 * Returns null for unknown providers so callers can reject the login gracefully.
 *
 * Do not add the dynamic `oidc-*` provider ids. A mapped value sends a login to the lookups by
 * identityProviderId and by email in the signIn and jwt callbacks, and an OIDC user must be
 * found only through its Account row (#131 criterion 28).
 */
export const getIdentityProvider = (nextAuthProvider: string): IdentityProvider | null => {
  return NEXTAUTH_TO_IDENTITY_PROVIDER[nextAuthProvider] ?? null;
};
