import { OidcSignInService } from "@calcom/features/auth/oidc/services/OidcSignInService";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as cachedFeatureRepositoryModuleLoader } from "@calcom/features/flags/di/CachedFeatureRepository.module";
import { moduleLoader as oidcProviderRepositoryModuleLoader } from "./OidcProviderRepository.module";
import { moduleLoader as oidcSignInRepositoryModuleLoader } from "./OidcSignInRepository.module";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_SIGN_IN_SERVICE;
const moduleToken = OIDC_DI_TOKENS.OIDC_SIGN_IN_SERVICE_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: OidcSignInService,
  depsMap: {
    providerRepository: oidcProviderRepositoryModuleLoader,
    signInRepository: oidcSignInRepositoryModuleLoader,
    featureRepository: cachedFeatureRepositoryModuleLoader,
  },
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { OidcSignInService };
