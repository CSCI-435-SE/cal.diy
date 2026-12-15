import { OidcDiscoveryService } from "@calcom/features/auth/oidc/services/OidcDiscoveryService";
import { type Container, createModule, type ModuleLoader } from "@calcom/features/di/di";
import { OIDC_DI_TOKENS } from "./tokens";

const thisModule = createModule();
const token = OIDC_DI_TOKENS.OIDC_DISCOVERY_SERVICE;
const moduleToken = OIDC_DI_TOKENS.OIDC_DISCOVERY_SERVICE_MODULE;

// bindModuleToClassOnToken requires at least one dependency, and this class has none, so it is bound
// directly and loaded the way di/modules/Prisma.ts loads its module.
thisModule.bind(token).toClass(OidcDiscoveryService, [], "singleton");

export const moduleLoader: ModuleLoader = {
  token,
  loadModule: (container: Container) => {
    container.load(moduleToken, thisModule);
  },
};

export type { OidcDiscoveryService };
