import { getOidcProviderService } from "@calcom/features/auth/oidc/di/OidcProviderService.container";
import { OIDC_PROVIDER_ID_PREFIX } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import { prisma } from "@calcom/prisma";
import { IdentityProvider } from "@calcom/prisma/enums";

// Public test-only values from specs/oidc-sign-in/test-idp/README.md.
const KEYCLOAK_PROVIDER = {
  displayName: "Keycloak",
  issuer: "http://localhost:8180/realms/cal-diy",
  clientId: "cal-diy",
  clientSecret: "cal-diy-local-test-secret",
  scopes: "openid email profile",
  allowSignup: true,
  allowedDomains: [],
};

const KEYCLOAK_USERS = {
  verified: {
    sub: "00000000-0000-4000-8000-000000000001",
    email: "verified@example.com",
    name: "Vera Verified",
  },
  unverified: {
    sub: "00000000-0000-4000-8000-000000000002",
    email: "unverified@example.com",
    name: "Una Unverified",
  },
  noemail: {
    sub: "00000000-0000-4000-8000-000000000003",
    name: "Nora Noemail",
  },
};

// The service only records this as the last editor. It is not a relation, so no such user has to exist.
const UPDATED_BY_ID = 0;

const REACHABILITY_TIMEOUT_MS = 5000;

async function runStep<T>(step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    throw new Error(`Keycloak test provider: could not ${step}`, { cause });
  }
}

async function deleteKeycloakUsers(): Promise<void> {
  const { verified, unverified, noemail } = KEYCLOAK_USERS;
  await prisma.account.deleteMany({
    where: {
      provider: { startsWith: OIDC_PROVIDER_ID_PREFIX },
      providerAccountId: { in: [verified.sub, unverified.sub, noemail.sub] },
    },
  });
  await prisma.user.deleteMany({
    where: {
      OR: [
        { email: { in: [verified.email, unverified.email] } },
        { name: noemail.name, identityProvider: IdentityProvider.OIDC },
      ],
    },
  });
}

export { KEYCLOAK_USERS };

/**
 * False only when there is no answer. A Keycloak that answers with an error is a broken setup, which
 * has to fail the tests instead of skipping them.
 */
export async function isKeycloakReachable(): Promise<boolean> {
  try {
    await fetch(`${KEYCLOAK_PROVIDER.issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(REACHABILITY_TIMEOUT_MS),
    });
    return true;
  } catch {
    return false;
  }
}

/** Also removes what an earlier run left behind, so it matches on fixed values and not on a provider id. */
export async function removeKeycloakProvider(): Promise<void> {
  // The service refuses to delete a provider that has linked users or is enabled, hence this order.
  await runStep("delete the test users", deleteKeycloakUsers);

  const service = getOidcProviderService();
  const { providers } = await runStep("list the providers", () => service.list());
  const provider = providers.find(
    ({ issuer, clientId }) => issuer === KEYCLOAK_PROVIDER.issuer && clientId === KEYCLOAK_PROVIDER.clientId
  );
  if (!provider) return;

  await runStep("disable the provider", () => service.setEnabled(provider.id, false, UPDATED_BY_ID));
  const result = await runStep("delete the provider", () => service.delete(provider.id));
  if (!result.deleted) {
    throw new Error(
      `Keycloak test provider: not deleted, because ${result.linkedUserCount} user(s) outside the test realm are linked to it`
    );
  }
}

/** Returns the id of an enabled provider for the local Keycloak. */
export async function createKeycloakProvider(): Promise<string> {
  await removeKeycloakProvider();

  const service = getOidcProviderService();
  const { id } = await runStep("create the provider", () => service.create(KEYCLOAK_PROVIDER, UPDATED_BY_ID));
  const { saved, discovery } = await runStep("enable the provider", () =>
    service.setEnabled(id, true, UPDATED_BY_ID)
  );
  if (!saved || discovery?.status !== "ok") {
    throw new Error(`Keycloak test provider: not enabled, discovery status is ${discovery?.status}`);
  }
  return id;
}
