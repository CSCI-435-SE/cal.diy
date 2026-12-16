import type { OidcConnectedLoginService } from "@calcom/features/auth/oidc/di/OidcConnectedLoginService.module";
import type { OidcSessionUserDto } from "@calcom/lib/dto/OidcConnectedLoginDto";
import type { Session } from "next-auth";
import { convertErrorWithCodeToTRPCError } from "../../../lib/toTRPCError";
import authedProcedure from "../../../procedures/authedProcedure";
import { router } from "../../../trpc";
import { ZConnectedLoginTokenInputSchema, ZConnectedLoginUnlinkInputSchema } from "./connectedLogins.schema";

// Loaded on the first call, so loading the viewer router does not load the service, its repositories
// and Prisma. The errors are converted here because in tRPC v11 a resolver's error never reaches
// errorConversionMiddleware, and an ErrorWithCode would reach the client as a 500 (#152).
async function runService<T>(run: (service: OidcConnectedLoginService) => Promise<T>): Promise<T> {
  const { getOidcConnectedLoginService } = await import(
    "@calcom/features/auth/oidc/di/OidcConnectedLoginService.container"
  );
  try {
    return await run(getOidcConnectedLoginService());
  } catch (error) {
    throw convertErrorWithCodeToTRPCError(error);
  }
}

function toSessionUser(user: { id: number }, session: Session): OidcSessionUserDto {
  return { userId: user.id, isImpersonated: Boolean(session.user?.impersonatedBy) };
}

/** The Connected logins page in Settings → Security (#177). */
export const connectedLoginsRouter = router({
  list: authedProcedure.query(({ ctx }) =>
    runService((service) => service.list(toSessionUser(ctx.user, ctx.session)))
  ),
  unlink: authedProcedure
    .input(ZConnectedLoginUnlinkInputSchema)
    .mutation(({ ctx, input }) =>
      runService((service) => service.unlink(toSessionUser(ctx.user, ctx.session), input.accountId))
    ),
  previewLink: authedProcedure
    .input(ZConnectedLoginTokenInputSchema)
    .query(({ ctx, input }) =>
      runService((service) => service.previewLink(toSessionUser(ctx.user, ctx.session), input.token))
    ),
  confirmLink: authedProcedure
    .input(ZConnectedLoginTokenInputSchema)
    .mutation(({ ctx, input }) =>
      runService((service) => service.confirmLink(toSessionUser(ctx.user, ctx.session), input.token))
    ),
});
