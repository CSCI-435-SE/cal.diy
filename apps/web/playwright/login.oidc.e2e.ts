import { WEBAPP_URL } from "@calcom/lib/constants";
import { prisma } from "@calcom/prisma";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  createKeycloakProvider,
  isKeycloakReachable,
  KEYCLOAK_USERS,
  removeKeycloakProvider,
} from "./fixtures/oidcProviders";
import { localize } from "./lib/localize";

// One at a time: only one provider can exist for an issuer and client ID, and each test creates it.
test.describe.configure({ mode: "default" });

let providerId: string;

test.beforeAll(async () => {
  // Skipped without a running Keycloak, which CI does not have yet:
  // https://github.com/CSCI-435-SE/cal.diy/issues/197
  // eslint-disable-next-line playwright/no-skipped-test
  test.skip(
    !(await isKeycloakReachable()),
    "Keycloak is not running. Start it as described in specs/oidc-sign-in/test-idp/README.md"
  );
});

test.beforeEach(async () => {
  providerId = await createKeycloakProvider();
});

test.afterEach(async () => {
  await removeKeycloakProvider();
});

/** Needs a page from a new browser context. With a Keycloak session, Keycloak does not show its form. */
async function signInWithKeycloak(page: Page, username: keyof typeof KEYCLOAK_USERS): Promise<void> {
  await page.goto("/auth/login");
  await page.getByTestId(`oidc-${providerId}`).click();

  await page.locator("#username").fill(username);
  await page.locator("#password").fill("test-password");
  await page.locator("#kc-login").click();
  await page.waitForURL((url) => url.origin === new URL(WEBAPP_URL).origin);
}

async function expectSignedInAs(page: Page, email: string): Promise<void> {
  const response = await page.request.get("/api/auth/session");
  expect(await response.json()).toMatchObject({ user: { email } });
}

function findUsersByEmail(email: string) {
  return prisma.user.findMany({
    where: { email },
    select: { id: true, name: true, identityProvider: true, emailVerified: true },
  });
}

function findAccountsBySub(sub: string) {
  return prisma.account.findMany({
    where: { providerAccountId: sub },
    select: { provider: true, userId: true },
  });
}

test("shows a login button for the enabled provider", async ({ page }) => {
  await page.goto("/auth/login");

  await expect(page.getByTestId(`oidc-${providerId}`)).toHaveText("Continue with Keycloak");
});

test("creates one user at the first login and signs in the same user at the next", async ({
  page,
  browser,
}) => {
  const { sub, email, name } = KEYCLOAK_USERS.verified;

  await signInWithKeycloak(page, "verified");

  await expectSignedInAs(page, email);
  const usersAfterFirstLogin = await findUsersByEmail(email);
  expect(usersAfterFirstLogin).toEqual([
    { id: expect.any(Number), name, identityProvider: "OIDC", emailVerified: expect.any(Date) },
  ]);
  const linkedAccount = { provider: `oidc-${providerId}`, userId: usersAfterFirstLogin[0].id };
  expect(await findAccountsBySub(sub)).toEqual([linkedAccount]);

  const secondContext = await browser.newContext();
  const secondPage = await secondContext.newPage();
  await signInWithKeycloak(secondPage, "verified");

  await expectSignedInAs(secondPage, email);
  expect(await findUsersByEmail(email)).toEqual(usersAfterFirstLogin);
  expect(await findAccountsBySub(sub)).toEqual([linkedAccount]);
  await secondContext.close();
});

test("refuses a login with an unverified email and creates no user", async ({ page }) => {
  const t = await localize("en");
  const { sub, email } = KEYCLOAK_USERS.unverified;

  await signInWithKeycloak(page, "unverified");

  await expect(page).toHaveURL("/auth/error?error=unverified-email");
  await expect(page.getByRole("heading", { name: t("unverified_email_oauth_error") })).toBeVisible();
  expect(await findUsersByEmail(email)).toEqual([]);
  expect(await findAccountsBySub(sub)).toEqual([]);
});

test("refuses a login without an email and creates no user", async ({ page }) => {
  const t = await localize("en");
  const { sub, name } = KEYCLOAK_USERS.noemail;

  await signInWithKeycloak(page, "noemail");

  await expect(page).toHaveURL("/auth/error?error=missing-email");
  await expect(page.getByRole("heading", { name: t("auth_error_missing_email") })).toBeVisible();
  // There is no email to search by, so the name from the test realm stands in for it.
  expect(await prisma.user.count({ where: { name } })).toBe(0);
  expect(await findAccountsBySub(sub)).toEqual([]);
});
