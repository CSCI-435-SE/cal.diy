/** The Cal.diy user behind an OIDC `Account` row, as the sign-in flow reads it. */
export interface OidcLinkedUserDto {
  id: number;
  email: string;
  twoFactorEnabled: boolean;
  locked: boolean;
}

/** One identity at one provider: the value of `Account.provider` and the provider's `sub`. */
export interface OidcAccountKeyDto {
  provider: string;
  providerAccountId: string;
}

export interface OidcNewUserDto extends OidcAccountKeyDto {
  email: string;
  name: string;
  username: string;
}
