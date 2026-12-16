import { OIDC_PROVIDER_ERROR_KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import type {
  OidcProviderCreateDto,
  OidcProviderDto,
  OidcProviderGuardedDeleteResultDto,
  OidcProviderPublicDto,
  OidcProviderSummaryDto,
  OidcProviderUpdateDto,
  OidcProviderWithEncryptedSecretDto,
} from "@calcom/lib/dto/OidcProviderDto";
import { ErrorWithCode } from "@calcom/lib/errors";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";

const publicSelect = {
  id: true,
  displayName: true,
  issuer: true,
  clientId: true,
  scopes: true,
  allowSignup: true,
  allowedDomains: true,
} satisfies Prisma.OidcProviderSelect;

const adminSelect = {
  ...publicSelect,
  enabled: true,
  position: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.OidcProviderSelect;

// For user-facing pages: no issuer, client ID, scopes or domain lists (#177 criterion 2).
const summarySelect = {
  id: true,
  displayName: true,
  enabled: true,
  position: true,
} satisfies Prisma.OidcProviderSelect;

const displayOrder: Prisma.OidcProviderOrderByWithRelationInput[] = [
  { position: "asc" },
  { createdAt: "asc" },
];

function isPrismaError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

async function countDistinctLinkedUsers(client: Prisma.TransactionClient, id: string): Promise<number> {
  // One user can hold two accounts at the same provider, so rows are not users.
  const users = await client.account.findMany({
    where: { provider: getOidcAccountProviderId(id) },
    distinct: ["userId"],
    select: { userId: true },
  });
  return users.length;
}

/** The value of `Account.provider` for a user linked to this provider (ADR-002). */
export function getOidcAccountProviderId(id: string): string {
  return `oidc-${id}`;
}

export class PrismaOidcProviderRepository {
  constructor(private prismaClient: PrismaClient) {}

  async findEnabled(): Promise<OidcProviderPublicDto[]> {
    return this.prismaClient.oidcProvider.findMany({
      where: { enabled: true },
      orderBy: displayOrder,
      select: publicSelect,
    });
  }

  async list(): Promise<OidcProviderDto[]> {
    return this.prismaClient.oidcProvider.findMany({
      orderBy: displayOrder,
      select: adminSelect,
    });
  }

  async listSummaries(): Promise<OidcProviderSummaryDto[]> {
    return this.prismaClient.oidcProvider.findMany({ orderBy: displayOrder, select: summarySelect });
  }

  async findById(id: string): Promise<OidcProviderDto | null> {
    return this.prismaClient.oidcProvider.findUnique({ where: { id }, select: adminSelect });
  }

  async findByIdWithEncryptedSecret(id: string): Promise<OidcProviderWithEncryptedSecretDto | null> {
    return this.prismaClient.oidcProvider.findUnique({
      where: { id },
      select: { ...adminSelect, clientSecretEncrypted: true },
    });
  }

  async create(data: OidcProviderCreateDto): Promise<OidcProviderDto> {
    try {
      return await this.prismaClient.oidcProvider.create({ data, select: adminSelect });
    } catch (error) {
      throw this.toRepositoryError(error, {});
    }
  }

  async update(id: string, data: OidcProviderUpdateDto): Promise<OidcProviderDto> {
    try {
      return await this.prismaClient.oidcProvider.update({ where: { id }, data, select: adminSelect });
    } catch (error) {
      throw this.toRepositoryError(error, { id });
    }
  }

  async setEnabled(id: string, enabled: boolean, updatedById: number): Promise<OidcProviderDto> {
    try {
      return await this.prismaClient.oidcProvider.update({
        where: { id },
        data: { enabled, updatedById },
        select: adminSelect,
      });
    } catch (error) {
      throw this.toRepositoryError(error, { id });
    }
  }

  /**
   * Updates the provider only if it still has the enabled state and issuer the caller read. Returns
   * null, and writes nothing, when either changed in the meantime.
   */
  async updateIfUnchanged(
    id: string,
    expected: { enabled: boolean; issuer: string },
    data: OidcProviderUpdateDto
  ): Promise<OidcProviderDto | null> {
    return this.updateLockedIfMatches(id, expected, data);
  }

  /**
   * Sets the enabled state only if the provider still has the issuer the caller read. Returns null,
   * and writes nothing, when the issuer changed in the meantime.
   */
  async setEnabledIfIssuerUnchanged(
    id: string,
    expectedIssuer: string,
    enabled: boolean,
    updatedById: number
  ): Promise<OidcProviderDto | null> {
    return this.updateLockedIfMatches(id, { issuer: expectedIssuer }, { enabled, updatedById });
  }

  async countLinkedAccounts(id: string): Promise<number> {
    return countDistinctLinkedUsers(this.prismaClient, id);
  }

  /**
   * Deletes the provider only when it is disabled and no user is linked to it, and reports which
   * condition stopped it otherwise. Account.provider is a plain string with no foreign key, so the
   * database cannot refuse the delete itself. A disabled provider takes no new sign-ins, so requiring
   * it leaves only a sign-in that was already in flight when the provider was disabled able to link
   * after the count (a known limitation in #152).
   */
  async deleteIfDisabledAndUnlinked(id: string): Promise<OidcProviderGuardedDeleteResultDto> {
    return this.prismaClient.$transaction(async (tx) => {
      const provider = await tx.oidcProvider.findUnique({ where: { id }, select: { enabled: true } });
      if (!provider) {
        throw ErrorWithCode.Factory.NotFound(OIDC_PROVIDER_ERROR_KEYS.notFound);
      }
      if (provider.enabled) return { deleted: false, reason: "enabled" };

      const linkedUserCount = await countDistinctLinkedUsers(tx, id);
      if (linkedUserCount > 0) return { deleted: false, reason: "linked_users", linkedUserCount };

      // The enabled condition is checked again in the delete itself, because an admin can enable the
      // provider between the read above and this statement.
      const { count } = await tx.oidcProvider.deleteMany({ where: { id, enabled: false } });
      if (count === 0) {
        throw ErrorWithCode.Factory.BadRequest(OIDC_PROVIDER_ERROR_KEYS.changedConcurrently);
      }
      return { deleted: true };
    });
  }

  async deleteWithAccounts(id: string): Promise<void> {
    await this.prismaClient.$transaction(async (tx) => {
      // FOR UPDATE waits for a link confirm that holds FOR SHARE on this provider (#177). Without it,
      // the deleteMany below could miss the row that the confirm is inserting, and the provider delete
      // would then wait for that confirm and leave its row behind.
      const provider = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "OidcProvider" WHERE id = ${id} FOR UPDATE`;
      if (provider.length === 0) {
        throw ErrorWithCode.Factory.NotFound(`OIDC provider ${id} not found`);
      }
      await tx.account.deleteMany({ where: { provider: getOidcAccountProviderId(id) } });
      await tx.oidcProvider.delete({ where: { id } });
    });
  }

  // The row lock makes every other guarded write to this provider wait until this transaction ends,
  // so the state compared below cannot change before the update. This is what keeps an enabled
  // provider from ending up with an issuer that never passed discovery (#152).
  private async updateLockedIfMatches(
    id: string,
    expected: { enabled?: boolean; issuer: string },
    data: OidcProviderUpdateDto & { enabled?: boolean }
  ): Promise<OidcProviderDto | null> {
    try {
      return await this.prismaClient.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "OidcProvider" WHERE id = ${id} FOR UPDATE`;
        const current = await tx.oidcProvider.findUnique({
          where: { id },
          select: { enabled: true, issuer: true },
        });
        if (!current) {
          throw ErrorWithCode.Factory.NotFound(OIDC_PROVIDER_ERROR_KEYS.notFound);
        }
        if (current.issuer !== expected.issuer) return null;
        if (expected.enabled !== undefined && current.enabled !== expected.enabled) return null;
        return tx.oidcProvider.update({ where: { id }, data, select: adminSelect });
      });
    } catch (error) {
      throw this.toRepositoryError(error, { id });
    }
  }

  // Known errors become fixed translation keys and nothing from the Prisma error is kept, because a
  // Prisma error can print the values of the failed write, and those include the ciphertext of the secret.
  private toRepositoryError(error: unknown, context: { id?: string }): unknown {
    if (isPrismaError(error, "P2002")) {
      return ErrorWithCode.Factory.BadRequest(OIDC_PROVIDER_ERROR_KEYS.duplicateIssuerAndClientId);
    }
    if (isPrismaError(error, "P2025") && context.id) {
      return ErrorWithCode.Factory.NotFound(OIDC_PROVIDER_ERROR_KEYS.notFound);
    }
    return error;
  }
}
