import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import SettingsHeader from "@calcom/features/settings/appDir/SettingsHeader";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { _generateMetadata, getTranslate } from "app/_utils";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import IdentityProvidersView from "~/settings/admin/identity-providers-view";

const Page = async () => {
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (session?.user?.role !== UserPermissionRole.ADMIN) {
    return redirect("/settings/my-account/profile");
  }

  const t = await getTranslate();

  return (
    <SettingsHeader title={t("identity_providers")} description={t("admin_identity_providers_description")}>
      <IdentityProvidersView />
    </SettingsHeader>
  );
};

export const generateMetadata = async () =>
  await _generateMetadata(
    (t) => t("identity_providers"),
    (t) => t("admin_identity_providers_description"),
    undefined,
    undefined,
    "/settings/admin/identity-providers"
  );

export default Page;
