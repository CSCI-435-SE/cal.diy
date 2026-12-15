import type { OidcProviderService } from "@calcom/features/auth/oidc/di/OidcProviderService.module";
import { oidcProviderCreateSchema } from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import { convertErrorWithCodeToTRPCError } from "../../../../lib/toTRPCError";
import { authedAdminProcedure } from "../../../../procedures/authedProcedure";
import { router } from "../../../../trpc";
import {
  ZOidcProviderIdInputSchema,
  ZOidcProviderSetEnabledInputSchema,
  ZOidcProviderTestDiscoveryInputSchema,
  ZOidcProviderUpdateInputSchema,
} from "./oidcProviders.schema";

// The service is loaded on the first call, like the other admin handlers, so loading the admin router
// does not load the OIDC service, its repository and Prisma.
// The errors are converted here because errorConversionMiddleware never sees a resolver's error: in
// tRPC v11 next() returns it rather than throwing it, so an ErrorWithCode would reach the client as a
// 500 and be reported to Sentry. This keeps the service's 400 and 404 codes and their translation keys.
async function runService<T>(run: (service: OidcProviderService) => Promise<T>): Promise<T> {
  const { getOidcProviderService } = await import(
    "@calcom/features/auth/oidc/di/OidcProviderService.container"
  );
  try {
    return await run(getOidcProviderService());
  } catch (error) {
    throw convertErrorWithCodeToTRPCError(error);
  }
}

/**
 * Admin management of OIDC providers (#152). Every procedure is admin-only; validation, encryption,
 * the discovery checks and the error translation keys all live in OidcProviderService.
 */
export const oidcProvidersRouter = router({
  list: authedAdminProcedure.query(() => runService((service) => service.list())),
  create: authedAdminProcedure
    .input(oidcProviderCreateSchema)
    .mutation(({ ctx, input }) => runService((service) => service.create(input, ctx.user.id))),
  update: authedAdminProcedure.input(ZOidcProviderUpdateInputSchema).mutation(({ ctx, input }) => {
    const { id, ...changes } = input;
    return runService((service) => service.update(id, changes, ctx.user.id));
  }),
  setEnabled: authedAdminProcedure
    .input(ZOidcProviderSetEnabledInputSchema)
    .mutation(({ ctx, input }) =>
      runService((service) => service.setEnabled(input.id, input.enabled, ctx.user.id))
    ),
  delete: authedAdminProcedure
    .input(ZOidcProviderIdInputSchema)
    .mutation(({ input }) => runService((service) => service.delete(input.id))),
  // A mutation, not a query: React Query refetches and retries queries on its own, and every run is an
  // outbound request to the issuer.
  testDiscovery: authedAdminProcedure
    .input(ZOidcProviderTestDiscoveryInputSchema)
    .mutation(({ input }) => runService((service) => service.testDiscovery(input.issuer))),
});
