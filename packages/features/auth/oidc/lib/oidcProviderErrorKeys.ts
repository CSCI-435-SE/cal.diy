/**
 * Every message the admin provider API can return for a user's mistake is one of these translation keys,
 * so the admin page (#174) shows it with t(). The message is the only identifier the page receives:
 * tRPC returns field errors as their messages only, and these errors all share BAD_REQUEST or NOT_FOUND.
 * The English text belongs to #174, in packages/i18n/locales/en/common.json.
 */
export const OIDC_PROVIDER_ERROR_KEYS = {
  displayNameRequired: "oidc_provider_display_name_required",
  displayNameTooLong: "oidc_provider_display_name_too_long",
  issuerRequired: "oidc_provider_issuer_required",
  issuerInvalidUrl: "oidc_provider_issuer_invalid_url",
  issuerMustUseHttps: "oidc_provider_issuer_must_use_https",
  issuerHasCredentials: "oidc_provider_issuer_has_credentials",
  issuerHasQueryOrFragment: "oidc_provider_issuer_has_query_or_fragment",
  clientIdRequired: "oidc_provider_client_id_required",
  clientSecretRequired: "oidc_provider_client_secret_required",
  scopesMissingOpenid: "oidc_provider_scopes_missing_openid",
  allowedDomainIsEmail: "oidc_provider_allowed_domain_is_email",
  allowedDomainHasScheme: "oidc_provider_allowed_domain_has_scheme",
  allowedDomainHasSpaces: "oidc_provider_allowed_domain_has_spaces",
  allowedDomainInvalid: "oidc_provider_allowed_domain_invalid",
  allowedDomainDuplicate: "oidc_provider_allowed_domain_duplicate",
  positionNotInteger: "oidc_provider_position_not_integer",
  positionNegative: "oidc_provider_position_negative",
  limitReached: "oidc_provider_limit_reached",
  duplicateIssuerAndClientId: "oidc_provider_duplicate_issuer_and_client_id",
  changedConcurrently: "oidc_provider_changed_concurrently",
  deleteEnabled: "oidc_provider_delete_enabled",
  notFound: "oidc_provider_not_found",
} as const;

export type OidcProviderErrorKey = (typeof OIDC_PROVIDER_ERROR_KEYS)[keyof typeof OIDC_PROVIDER_ERROR_KEYS];
