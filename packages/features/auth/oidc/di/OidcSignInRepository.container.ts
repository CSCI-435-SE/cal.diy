import { createContainer } from "@calcom/features/di/di";
import {
  moduleLoader as oidcSignInRepositoryModuleLoader,
  type PrismaOidcSignInRepository,
} from "./OidcSignInRepository.module";

const oidcSignInRepositoryContainer = createContainer();

export function getOidcSignInRepository(): PrismaOidcSignInRepository {
  oidcSignInRepositoryModuleLoader.loadModule(oidcSignInRepositoryContainer);

  return oidcSignInRepositoryContainer.get<PrismaOidcSignInRepository>(
    oidcSignInRepositoryModuleLoader.token
  );
}
