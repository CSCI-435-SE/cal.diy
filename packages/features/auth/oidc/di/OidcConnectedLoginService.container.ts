import { createContainer } from "@calcom/features/di/di";
import {
  type OidcConnectedLoginService,
  moduleLoader as oidcConnectedLoginServiceModuleLoader,
} from "./OidcConnectedLoginService.module";

const oidcConnectedLoginServiceContainer = createContainer();

export function getOidcConnectedLoginService(): OidcConnectedLoginService {
  oidcConnectedLoginServiceModuleLoader.loadModule(oidcConnectedLoginServiceContainer);

  return oidcConnectedLoginServiceContainer.get<OidcConnectedLoginService>(
    oidcConnectedLoginServiceModuleLoader.token
  );
}
