export type OidcDiscoveryStatusDto =
  | "ok"
  | "unreachable"
  | "not_discovery_document"
  | "issuer_mismatch"
  | "unsupported_flow";

export interface OidcDiscoveryResultDto {
  status: OidcDiscoveryStatusDto;
}
