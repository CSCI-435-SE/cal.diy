import { describe, expect, it } from "vitest";
import { getConnectedLoginErrorKey, OIDC_CONNECTED_LOGIN_ERRORS } from "./oidcConnectedLoginErrors";

// The codes are the #177 spec's error codes; the keys are the entries in en/common.json.
const EXPECTED: [code: string, key: string][] = [
  ["oidc-link-not-allowed", "oidc_link_not_allowed"],
  ["oidc-link-invalid", "oidc_link_invalid"],
  ["oidc-link-provider-disabled", "oidc_link_provider_disabled"],
  ["oidc-link-already-linked", "oidc_link_already_linked"],
  ["oidc-link-provider-already-linked", "oidc_link_provider_already_linked"],
  ["oidc-unlink-last-method", "oidc_unlink_last_method"],
  ["oidc-unlink-not-found", "oidc_unlink_not_found"],
];

describe("getConnectedLoginErrorKey (#177 criterion 23)", () => {
  it("knows exactly the spec's error codes", () => {
    expect(Object.values(OIDC_CONNECTED_LOGIN_ERRORS).sort()).toEqual(EXPECTED.map(([code]) => code).sort());
  });

  it.each(EXPECTED)("maps %s to %s", (code, key) => {
    expect(getConnectedLoginErrorKey(code)).toBe(key);
  });

  it.each([
    undefined,
    "",
    "INTERNAL_SERVER_ERROR",
    "toString",
    "missing-email",
    "oidc-link-taken",
  ])("returns null for %j, so the page shows its generic message", (message) => {
    expect(getConnectedLoginErrorKey(message)).toBeNull();
  });
});
