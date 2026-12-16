/**
 * The error codes of the Connected logins page and its link flow (#177). Each is the message of the
 * error the server returns, and the page maps it to a translation key with
 * `getConnectedLoginErrorKey`.
 */
export const OIDC_CONNECTED_LOGIN_ERRORS = {
  notAllowed: "oidc-link-not-allowed",
  invalidToken: "oidc-link-invalid",
  providerDisabled: "oidc-link-provider-disabled",
  alreadyLinked: "oidc-link-already-linked",
  providerAlreadyLinked: "oidc-link-provider-already-linked",
  lastMethod: "oidc-unlink-last-method",
  notFound: "oidc-unlink-not-found",
} as const;

export type OidcConnectedLoginError =
  (typeof OIDC_CONNECTED_LOGIN_ERRORS)[keyof typeof OIDC_CONNECTED_LOGIN_ERRORS];

const ERROR_CODES = new Set<string>(Object.values(OIDC_CONNECTED_LOGIN_ERRORS));

/** "oidc-link-invalid" becomes "oidc_link_invalid". Unknown messages become null. */
export function getConnectedLoginErrorKey(message: string | undefined): string | null {
  if (!message || !ERROR_CODES.has(message)) return null;
  return message.replaceAll("-", "_");
}
