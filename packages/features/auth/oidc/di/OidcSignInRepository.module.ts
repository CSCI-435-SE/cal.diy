import { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as prismaModuleLoader } from "@calcom/features/di/modules/Prisma";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_SIGN_IN_REPOSITORY;
const moduleToken = OIDC_DI_TOKENS.OIDC_SIGN_IN_REPOSITORY_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: PrismaOidcSignInRepository,
  dep: prismaModuleLoader,
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { PrismaOidcSignInRepository };
