import { getOidcAccountProviderId } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import type { PrismaClient } from "@calcom/prisma";
import type { IdentityProvider } from "@calcom/prisma/enums";

/**
 * Rows for the #177 PostgreSQL integration tests. Every row carries the run's prefix, so cleanup never
 * touches other data.
 */
export function createConnectedLoginFixtures(prisma: PrismaClient, prefix: string) {
  const run = `${prefix}-${Date.now()}`;
  const userIds: number[] = [];
  const providerIds: string[] = [];
  let counter = 0;
  const next = () => `${run}-${++counter}`;

  return {
    run,

    async createUser(options: { password?: boolean; identityProvider?: IdentityProvider } = {}) {
      const name = next();
      const user = await prisma.user.create({
        data: {
          email: `${name}@example.com`,
          username: name,
          identityProvider: options.identityProvider ?? "OIDC",
          ...(options.password ? { password: { create: { hash: `${name}-hash` } } } : {}),
        },
        select: { id: true },
      });
      userIds.push(user.id);
      return user.id;
    },

    async createProvider(options: { enabled?: boolean; displayName?: string; allowSignup?: boolean } = {}) {
      const name = next();
      const provider = await prisma.oidcProvider.create({
        data: {
          displayName: options.displayName ?? `Provider ${name}`,
          issuer: `https://${name}.example.com/realms/test`,
          clientId: name,
          clientSecretEncrypted: `${name}:ciphertext`,
          enabled: options.enabled ?? true,
          allowSignup: options.allowSignup ?? false,
        },
        select: { id: true },
      });
      providerIds.push(provider.id);
      return { id: provider.id, accountProvider: getOidcAccountProviderId(provider.id) };
    },

    sub() {
      return `${next()}-sub`;
    },

    async createLink(userId: number, accountProvider: string, sub: string) {
      const account = await prisma.account.create({
        data: {
          userId,
          type: "oauth",
          provider: accountProvider,
          providerAccountId: sub,
          providerEmail: `${sub}@idp.example`,
        },
        select: { id: true },
      });
      return account.id;
    },

    async linksOf(userId: number) {
      return prisma.account.findMany({
        where: { userId, provider: { startsWith: "oidc-" } },
        select: { id: true, provider: true, providerAccountId: true },
        orderBy: { id: "asc" },
      });
    },

    async accountsAt(accountProvider: string) {
      return prisma.account.findMany({ where: { provider: accountProvider }, select: { userId: true } });
    },

    async cleanup() {
      await prisma.account.deleteMany({ where: { providerAccountId: { startsWith: run } } });
      await prisma.oidcProvider.deleteMany({ where: { id: { in: providerIds } } });
      // The second condition catches users that the login path created during a test.
      await prisma.user.deleteMany({
        where: { OR: [{ id: { in: userIds } }, { email: { startsWith: run.toLowerCase() } }] },
      });
    },
  };
}

// Long enough for a blocked statement to have run if nothing blocked it.
export const BLOCK_CHECK_MS = 750;

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Wraps a promise so a test can see whether it has settled, without awaiting it. */
export function track<T>(promise: Promise<T>) {
  const state = { settled: false };
  const tracked = promise.finally(() => {
    state.settled = true;
  });
  return { state, tracked };
}
