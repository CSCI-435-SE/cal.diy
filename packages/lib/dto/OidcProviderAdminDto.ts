import type { OidcDiscoveryResultDto } from "./OidcDiscoveryResultDto";
import type { OidcEncryptionKeyStatusDto, OidcProviderDto } from "./OidcProviderDto";

/** A provider as the admin procedures return it. It has no secret, plain or encrypted. */
export interface OidcProviderWithCallbackUrlDto extends OidcProviderDto {
  callbackUrl: string;
}

export interface OidcProviderListDto {
  providers: OidcProviderWithCallbackUrlDto[];
  encryptionKeyStatus: OidcEncryptionKeyStatusDto;
}

/** The result of an update or of setEnabled. */
export interface OidcProviderChangeResultDto {
  /** False when the discovery check failed and nothing was written. */
  saved: boolean;
  /** The provider after the change, or unchanged when `saved` is false. */
  provider: OidcProviderWithCallbackUrlDto;
  /** The discovery check that ran before the change, or null when the change needed none. */
  discovery: OidcDiscoveryResultDto | null;
}

export type OidcProviderDeleteResultDto = { deleted: true } | { deleted: false; linkedUserCount: number };
