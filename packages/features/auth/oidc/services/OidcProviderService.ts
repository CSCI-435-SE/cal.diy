import {
  encryptOidcClientSecret,
  getOidcEncryptionKeyStatus,
} from "@calcom/features/auth/oidc/lib/oidcClientSecret";
import { getOidcNextAuthProviderId } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import {
  oidcIssuerSchema,
  oidcProviderCreateSchema,
  oidcProviderUpdateSchema,
} from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import type { PrismaOidcProviderRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import type { OidcDiscoveryService } from "@calcom/features/auth/oidc/services/OidcDiscoveryService";
import { WEBAPP_URL } from "@calcom/lib/constants";
import type { OidcDiscoveryResultDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import type {
  OidcProviderChangeResultDto,
  OidcProviderDeleteResultDto,
  OidcProviderListDto,
  OidcProviderWithCallbackUrlDto,
} from "@calcom/lib/dto/OidcProviderAdminDto";
import type { OidcProviderDto, OidcProviderUpdateDto } from "@calcom/lib/dto/OidcProviderDto";
import { ErrorWithCode } from "@calcom/lib/errors";
import logger from "@calcom/lib/logger";
import type { z } from "zod";

const log = logger.getSubLogger({ prefix: ["auth", "oidc", "OidcProviderService"] });

// Fields are copied one by one rather than spread, so a row that ever carries the ciphertext cannot
// pass it through to a response.
function toResponse(provider: OidcProviderDto): OidcProviderWithCallbackUrlDto {
  return {
    id: provider.id,
    displayName: provider.displayName,
    issuer: provider.issuer,
    clientId: provider.clientId,
    scopes: provider.scopes,
    allowSignup: provider.allowSignup,
    allowedDomains: provider.allowedDomains,
    enabled: provider.enabled,
    position: provider.position,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
    callbackUrl: `${WEBAPP_URL}/api/auth/callback/${getOidcNextAuthProviderId(provider.id)}`,
  };
}

// ErrorCode has no conflict code, so this is a BadRequest (HTTP 400) with a message that says what to do.
function concurrentChangeError(id: string): ErrorWithCode {
  return ErrorWithCode.Factory.BadRequest(
    `OIDC provider ${id} was changed by someone else while this change was being saved. Nothing was saved; reload the provider and try again.`
  );
}

export const MAX_OIDC_PROVIDERS = 10;

export type OidcProviderCreateInput = z.input<typeof oidcProviderCreateSchema>;
export type OidcProviderUpdateInput = z.input<typeof oidcProviderUpdateSchema>;

export interface IOidcProviderServiceDeps {
  providerRepository: Pick<
    PrismaOidcProviderRepository,
    | "list"
    | "findById"
    | "create"
    | "update"
    | "updateIfUnchanged"
    | "setEnabled"
    | "setEnabledIfIssuerUnchanged"
    | "deleteIfDisabledAndUnlinked"
  >;
  discoveryService: Pick<OidcDiscoveryService, "testDiscovery">;
}

/**
 * Admin management of OIDC providers (#152). Input is validated here as well as in the tRPC procedures,
 * so a caller that is not a procedure gets the same rules.
 */
export class OidcProviderService {
  constructor(private readonly deps: IOidcProviderServiceDeps) {}

  async list(): Promise<OidcProviderListDto> {
    const providers = await this.callRepository("list", () => this.deps.providerRepository.list());
    return { providers: providers.map(toResponse), encryptionKeyStatus: getOidcEncryptionKeyStatus() };
  }

  async create(input: OidcProviderCreateInput, updatedById: number): Promise<OidcProviderWithCallbackUrlDto> {
    const { clientSecret, ...settings } = oidcProviderCreateSchema.parse(input);

    // Two admins creating at the same moment can both pass this check (#152 known limitation).
    const existing = await this.callRepository("list", () => this.deps.providerRepository.list());
    if (existing.length >= MAX_OIDC_PROVIDERS) {
      throw ErrorWithCode.Factory.BadRequest(
        `An instance can have at most ${MAX_OIDC_PROVIDERS} OIDC providers. Delete one before adding another.`
      );
    }

    const clientSecretEncrypted = encryptOidcClientSecret(clientSecret);
    const provider = await this.callRepository("create", () =>
      this.deps.providerRepository.create({ ...settings, clientSecretEncrypted, enabled: false, updatedById })
    );
    return toResponse(provider);
  }

  async update(
    id: string,
    input: OidcProviderUpdateInput,
    updatedById: number
  ): Promise<OidcProviderChangeResultDto> {
    const { clientSecret, ...settings } = oidcProviderUpdateSchema.parse(input);
    const existing = await this.findOrThrow(id);

    let discovery: OidcDiscoveryResultDto | null = null;
    // Sign-in uses an enabled provider on the next request, so a new issuer must pass the same check
    // as enabling. A client ID cannot be checked without the secret, so it needs none (#152).
    if (existing.enabled && settings.issuer !== undefined && settings.issuer !== existing.issuer) {
      discovery = await this.deps.discoveryService.testDiscovery(settings.issuer);
      if (discovery.status !== "ok") return { saved: false, provider: toResponse(existing), discovery };
    }

    const changes: OidcProviderUpdateDto = { ...settings, updatedById };
    if (clientSecret !== undefined) {
      changes.clientSecretEncrypted = encryptOidcClientSecret(clientSecret);
    }

    if (settings.issuer === undefined) {
      const provider = await this.callRepository("update", () =>
        this.deps.providerRepository.update(id, changes)
      );
      return { saved: true, provider: toResponse(provider), discovery };
    }

    // The decision above (check or no check) rests on the enabled state and issuer read earlier. If
    // another admin enabled the provider or changed its issuer since, the write is refused instead of
    // leaving an enabled provider with an unchecked issuer.
    const provider = await this.callRepository("update", () =>
      this.deps.providerRepository.updateIfUnchanged(
        id,
        { enabled: existing.enabled, issuer: existing.issuer },
        changes
      )
    );
    if (!provider) throw concurrentChangeError(id);
    return { saved: true, provider: toResponse(provider), discovery };
  }

  async setEnabled(id: string, enabled: boolean, updatedById: number): Promise<OidcProviderChangeResultDto> {
    if (!enabled) {
      const provider = await this.callRepository("disable", () =>
        this.deps.providerRepository.setEnabled(id, false, updatedById)
      );
      return { saved: true, provider: toResponse(provider), discovery: null };
    }

    // The check runs here on the server, so a direct API call cannot skip it (#152).
    const existing = await this.findOrThrow(id);
    const discovery = await this.deps.discoveryService.testDiscovery(existing.issuer);
    if (discovery.status !== "ok") return { saved: false, provider: toResponse(existing), discovery };

    // Enables only if the issuer is still the one that just passed discovery.
    const provider = await this.callRepository("enable", () =>
      this.deps.providerRepository.setEnabledIfIssuerUnchanged(id, existing.issuer, true, updatedById)
    );
    if (!provider) throw concurrentChangeError(id);
    return { saved: true, provider: toResponse(provider), discovery };
  }

  async delete(id: string): Promise<OidcProviderDeleteResultDto> {
    const result = await this.callRepository("delete", () =>
      this.deps.providerRepository.deleteIfDisabledAndUnlinked(id)
    );
    if (result.deleted) return { deleted: true };
    if (result.reason === "enabled") {
      throw ErrorWithCode.Factory.BadRequest("Disable the OIDC provider before deleting it");
    }
    // Interim safeguard until account recovery for OIDC users is tested (#152, sub-issue 9).
    return { deleted: false, linkedUserCount: result.linkedUserCount };
  }

  async testDiscovery(issuer: string): Promise<OidcDiscoveryResultDto> {
    return this.deps.discoveryService.testDiscovery(oidcIssuerSchema.parse(issuer));
  }

  private async findOrThrow(id: string): Promise<OidcProviderDto> {
    const provider = await this.callRepository("find", () => this.deps.providerRepository.findById(id));
    if (!provider) throw ErrorWithCode.Factory.NotFound(`OIDC provider ${id} not found`);
    return provider;
  }

  // The repository already turns known Prisma errors into safe ErrorWithCode messages and passes any
  // other error through. Such an error can print the values of a failed write, including the encrypted
  // secret, and tRPC sends every 5xx error to the server log and Sentry. So only the error name is kept.
  private async callRepository<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ErrorWithCode) throw error;
      log.error("OIDC provider repository call failed", {
        operation,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      throw ErrorWithCode.Factory.InternalServerError(`Could not ${operation} the OIDC provider`);
    }
  }
}
