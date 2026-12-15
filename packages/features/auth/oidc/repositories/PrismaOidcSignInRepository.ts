import type {
  OidcAccountKeyDto,
  OidcAccountLinkDto,
  OidcLinkCandidateDto,
  OidcLinkedUserDto,
  OidcNewUserDto,
} from "@calcom/lib/dto/OidcSignInDto";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { CreationSource, IdentityProvider } from "@calcom/prisma/enums";

const linkedUserSelect = {
  id: true,
  email: true,
  twoFactorEnabled: true,
  locked: true,
} satisfies Prisma.UserSelect;

const OIDC_ACCOUNT_PROVIDER_PREFIX = "oidc-";

export class PrismaOidcSignInRepository {
  constructor(private prismaClient: PrismaClient) {}

  // The Account row is the only way to an OIDC user. A lookup on User.identityProviderId would let
  // a second provider match the first provider's user by sending the same sub (#131 criterion 28).
  async findUserByAccount({
    provider,
    providerAccountId,
  }: OidcAccountKeyDto): Promise<OidcLinkedUserDto | null> {
    const account = await this.prismaClient.account.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } },
      select: { user: { select: linkedUserSelect } },
    });
    return account?.user ?? null;
  }

  async findUserIdByEmailIncludeSecondaryEmails(email: string): Promise<number | null> {
    const user = await this.prismaClient.user.findFirst({
      where: { OR: [{ email }, { secondaryEmails: { some: { email } } }] },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  async findUserByEmail(email: string): Promise<OidcLinkCandidateDto | null> {
    const user = await this.prismaClient.user.findUnique({
      where: { email },
      select: {
        ...linkedUserSelect,
        role: true,
        emailVerified: true,
        accounts: {
          where: { provider: { startsWith: OIDC_ACCOUNT_PROVIDER_PREFIX } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      twoFactorEnabled: user.twoFactorEnabled,
      locked: user.locked,
      role: user.role,
      emailVerified: user.emailVerified !== null,
      hasOidcAccount: user.accounts.length > 0,
    };
  }

  async findUserIdBySecondaryEmail(email: string): Promise<number | null> {
    const secondaryEmail = await this.prismaClient.secondaryEmail.findUnique({
      where: { email },
      select: { userId: true },
    });
    return secondaryEmail?.userId ?? null;
  }

  /**
   * Returns false when the (provider, sub) pair already has an Account row.
   */
  async createAccount(data: OidcAccountLinkDto): Promise<boolean> {
    try {
      await this.prismaClient.account.create({
        data: {
          userId: data.userId,
          type: "oauth",
          provider: data.provider,
          providerAccountId: data.providerAccountId,
          providerEmail: data.email,
        },
        select: { id: true },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  }

  /**
   * Returns null when the email, the username or the (provider, sub) pair is already taken.
   */
  async createUserWithAccount(data: OidcNewUserDto): Promise<OidcLinkedUserDto | null> {
    try {
      // A nested write is one transaction. A user saved without its Account row would own the
      // email, and next-auth would then refuse that person's next login (ADR-005, rule 4).
      return await this.prismaClient.user.create({
        data: {
          email: data.email,
          emailVerified: new Date(),
          name: data.name,
          username: data.username,
          identityProvider: IdentityProvider.OIDC,
          // Stays empty: the sub is on the Account row, where it is unique for each provider.
          identityProviderId: null,
          creationSource: CreationSource.WEBAPP,
          accounts: {
            create: {
              type: "oauth",
              provider: data.provider,
              providerAccountId: data.providerAccountId,
              providerEmail: data.email,
            },
          },
        },
        select: linkedUserSelect,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return null;
      }
      throw error;
    }
  }
}
