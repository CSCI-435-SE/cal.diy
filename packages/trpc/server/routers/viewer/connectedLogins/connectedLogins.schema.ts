import { z } from "zod";

export const ZConnectedLoginUnlinkInputSchema = z.object({ accountId: z.string().min(1) }).strict();

// A link token is a JWE of a few hundred characters. The cap only keeps a pasted blob from being decrypted.
export const ZConnectedLoginTokenInputSchema = z.object({ token: z.string().min(1).max(4096) }).strict();
