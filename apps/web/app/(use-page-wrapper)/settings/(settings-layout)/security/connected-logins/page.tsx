import SettingsHeader from "@calcom/features/settings/appDir/SettingsHeader";
import { _generateMetadata, getTranslate } from "app/_utils";
import ConnectedLoginsView from "~/settings/security/connected-logins-view";

export const generateMetadata = async () =>
  await _generateMetadata(
    (t) => t("connected_logins"),
    (t) => t("connected_logins_description"),
    undefined,
    undefined,
    "/settings/security/connected-logins"
  );

const Page = async () => {
  const t = await getTranslate();

  return (
    <SettingsHeader
      title={t("connected_logins")}
      description={t("connected_logins_description")}
      borderInShellHeader={true}>
      <ConnectedLoginsView />
    </SettingsHeader>
  );
};

export default Page;
