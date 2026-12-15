import { createContainer } from "@calcom/features/di/di";
import {
  type OidcEmailChangeNoticeService,
  moduleLoader as oidcEmailChangeNoticeServiceModuleLoader,
} from "./OidcEmailChangeNoticeService.module";

const oidcEmailChangeNoticeServiceContainer = createContainer();

export function getOidcEmailChangeNoticeService(): OidcEmailChangeNoticeService {
  oidcEmailChangeNoticeServiceModuleLoader.loadModule(oidcEmailChangeNoticeServiceContainer);

  return oidcEmailChangeNoticeServiceContainer.get<OidcEmailChangeNoticeService>(
    oidcEmailChangeNoticeServiceModuleLoader.token
  );
}
