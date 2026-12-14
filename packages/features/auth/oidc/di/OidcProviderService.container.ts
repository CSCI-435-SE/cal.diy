import { createContainer } from "@calcom/features/di/di";
import {
  type OidcProviderService,
  moduleLoader as oidcProviderServiceModuleLoader,
} from "./OidcProviderService.module";

const oidcProviderServiceContainer = createContainer();

export function getOidcProviderService(): OidcProviderService {
  oidcProviderServiceModuleLoader.loadModule(oidcProviderServiceContainer);

  return oidcProviderServiceContainer.get<OidcProviderService>(oidcProviderServiceModuleLoader.token);
}
