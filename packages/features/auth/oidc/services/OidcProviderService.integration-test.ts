import { getOidcProviderService } from "@calcom/features/auth/oidc/di/OidcProviderService.container";
import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import { PrismaOidcProviderRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import { symmetricDecrypt } from "@calcom/lib/crypto";
import { ErrorWithCode } from "@calcom/lib/errors";
import { prisma } from "@calcom/prisma";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OidcProviderService } from "./OidcProviderService";

const RUN = `it152svc-${Date.now()}`;
const OLD_ISSUER = `https://${RUN}.example.com/realms/old`;
const KEY = "0123456789abcdef0123456789abcdef";
const SECRET = `${RUN}-plaintext-client-secret`;
const ADMIN_ID = 42;
const RACE_ROUNDS = 25;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  vi.stubEnv("CALENDSO_ENCRYPTION_KEY", KEY);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.oidcProvider.deleteMany({ where: { issuer: { contains: RUN } } });
});

describe("OidcProviderService against PostgreSQL (#152)", () => {
  it("never leaves a provider enabled with an issuer that did not pass discovery when an issuer change races an enable", async () => {
    const checkedIssuers: string[] = [];
    // Discovery passes every issuer, so only the guard can stop the unchecked one. The random delay
    // lets either request reach the database first.
    const service = new OidcProviderService({
      providerRepository: new PrismaOidcProviderRepository(prisma),
      discoveryService: {
        testDiscovery: async (issuer: string) => {
          checkedIssuers.push(issuer);
          await sleep(Math.floor(Math.random() * 15));
          return { status: "ok" };
        },
      },
    });
    const outcomes = { updateRefused: 0, enableRefused: 0 };

    for (let round = 0; round < RACE_ROUNDS; round++) {
      checkedIssuers.length = 0;
      const newIssuer = `https://${RUN}.example.com/realms/new-${round}`;
      const { id } = await prisma.oidcProvider.create({
        data: {
          displayName: "Race",
          issuer: OLD_ISSUER,
          clientId: `${RUN}-${round}`,
          clientSecretEncrypted: "x",
        },
        select: { id: true },
      });

      const [update, enable] = await Promise.allSettled([
        service.update(id, { issuer: newIssuer }, ADMIN_ID),
        service.setEnabled(id, true, ADMIN_ID),
      ]);

      for (const result of [update, enable]) {
        if (result.status === "rejected") {
          expect(result.reason).toBeInstanceOf(ErrorWithCode);
          expect((result.reason as ErrorWithCode).message).toBe(KEYS.changedConcurrently);
        }
      }
      if (update.status === "rejected") outcomes.updateRefused++;
      if (enable.status === "rejected") outcomes.enableRefused++;

      const row = await prisma.oidcProvider.findUniqueOrThrow({
        where: { id },
        select: { enabled: true, issuer: true },
      });
      if (row.enabled) expect(checkedIssuers).toContain(row.issuer);
    }

    // Both may succeed when the enable commits before the update reads the provider: the update then
    // checks the new issuer itself. A run with no refusal at all would mean the requests never raced.
    expect(outcomes.updateRefused + outcomes.enableRefused).toBeGreaterThan(0);
  });

  it("stores only the encrypted secret through the DI container's service, and returns no secret", async () => {
    const service = getOidcProviderService();

    const created = await service.create(
      { displayName: "Container", issuer: OLD_ISSUER, clientId: `${RUN}-container`, clientSecret: SECRET },
      ADMIN_ID
    );

    expect(JSON.stringify(created)).not.toContain(SECRET);
    expect(created).toMatchObject({ enabled: false, issuer: OLD_ISSUER });
    const row = await prisma.oidcProvider.findUniqueOrThrow({
      where: { id: created.id },
      select: { clientSecretEncrypted: true, updatedById: true },
    });
    expect(row.clientSecretEncrypted).not.toContain(SECRET);
    expect(symmetricDecrypt(row.clientSecretEncrypted, KEY)).toBe(SECRET);
    expect(row.updatedById).toBe(ADMIN_ID);
  });
});
