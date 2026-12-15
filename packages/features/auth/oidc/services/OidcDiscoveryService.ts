import type { OidcDiscoveryResultDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import logger from "@calcom/lib/logger";
import { logBlockedSSRFAttempt, validateUrlForSSRF } from "@calcom/lib/ssrfProtection";
import { z } from "zod";

const log = logger.getSubLogger({ prefix: ["OidcDiscoveryService"] });

// OpenID Connect Discovery 1.0 section 3. A missing `response_types_supported` (REQUIRED there) makes the
// document invalid rather than "unsupported" (#152 Technical Notes).
const discoveryDocumentSchema = z.object({
  issuer: z.string().min(1),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  jwks_uri: z.string().url(),
  response_types_supported: z.array(z.string()),
  grant_types_supported: z.array(z.string()).optional(),
});

type DiscoveryDocument = z.infer<typeof discoveryDocumentSchema>;

type FetchOutcome = { body: string } | OidcDiscoveryResultDto;

function buildDiscoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

function supportsAuthorizationCodeFlow(document: DiscoveryDocument): boolean {
  const supportsCodeResponse = document.response_types_supported.includes("code");
  // Discovery 1.0: when grant_types_supported is omitted, the default includes authorization_code.
  const supportsCodeGrant = document.grant_types_supported?.includes("authorization_code") ?? true;
  return supportsCodeResponse && supportsCodeGrant;
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const OIDC_DISCOVERY_TIMEOUT_MS = 5000;

// Real discovery documents are a few kilobytes. The cap stops an admin-entered URL from making the
// server buffer an unbounded response.
export const MAX_DISCOVERY_DOCUMENT_BYTES = 512 * 1024;

export class OidcDiscoveryService {
  /**
   * Checks that `<issuer>/.well-known/openid-configuration` describes a provider Cal.diy can sign in with.
   * It needs no client secret and writes nothing, so it can run before a provider is saved.
   */
  async testDiscovery(issuer: string): Promise<OidcDiscoveryResultDto> {
    const discoveryUrl = buildDiscoveryUrl(issuer);

    const ssrfCheck = await validateUrlForSSRF(discoveryUrl);
    if (!ssrfCheck.isValid) {
      logBlockedSSRFAttempt(discoveryUrl, ssrfCheck.error ?? "unknown", { source: "oidc-discovery" });
      return { status: "unreachable" };
    }

    const outcome = await this.fetchDocument(discoveryUrl);
    if ("status" in outcome) return outcome;

    let json: unknown;
    try {
      json = JSON.parse(outcome.body);
    } catch {
      return { status: "not_discovery_document" };
    }

    const parsed = discoveryDocumentSchema.safeParse(json);
    if (!parsed.success) return { status: "not_discovery_document" };

    // Exact match, with no trailing-slash normalization: the sign-in flow compares the ID token's `iss`
    // claim exactly, and some providers (Auth0) publish an issuer that ends in "/" (#152 Technical Notes).
    if (parsed.data.issuer !== issuer) return { status: "issuer_mismatch" };

    if (!supportsAuthorizationCodeFlow(parsed.data)) return { status: "unsupported_flow" };

    return { status: "ok" };
  }

  private async fetchDocument(discoveryUrl: string): Promise<FetchOutcome> {
    // One signal covers both the request and the body read, so a server that sends headers and then
    // stalls still fails within the time limit.
    const signal = AbortSignal.timeout(OIDC_DISCOVERY_TIMEOUT_MS);

    let response: Response;
    try {
      // Redirects are not followed: the SSRF check above covered only this URL, not a redirect target.
      response = await fetch(discoveryUrl, {
        signal,
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      log.info("OIDC discovery request failed", {
        errorName: error instanceof Error ? error.name : "unknown",
      });
      return { status: "unreachable" };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "not_discovery_document" };
    }

    try {
      const body = await readBodyWithLimit(response, MAX_DISCOVERY_DOCUMENT_BYTES);
      if (body === null) return { status: "not_discovery_document" };
      return { body };
    } catch (error) {
      log.info("OIDC discovery response could not be read", {
        errorName: error instanceof Error ? error.name : "unknown",
      });
      return { status: "unreachable" };
    }
  }
}
