import SettingsHeader from "@calcom/features/settings/appDir/SettingsHeader";
import { _generateMetadata, getTranslate } from "app/_utils";
import ConnectedLoginsConfirmView from "~/settings/security/connected-logins-confirm-view";

export const generateMetadata = async () =>
  await _generateMetadata(
    (t) => t("connected_logins_confirm_title"),
    (t) => t("connected_logins_description"),
    undefined,
    undefined,
    "/settings/security/connected-logins/confirm"
  );

const Page = async () => {
  const t = await getTranslate();

  return (
    <SettingsHeader
      title={t("connected_logins_confirm_title")}
      description={t("connected_logins_description")}
      borderInShellHeader={true}>
      <ConnectedLoginsConfirmView />
    </SettingsHeader>
  );
};

export default Page;
