import { OidcEmailChangeNoticeService } from "@calcom/features/auth/oidc/services/OidcEmailChangeNoticeService";
import { bindModuleToClassOnToken, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { moduleLoader as oidcSignInRepositoryModuleLoader } from "./OidcSignInRepository.module";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_EMAIL_CHANGE_NOTICE_SERVICE;
const moduleToken = OIDC_DI_TOKENS.OIDC_EMAIL_CHANGE_NOTICE_SERVICE_MODULE;

const loadModule = bindModuleToClassOnToken({
  module: thisModule,
  moduleToken,
  token,
  classs: OidcEmailChangeNoticeService,
  dep: oidcSignInRepositoryModuleLoader,
});

export const moduleLoader: ModuleLoader = {
  token,
  loadModule,
};

export type { OidcEmailChangeNoticeService };
