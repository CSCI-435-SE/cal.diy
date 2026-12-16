import { PrismaOidcConnectedLoginRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcConnectedLoginRepository";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as prismaModuleLoader } from "@calcom/features/di/modules/Prisma";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_CONNECTED_LOGIN_REPOSITORY;
const moduleToken = OIDC_DI_TOKENS.OIDC_CONNECTED_LOGIN_REPOSITORY_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: PrismaOidcConnectedLoginRepository,
  dep: prismaModuleLoader,
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { PrismaOidcConnectedLoginRepository };
