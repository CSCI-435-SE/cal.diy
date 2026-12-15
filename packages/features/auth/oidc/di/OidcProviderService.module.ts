import { OidcProviderService } from "@calcom/features/auth/oidc/services/OidcProviderService";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as oidcDiscoveryServiceModuleLoader } from "./OidcDiscoveryService.module";
import { moduleLoader as oidcProviderRepositoryModuleLoader } from "./OidcProviderRepository.module";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_PROVIDER_SERVICE;
const moduleToken = OIDC_DI_TOKENS.OIDC_PROVIDER_SERVICE_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: OidcProviderService,
  depsMap: {
    providerRepository: oidcProviderRepositoryModuleLoader,
    discoveryService: oidcDiscoveryServiceModuleLoader,
  },
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { OidcProviderService };
