import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  validateUrlForSSRF: vi.fn(),
  logBlockedSSRFAttempt: vi.fn(),
}));

vi.mock("@calcom/lib/ssrfProtection", () => ({
  validateUrlForSSRF: mocks.validateUrlForSSRF,
  logBlockedSSRFAttempt: mocks.logBlockedSSRFAttempt,
}));

import {
  MAX_DISCOVERY_DOCUMENT_BYTES,
  OIDC_DISCOVERY_TIMEOUT_MS,
  OidcDiscoveryService,
} from "./OidcDiscoveryService";

// The local Keycloak realm from #151, which the spec names as a valid issuer.
const ISSUER = "http://localhost:8180/realms/cal-diy";
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;

function keycloakDocument(overrides: Record<string, unknown> = {}) {
  return {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
    token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
    jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
    response_types_supported: ["code", "none", "id_token", "token", "code id_token"],
    grant_types_supported: ["authorization_code", "implicit", "refresh_token"],
    ...overrides,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = { status: 200 }) {
  return new Response(JSON.stringify(body), init);
}

function documentWithout(field: string) {
  const document: Record<string, unknown> = keycloakDocument();
  delete document[field];
  return document;
}

const service = new OidcDiscoveryService();
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  mocks.validateUrlForSSRF.mockResolvedValue({ isValid: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OidcDiscoveryService.testDiscovery", () => {
  describe("ok", () => {
    it("returns ok for a valid Keycloak discovery document", async () => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument()));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "ok" });
    });

    it("sends one GET to the well-known path with no credentials, no body and no redirects", async () => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument()));

      await service.testDiscovery(ISSUER);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(DISCOVERY_URL);
      expect(init).toEqual({
        signal: expect.any(AbortSignal),
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
    });

    it.each([
      "https://idp.example.com/",
      "https://idp.example.com//",
    ])("removes trailing slashes from %s before appending the discovery path, then compares the issuer exactly", async (issuer) => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument({ issuer })));

      await expect(service.testDiscovery(issuer)).resolves.toEqual({ status: "ok" });
      expect(fetchMock.mock.calls[0][0]).toBe("https://idp.example.com/.well-known/openid-configuration");
    });

    it("accepts a document of exactly the size limit", async () => {
      const unpadded = JSON.stringify(keycloakDocument({ padding: "" }));
      const padding = "x".repeat(MAX_DISCOVERY_DOCUMENT_BYTES - unpadded.length);
      const body = JSON.stringify(keycloakDocument({ padding }));
      expect(body.length).toBe(MAX_DISCOVERY_DOCUMENT_BYTES);
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "ok" });
    });

    it("assumes authorization_code support when grant_types_supported is omitted", async () => {
      fetchMock.mockResolvedValue(jsonResponse(documentWithout("grant_types_supported")));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "ok" });
    });
  });

  describe("unreachable", () => {
    it("returns unreachable for a network or DNS failure", async () => {
      fetchMock.mockRejectedValue(
        new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") })
      );

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "unreachable" });
    });

    it(`uses a ${OIDC_DISCOVERY_TIMEOUT_MS} ms timeout and returns unreachable when the provider does not answer`, async () => {
      const controller = new AbortController();
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          })
      );

      const result = service.testDiscovery(ISSUER);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));

      await expect(result).resolves.toEqual({ status: "unreachable" });
      expect(timeoutSpy).toHaveBeenCalledWith(5000);
    });

    it("returns unreachable when the provider sends headers and then stalls past the timeout", async () => {
      const controller = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      const stalledBody = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(new TextEncoder().encode('{"issuer":'));
          controller.signal.addEventListener("abort", () => streamController.error(controller.signal.reason));
        },
      });
      fetchMock.mockResolvedValue(new Response(stalledBody, { status: 200 }));

      const result = service.testDiscovery(ISSUER);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      controller.abort(new DOMException("The operation timed out", "TimeoutError"));

      await expect(result).resolves.toEqual({ status: "unreachable" });
    });

    it("returns unreachable without sending a request when the SSRF check blocks the URL", async () => {
      const metadataIssuer = "http://169.254.169.254/latest";
      mocks.validateUrlForSSRF.mockResolvedValue({ isValid: false, error: "Blocked hostname" });

      await expect(service.testDiscovery(metadataIssuer)).resolves.toEqual({ status: "unreachable" });
      expect(mocks.validateUrlForSSRF).toHaveBeenCalledWith(
        `${metadataIssuer}/.well-known/openid-configuration`
      );
      expect(mocks.logBlockedSSRFAttempt).toHaveBeenCalledWith(
        `${metadataIssuer}/.well-known/openid-configuration`,
        "Blocked hostname",
        { source: "oidc-discovery" }
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("not_discovery_document", () => {
    it.each([
      ["404 Not Found", 404],
      ["500 Internal Server Error", 500],
      ["a redirect, which is not followed", 302],
    ])("returns not_discovery_document for %s", async (_, status) => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument(), { status }));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it("returns not_discovery_document for a redirect with no body", async () => {
      fetchMock.mockResolvedValue(
        new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } })
      );

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it("returns not_discovery_document for a 200 response with no body", async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it.each([
      ["HTML", "<html><body>Login</body></html>"],
      ["an empty body", ""],
      ["a JSON array", "[]"],
      ["JSON null", "null"],
    ])("returns not_discovery_document for %s", async (_, body) => {
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it.each([
      "issuer",
      "authorization_endpoint",
      "token_endpoint",
      "jwks_uri",
      "response_types_supported",
    ])("returns not_discovery_document when %s is missing", async (field) => {
      fetchMock.mockResolvedValue(jsonResponse(documentWithout(field)));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it("returns not_discovery_document when an endpoint is not a URL", async () => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument({ token_endpoint: "not a url" })));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it("returns not_discovery_document for a response over the size limit", async () => {
      const padding = "x".repeat(MAX_DISCOVERY_DOCUMENT_BYTES);
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument({ padding })));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });

    it("checks the document before the issuer, so a document that fails both reports not_discovery_document", async () => {
      const document = { ...documentWithout("jwks_uri"), issuer: "https://other.example.com" };
      fetchMock.mockResolvedValue(jsonResponse(document));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "not_discovery_document" });
    });
  });

  describe("issuer_mismatch", () => {
    it.each([
      ["a different issuer", "https://other.example.com/realms/cal-diy"],
      ["the same issuer with a trailing slash", `${ISSUER}/`],
      ["the same issuer in a different case", ISSUER.toUpperCase()],
    ])("returns issuer_mismatch for %s", async (_, issuer) => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument({ issuer })));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "issuer_mismatch" });
    });

    it("checks the issuer before the flow, so a document that fails both reports issuer_mismatch", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(
          keycloakDocument({ issuer: "https://other.example.com", response_types_supported: ["token"] })
        )
      );

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "issuer_mismatch" });
    });
  });

  describe("unsupported_flow", () => {
    it.each([
      ["no code response type", { response_types_supported: ["id_token", "token id_token"] }],
      ["code only inside a combined response type", { response_types_supported: ["code id_token"] }],
      ["no response types", { response_types_supported: [] }],
      ["no authorization_code grant", { grant_types_supported: ["implicit", "client_credentials"] }],
    ])("returns unsupported_flow for %s", async (_, overrides) => {
      fetchMock.mockResolvedValue(jsonResponse(keycloakDocument(overrides)));

      await expect(service.testDiscovery(ISSUER)).resolves.toEqual({ status: "unsupported_flow" });
    });
  });
});
