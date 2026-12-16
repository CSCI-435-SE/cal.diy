// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  getConnectedLoginErrorKey,
  OIDC_CONNECTED_LOGIN_ERRORS,
} from "@calcom/features/auth/oidc/lib/oidcConnectedLoginErrors";
import { describe, expect, it } from "vitest";
import { getAuthErrorPageMessage } from "../../../auth/lib/authErrorMessages";

const ROOT = resolve(__dirname, "../../../../../..");
const SETTINGS_APP = "apps/web/app/(use-page-wrapper)/settings/(settings-layout)/security/connected-logins";
const SOURCES = [
  "apps/web/modules/settings/security/connected-logins-view.tsx",
  "apps/web/modules/settings/security/connected-logins-confirm-view.tsx",
  `${SETTINGS_APP}/page.tsx`,
  `${SETTINGS_APP}/confirm/page.tsx`,
];
const common: Record<string, string> = JSON.parse(
  readFileSync(resolve(ROOT, "packages/i18n/locales/en/common.json"), "utf8")
);

// The codes the link step in signIn sends to /auth/error (#177 criterion 10).
const LINK_STEP_CODES = [
  "oidc-link-not-allowed",
  "oidc-link-already-linked",
  "oidc-link-provider-already-linked",
  "unknown-provider",
  "missing-email",
  "unverified-email",
  "oidc-account-exists",
];

/** Every key the pages can pass to t(): t("…") calls, and key literals kept in maps such as the notices. */
function keysInSources(): Set<string> {
  const keys = new Set<string>(["connected_logins"]); // the Security nav item's name
  for (const file of SOURCES) {
    const source = readFileSync(resolve(ROOT, file), "utf8");
    for (const match of Array.from(source.matchAll(/\bt\(\s*"([^"]+)"/g))) keys.add(match[1]);
    for (const match of Array.from(
      source.matchAll(/"((?:connected_logins|oidc_link|oidc_unlink)_[a-z_]+)"/g)
    )) {
      keys.add(match[1]);
    }
  }
  return keys;
}

function allKeys(): Set<string> {
  const keys = keysInSources();
  for (const code of Object.values(OIDC_CONNECTED_LOGIN_ERRORS)) {
    const key = getConnectedLoginErrorKey(code);
    if (key) keys.add(key);
  }
  for (const code of LINK_STEP_CODES) keys.add(getAuthErrorPageMessage((key) => key, code, undefined));
  return keys;
}

describe("Connected logins translations (#177 criteria 23 and 24)", () => {
  it("finds the keys the pages are known to use, so a broken scan cannot pass", () => {
    expect(Array.from(allKeys())).toEqual(
      expect.arrayContaining([
        "connected_logins",
        "connected_logins_description",
        "connected_logins_linked_on",
        "connected_logins_date_unknown",
        "connected_logins_removed_provider",
        "connected_logins_disabled_note",
        "connected_logins_unlink_title",
        "connected_logins_link_failed",
        "connected_logins_linked_notice",
        "connected_logins_already_linked_notice",
        "connected_logins_already_removed",
        "connected_logins_confirm_title",
        "connected_logins_confirm_description",
        "oidc_link_not_allowed",
        "oidc_link_invalid",
        "oidc_link_provider_disabled",
        "oidc_link_already_linked",
        "oidc_link_provider_already_linked",
        "oidc_unlink_last_method",
        "oidc_unlink_not_found",
        "auth_error_oidc_account_exists",
        "auth_error_unknown_provider",
        "auth_error_missing_email",
        "unverified_email_oauth_error",
        "cancel",
        "confirm",
        "disabled",
        "something_went_wrong",
      ])
    );
  });

  it.each(Array.from(allKeys()).sort())("has an English message for %s", (key) => {
    expect(typeof common[key]).toBe("string");
    expect(common[key].trim()).not.toBe("");
  });

  it("keeps the {{placeholders}} the pages fill in", () => {
    expect(common.connected_logins_linked_on).toContain("{{date}}");
    expect(common.connected_logins_unlink_title).toContain("{{provider}}");
    expect(common.connected_logins_unlink_description).toContain("{{email}}");
    expect(common.connected_logins_confirm_description).toContain("{{provider}}");
  });

  // The texts that the #177 spec gives word for word.
  it.each([
    ["oidc_link_not_allowed", "You can't change connected logins while you are acting as another user."],
    [
      "auth_error_oidc_account_exists",
      "An account with this email already exists. Sign in with your usual method, then link this login in Settings → Security → Connected logins.",
    ],
    [
      "connected_logins_disabled_note",
      "An administrator turned off this sign-in method. You cannot sign in with it until it is turned on again.",
    ],
    ["connected_logins_date_unknown", "Date unknown"],
    ["connected_logins_removed_provider", "Removed sign-in method"],
    ["connected_logins_set_password_first", "Set a password first."],
  ])("uses the spec's text for %s", (key, text) => {
    expect(common[key]).toBe(text);
  });

  it("uses the spec's text for the already-removed notice and the Forgot password explanation", () => {
    expect(common.connected_logins_already_removed).toMatch(/^This login was already removed\.?$/);
    expect(common.oidc_unlink_not_found).toMatch(/^This login was already removed\.?$/);
    expect(common.connected_logins_use_forgot_password).toMatch(
      /^To set a password, sign out and use Forgot password on the login page\.$/
    );
  });
});
