import { expect, test } from "@playwright/test";
import {
  createKeycloakProvider,
  isKeycloakReachable,
  removeKeycloakProvider,
} from "./fixtures/oidcProviders";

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

test("shows a login button for the enabled provider", async ({ page }) => {
  await page.goto("/auth/login");

  await expect(page.getByTestId(`oidc-${providerId}`)).toHaveText("Continue with Keycloak");
});
