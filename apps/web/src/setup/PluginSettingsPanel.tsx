import { useContext, useEffect, useId, useRef, useState } from "react";
import type { PluginCapability, PluginSettings, PluginStatus, SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { SettingsFormContext } from "./SettingsFormContext.js";
import { AddPlugins, InstalledPlugins, PluginNeedsAttention } from "./PluginRecords.js";
import { PluginManageDialog } from "./PluginManageDialog.js";
import { manageablePlugin } from "./pluginPresentation.js";

type Operation = "refresh" | PluginCapability;
type Outcome = { id: Operation; message: string; error?: never } | { id: Operation; error: string; message?: never };

const describeError = (error: unknown) => (error instanceof Error ? error.message : "Could not update plugins.");

export function PluginSettingsPanel({
  status,
  onStatus,
  openArr,
}: {
  status: SetupStatus;
  onStatus: (status: SetupStatus) => void;
  openArr?: boolean | undefined;
}) {
  const active = useContext(SettingsFormContext)?.active !== false;
  const [settings, setSettings] = useState<PluginSettings>();
  const [operation, setOperation] = useState<Operation>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [arrRequested, setArrRequested] = useState(openArr === true);
  const [editor, setEditor] = useState<PluginCapability>();
  const [deepLinkDismissed, setDeepLinkDismissed] = useState(false);
  const passiveRead = useRef<AbortController>(null);
  const actionPending = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const deepLink = openArr === true;
  if (arrRequested !== deepLink) {
    setArrRequested(deepLink);
    setDeepLinkDismissed(false);
    setEditor(undefined);
  }

  useEffect(() => {
    if (!active || actionPending.current) return;
    const abort = new AbortController();
    passiveRead.current = abort;
    setupApi.plugins(abort.signal).then(
      value => {
        if (!abort.signal.aborted) {
          setSettings(value);
          setOutcome(undefined);
        }
      },
      error => {
        if (!abort.signal.aborted) setOutcome({ id: "refresh", error: describeError(error) });
      },
    );
    return () => abort.abort();
  }, [active]);

  async function act(id: Operation, request: () => Promise<PluginSettings>, success: string) {
    if (actionPending.current) return;
    actionPending.current = true;
    passiveRead.current?.abort();
    setOperation(id);
    setOutcome(undefined);
    try {
      setSettings(await request());
      setOutcome({ id, message: success });
    } catch (error) {
      setOutcome({ id, error: describeError(error) });
    } finally {
      actionPending.current = false;
      setOperation(undefined);
    }
  }

  function manage(plugin: PluginStatus, button: HTMLButtonElement) {
    button.focus();
    opener.current = button;
    setOutcome(undefined);
    setEditor(plugin.capability);
  }

  const dialog = active
    ? manageablePlugin(settings, editor ?? (deepLink && !deepLinkDismissed ? "arr" : undefined))
    : undefined;
  const dialogOutcome = outcome && dialog && outcome.id === dialog.capability ? outcome : undefined;
  const pageOutcome = dialogOutcome ? undefined : outcome;
  const policyUnavailable = settings?.managed === true && settings.policyAvailable === false;
  const issue =
    pageOutcome?.error ||
    (policyUnavailable
      ? "Plugin policy is unavailable. Check the app’s shared policy file and restart HearAlong."
      : "");
  return (
    <div className="setup-form">
      <PluginOverview
        settings={settings}
        operation={operation}
        feedback={pageOutcome?.message}
        issue={issue}
        onManage={manage}
        onRefresh={() => void act("refresh", () => setupApi.plugins(), "Plugin status refreshed.")}
      />
      {dialog && settings ? (
        <PluginManageDialog
          key={dialog.capability}
          plugin={dialog}
          settings={settings}
          status={status}
          onStatus={onStatus}
          opener={opener}
          pending={operation === dialog.capability}
          blocked={operation !== undefined}
          error={dialogOutcome?.error ?? (policyUnavailable ? issue : "")}
          onToggle={() =>
            void act(
              dialog.capability,
              () => setupApi.setPlugin(dialog.capability, !dialog.enabled),
              `${dialog.name} ${dialog.enabled ? "disabled" : "enabled"}.`,
            )
          }
          onClose={() => {
            opener.current = null;
            setOutcome(undefined);
            setEditor(undefined);
            setDeepLinkDismissed(true);
          }}
        />
      ) : null}
    </div>
  );
}

function PluginOverview({
  settings,
  operation,
  feedback,
  issue,
  onManage,
  onRefresh,
}: {
  settings: PluginSettings | undefined;
  operation: Operation | undefined;
  feedback: string | undefined;
  issue: string;
  onManage: (plugin: PluginStatus, button: HTMLButtonElement) => void;
  onRefresh: () => void;
}) {
  const issueId = useId();
  return (
    <>
      <section className="settings-scope" aria-labelledby="installed-plugins-title">
        <div className="settings-section-actions">
          <h3 id="installed-plugins-title">Installed plugins</h3>
          <PendingButton
            id="plugin-refresh-status"
            className="setup-secondary"
            pending={operation === "refresh"}
            pendingLabel="Refreshing plugin status…"
            blocked={operation !== undefined}
            aria-describedby={issue ? issueId : undefined}
            onClick={onRefresh}
          >
            Refresh plugin status
          </PendingButton>
        </div>
        <div role="status">{feedback || (!settings && !issue ? "Checking plugins…" : "")}</div>
        <div id={issueId} role="alert">
          {issue ? <p className="setup-error">{issue}</p> : null}
        </div>
        {settings && !settings.managed ? (
          <p>
            Plugin controls are managed by Compose. Configure a shared plugin policy to enable or disable plugins here.
          </p>
        ) : null}
        {settings ? <InstalledPlugins settings={settings} onManage={onManage} /> : null}
      </section>
      {settings ? <PluginNeedsAttention settings={settings} onManage={onManage} /> : null}
      <AddPlugins settings={settings} />
    </>
  );
}
