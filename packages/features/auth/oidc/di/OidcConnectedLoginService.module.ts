import { OidcConnectedLoginService } from "@calcom/features/auth/oidc/services/OidcConnectedLoginService";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as oidcConnectedLoginRepositoryModuleLoader } from "./OidcConnectedLoginRepository.module";
import { moduleLoader as oidcProviderRepositoryModuleLoader } from "./OidcProviderRepository.module";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_CONNECTED_LOGIN_SERVICE;
const moduleToken = OIDC_DI_TOKENS.OIDC_CONNECTED_LOGIN_SERVICE_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: OidcConnectedLoginService,
  depsMap: {
    connectedLoginRepository: oidcConnectedLoginRepositoryModuleLoader,
    providerRepository: oidcProviderRepositoryModuleLoader,
  },
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { OidcConnectedLoginService };
