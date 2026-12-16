import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ENDPOINTS } from "@calcom/trpc/react/shared";
import { viewerRouter } from "@calcom/trpc/server/routers/viewer/_router";
import { describe, expect, it } from "vitest";

const TRPC_PAGES = resolve(__dirname, "../../pages/api/trpc");

// The browser client sends `viewer.<name>.<procedure>` to /api/trpc/<name>, which needs both an ENDPOINTS
// entry and a pages/api/trpc/<name>/[trpc].ts handler. Tests that mock tRPC cannot notice either one
// missing: the page then fails only in a real browser (#177's connectedLogins did).
const viewerSubRouters = Object.keys(viewerRouter._def.record);

describe("tRPC endpoints for the viewer sub-routers", () => {
  it("reads the viewer sub-routers, so an empty list cannot pass", () => {
    expect(viewerSubRouters).toEqual(expect.arrayContaining(["me", "bookings", "connectedLogins"]));
  });

  it.each(viewerSubRouters)("routes viewer.%s from the browser client", (name) => {
    expect(ENDPOINTS).toContain(name);
  });

  it.each(viewerSubRouters)("has an API handler for viewer.%s", (name) => {
    expect(existsSync(resolve(TRPC_PAGES, name, "[trpc].ts"))).toBe(true);
  });

  it("serves viewer.connectedLogins with the connected-logins router", () => {
    const handler = readFileSync(resolve(TRPC_PAGES, "connectedLogins", "[trpc].ts"), "utf8");
    expect(handler).toContain(
      'import { connectedLoginsRouter } from "@calcom/trpc/server/routers/viewer/connectedLogins/_router";'
    );
    expect(handler).toContain("createNextApiHandler(connectedLoginsRouter)");
  });
});
