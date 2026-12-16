import { OIDC_PROVIDER_ID_PREFIX } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import type { OidcLinkDto, OidcLoginMethodsDto, OidcNewLinkDto } from "@calcom/lib/dto/OidcConnectedLoginDto";
import type { OidcAccountKeyDto } from "@calcom/lib/dto/OidcSignInDto";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";

const linkSelect = {
  id: true,
  provider: true,
  providerAccountId: true,
  providerEmail: true,
  createdAt: true,
} satisfies Prisma.AccountSelect;

type LinkRow = Prisma.AccountGetPayload<{ select: typeof linkSelect }>;

function toLinkDto(row: LinkRow): OidcLinkDto {
  return {
    accountId: row.id,
    provider: row.provider,
    providerAccountId: row.providerAccountId,
    providerEmail: row.providerEmail,
    createdAt: row.createdAt,
  };
}

/**
 * Thrown by `createLink` when another transaction wrote the same (provider, sub) first. The unique
 * violation aborts the PostgreSQL transaction, so no further query can run in it: the caller must let
 * the transaction end and read the owner again outside it.
 */
export class OidcLinkTakenError extends Error {
  constructor() {
    super("oidc-link-taken");
    this.name = "OidcLinkTakenError";
  }
}

type Client = PrismaClient | Prisma.TransactionClient;

/** The queries a connected-logins operation runs, bound to one client or one transaction. */
export class OidcConnectedLoginQueries {
  constructor(protected readonly client: Client) {}

  async findLinksByUserId(userId: number): Promise<OidcLinkDto[]> {
    const rows = await this.client.account.findMany({
      where: { userId, provider: { startsWith: OIDC_PROVIDER_ID_PREFIX } },
      orderBy: { id: "asc" },
      select: linkSelect,
    });
    return rows.map(toLinkDto);
  }

  async findLoginMethodsByUserId(userId: number): Promise<OidcLoginMethodsDto | null> {
    const user = await this.client.user.findUnique({
      where: { id: userId },
      select: { identityProvider: true, password: { select: { hash: true } } },
    });
    if (!user) return null;
    return { hasPassword: Boolean(user.password?.hash), identityProvider: user.identityProvider };
  }

  async findOwnerUserId({ provider, providerAccountId }: OidcAccountKeyDto): Promise<number | null> {
    const account = await this.client.account.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } },
      select: { userId: true },
    });
    return account?.userId ?? null;
  }
}

/** The queries that run inside `withUserLock`, where the user's row is locked. */
export class OidcConnectedLoginLockedQueries extends OidcConnectedLoginQueries {
  constructor(private readonly tx: Prisma.TransactionClient) {
    super(tx);
  }

  /**
   * Reads whether the provider is enabled and keeps a share lock on its row until the transaction
   * ends, so an admin's disable or delete of it waits for this transaction (#177 criterion 17).
   * Returns null when the provider does not exist.
   */
  async findProviderEnabledForShare(providerId: string): Promise<boolean | null> {
    const rows = await this.tx.$queryRaw<{ enabled: boolean }[]>`
      SELECT "enabled" FROM "OidcProvider" WHERE id = ${providerId} FOR SHARE`;
    return rows[0]?.enabled ?? null;
  }

  async createLink(data: OidcNewLinkDto): Promise<void> {
    try {
      await this.tx.account.create({
        data: {
          userId: data.userId,
          type: "oauth",
          provider: data.provider,
          providerAccountId: data.providerAccountId,
          providerEmail: data.providerEmail,
        },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new OidcLinkTakenError();
      }
      throw error;
    }
  }

  /** Deletes the OIDC link only if it belongs to the user. Returns whether a row was deleted. */
  async deleteLink(userId: number, accountId: string): Promise<boolean> {
    const { count } = await this.tx.account.deleteMany({
      where: { id: accountId, userId, provider: { startsWith: OIDC_PROVIDER_ID_PREFIX } },
    });
    return count > 0;
  }
}

export class PrismaOidcConnectedLoginRepository extends OidcConnectedLoginQueries {
  constructor(private readonly prismaClient: PrismaClient) {
    super(prismaClient);
  }

  /**
   * Runs `work` in one transaction that first locks the user's row, so the link and unlink writes of
   * one user run one at a time and every check in `work` reads the state after the lock (#177
   * criterion 16). `NO KEY` lets inserts in other tables that reference the user go on. Returns null,
   * and runs nothing, when the user does not exist.
   */
  async withUserLock<T>(
    userId: number,
    work: (queries: OidcConnectedLoginLockedQueries) => Promise<T>
  ): Promise<{ result: T } | null> {
    return this.prismaClient.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM "users" WHERE id = ${userId} FOR NO KEY UPDATE`;
      if (locked.length === 0) return null;
      return { result: await work(new OidcConnectedLoginLockedQueries(tx)) };
    });
  }
}
