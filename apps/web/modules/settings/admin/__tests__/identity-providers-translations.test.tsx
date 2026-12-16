import { readFileSync } from "node:fs";
import { OIDC_PROVIDER_ERROR_KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import enCommon from "@calcom/i18n/locales/en/common.json";
import { describe, expect, it } from "vitest";
import { OIDC_DISCOVERY_MESSAGE_KEYS } from "../components/OidcDiscoveryResultAlert";

const english: Record<string, unknown> = enCommon;

const SOURCE_FILES = [
  "../identity-providers-view.tsx",
  "../components/OidcProviderFormDialog.tsx",
  "../components/OidcDiscoveryResultAlert.tsx",
  "../../../../app/(use-page-wrapper)/settings/(admin-layout)/admin/identity-providers/page.tsx",
];

// A plural key such as "x" is stored as "x_one" and "x_other".
function hasEnglish(key: string): boolean {
  return key in english || (`${key}_one` in english && `${key}_other` in english);
}

// Keys passed to t() as a literal, and "oidc_..." literals that reach t() through a map.
function keysUsedInSource(): string[] {
  const keys = new Set<string>();
  for (const file of SOURCE_FILES) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const tCalls = Array.from(source.matchAll(/\bt\(\s*"([^"]+)"/g), (match) => match[1]);
    const oidcLiterals = Array.from(source.matchAll(/"(oidc_[a-z0-9_]+)"/g), (match) => match[1]);
    for (const key of tCalls.concat(oidcLiterals)) keys.add(key);
  }
  return Array.from(keys);
}

describe("identity providers translations", () => {
  it("has English text for every error key the OIDC provider API returns", () => {
    const missing = Object.values(OIDC_PROVIDER_ERROR_KEYS).filter((key) => !hasEnglish(key));
    expect(missing).toEqual([]);
  });

  it("has English text for every discovery result", () => {
    const missing = Object.values(OIDC_DISCOVERY_MESSAGE_KEYS).filter((key) => !hasEnglish(key));
    expect(missing).toEqual([]);
  });

  it("has English text for every key the page uses", () => {
    const keys = keysUsedInSource();
    expect(keys.length).toBeGreaterThan(30);
    expect(keys.filter((key) => !hasEnglish(key))).toEqual([]);
  });
});
