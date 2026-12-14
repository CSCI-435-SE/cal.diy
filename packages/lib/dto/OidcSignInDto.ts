/** The Cal.diy user behind an OIDC `Account` row, as the sign-in flow reads it. */
export interface OidcLinkedUserDto {
  id: number;
  email: string;
  twoFactorEnabled: boolean;
  locked: boolean;
}

/** An existing user that holds the email of a first OIDC login, with what the auto-link rule reads. */
export interface OidcLinkCandidateDto extends OidcLinkedUserDto {
  role: "USER" | "ADMIN";
  emailVerified: boolean;
  /** True when the user has an Account row of any OIDC provider. */
  hasOidcAccount: boolean;
  /** True when the user has an Account row of any provider. */
  hasAccount: boolean;
  identityProvider: "CAL" | "GOOGLE" | "SAML" | "AZUREAD" | "OIDC";
  hasPassword: boolean;
  hasUsername: boolean;
  /** The team of the invite that created the user, when an invite did. */
  invitedTo: number | null;
}

/** One identity at one provider: the value of `Account.provider` and the provider's `sub`. */
export interface OidcAccountKeyDto {
  provider: string;
  providerAccountId: string;
}

export interface OidcAccountLinkDto extends OidcAccountKeyDto {
  userId: number;
  email: string;
}

export interface OidcNewUserDto extends OidcAccountKeyDto {
  email: string;
  name: string;
  username: string;
}

export interface OidcInviteAcceptDto extends OidcNewUserDto {
  userId: number;
  /** The team whose pending membership is accepted with the invite. */
  invitedTo: number | null;
}

type JsonValueDto = string | number | boolean | null | JsonValueDto[] | { [key: string]: JsonValueDto };

/** The JSON object in `User.metadata`, as the sign-in flow reads and writes it. */
export type OidcUserMetadataDto = { [key: string]: JsonValueDto };

/** Stored on the user when the provider sent a new email that Cal.diy cannot use (#131 criterion 31). */
export interface OidcEmailChangeNoticeDto {
  /** The display name of the provider. */
  providerName: string;
  newEmail: string;
  /** ISO 8601. */
  date: string;
}
