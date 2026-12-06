import { createContainer } from "@calcom/features/di/di";
import {
  type OidcSignInService,
  moduleLoader as oidcSignInServiceModuleLoader,
} from "./OidcSignInService.module";

const oidcSignInServiceContainer = createContainer();

export function getOidcSignInService(): OidcSignInService {
  oidcSignInServiceModuleLoader.loadModule(oidcSignInServiceContainer);

  return oidcSignInServiceContainer.get<OidcSignInService>(oidcSignInServiceModuleLoader.token);
}
