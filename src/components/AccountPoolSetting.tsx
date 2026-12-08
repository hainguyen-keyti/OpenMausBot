import { useState } from "react";
import { api, type ConfigStatus } from "@/state/store";
import { t } from "@/lib/i18n";
import { accountPoolEnabled } from "@/lib/feature-flags";
import { SettingRow, SettingsRows, Switch } from "./SettingsPrimitives";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";

/** Fork: one switch letting another sign-in to the same AI, chosen as a bot's backup, carry on at a usage limit. */
export function AccountPoolSetting() {
  const config = useStoreSelector((s) => s.config), dispatch = useStoreDispatch();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = accountPoolEnabled(config);

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const next: ConfigStatus = await api("/api/config", { method: "PATCH", body: JSON.stringify({ features: { accountPool: !enabled } }) });
      dispatch({ type: "configStatus", config: next });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsRows>
      <SettingRow title={t("settings.accountPool.title")} subtitle={t("settings.accountPool.desc")}
        message={failed ? <span role="alert" className="text-danger">{t("settings.accountPool.error")}</span> : undefined}>
        <Switch checked={enabled} disabled={saving || !config} aria-label={t("settings.accountPool.title")} onClick={() => void toggle()} />
      </SettingRow>
    </SettingsRows>
  );
}
