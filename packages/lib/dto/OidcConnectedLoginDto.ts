/** The identity providers a user can have, as string literals so this file does not depend on Prisma. */
export type IdentityProviderDto = "CAL" | "GOOGLE" | "SAML" | "AZUREAD" | "OIDC";

/** One stored OIDC link of a user: an `Account` row whose `provider` is `oidc-<provider id>`. */
export interface OidcLinkDto {
  accountId: string;
  /** The value of `Account.provider`, which is also the next-auth provider id. */
  provider: string;
  providerAccountId: string;
  providerEmail: string | null;
  /** `NULL` for a link made before `Account.createdAt` existed (#177). */
  createdAt: Date | null;
}

/** The sign-in methods of a user that do not live in `Account` rows. */
export interface OidcLoginMethodsDto {
  hasPassword: boolean;
  identityProvider: IdentityProviderDto;
}

export interface OidcNewLinkDto {
  userId: number;
  provider: string;
  providerAccountId: string;
  providerEmail: string;
}

export type OidcConnectedLoginProviderState = "enabled" | "disabled" | "removed";

/** One row of the Connected logins page (#177 criterion 2). It holds no token, `sub` or provider configuration. */
export interface OidcConnectedLoginRowDto {
  accountId: string;
  providerId: string;
  /** `null` when the provider no longer exists. */
  displayName: string | null;
  state: OidcConnectedLoginProviderState;
  providerEmail: string | null;
  linkedAt: Date | null;
  canUnlink: boolean;
}

export interface OidcAvailableProviderDto {
  providerId: string;
  displayName: string;
}

export interface OidcConnectedLoginsDto {
  rows: OidcConnectedLoginRowDto[];
  available: OidcAvailableProviderDto[];
  /** `true` while an admin is acting as the user: the page shows the list and allows no change. */
  readOnly: boolean;
}

/** What the confirm page shows before the link is written (#177 criterion 13). */
export interface OidcLinkPreviewDto {
  providerId: string;
  displayName: string;
  providerEmail: string;
}

export type OidcConfirmLinkResultDto = { status: "linked" } | { status: "already-linked" };

/** Who is asking: the signed-in user, and whether an admin is acting as that user. */
export interface OidcSessionUserDto {
  userId: number;
  isImpersonated: boolean;
}
