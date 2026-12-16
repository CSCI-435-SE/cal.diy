import { createNextApiHandler } from "@calcom/trpc/server/createNextApiHandler";
import { connectedLoginsRouter } from "@calcom/trpc/server/routers/viewer/connectedLogins/_router";

export default createNextApiHandler(connectedLoginsRouter);
