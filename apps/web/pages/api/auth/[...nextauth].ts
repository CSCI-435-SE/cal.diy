import process from "node:process";
import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { getOptions } from "@calcom/features/auth/lib/next-auth-options";
import { getOidcProviderRepository } from "@calcom/features/auth/oidc/di/OidcProviderRepository.container";
import { loadOidcNextAuthProviders } from "@calcom/features/auth/oidc/lib/loadOidcNextAuthProviders";
import { getTrackingFromCookies } from "@calcom/lib/tracking";
import type { NextApiRequest, NextApiResponse } from "next";
import NextAuth from "next-auth";

// pass req to NextAuth: https://github.com/nextauthjs/next-auth/discussions/469
const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  // Loaded per request so admin changes apply without a restart (ADR-001).
  // The repository is resolved inside the calls, so that a failure to build it is handled by the
  // loader (which leaves OIDC out) and does not break every other sign-in method.
  const dynamicProviders = await loadOidcNextAuthProviders(
    {
      findEnabled: async () => getOidcProviderRepository().findEnabled(),
      findByIdWithEncryptedSecret: async (id) => getOidcProviderRepository().findByIdWithEncryptedSecret(id),
    },
    process.env.CALENDSO_ENCRYPTION_KEY
  );

  return NextAuth(
    req,
    res,
    getOptions({
      getDubId: () => req.cookies.dub_id || req.cookies.dclid,
      getTrackingData: () => getTrackingFromCookies(req.cookies, req.query),
      dynamicProviders,
      // Read only for an OIDC callback, so other sign-ins do not pay for the session lookup.
      getSessionUser: async () => {
        const session = await getServerSession({ req });
        if (!session?.user?.id) return null;
        return { userId: session.user.id, isImpersonated: Boolean(session.user.impersonatedBy) };
      },
    })
  );
};

export default handler;
