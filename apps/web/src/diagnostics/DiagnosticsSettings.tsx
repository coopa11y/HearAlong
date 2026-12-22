import { useEffect, useId, useRef, useState } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { PendingButton } from "../components/PendingButton.js";
import { ConnectionRecords } from "../setup/ConnectionRecords.js";
import type { SettingsTab } from "../setup/settingsTabs.js";
import {
  diagnosticCompletion,
  installationChecks,
  runInstallationChecks,
  supportSummary,
  type CheckResult,
  type InstallationCheck,
} from "./installationChecks.js";

export function DiagnosticsSettings({
  status,
  onTabChange,
}: {
  status: SetupStatus;
  onTabChange: (tab: SettingsTab) => void;
}) {
  const [results, setResults] = useState<ReadonlyMap<string, CheckResult>>(() => new Map());
  const [running, setRunning] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [showText, setShowText] = useState(false);
  const descriptionId = useId();
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);
  const checks = installationChecks(status);
  const summary = supportSummary(checks, results, __APP_VERSION__);

  async function check(target: InstallationCheck | "all") {
    if (run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setRunning(target === "all" ? "all" : target.id);
    setNotice(target === "all" ? "Running all diagnostics…" : `Checking ${target.label}…`);
    setShowText(false);
    try {
      const completed = await runInstallationChecks(target === "all" ? checks : [target], controller.signal);
      if (controller.signal.aborted) return;
      setResults(previous => new Map([...previous, ...completed]));
      setNotice(diagnosticCompletion(target, completed));
    } catch {
      if (!controller.signal.aborted)
        setNotice("Diagnostics could not finish. Try again or open the troubleshooting guide.");
    } finally {
      run.current = null;
      if (!controller.signal.aborted) setRunning(null);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(summary);
      setNotice("Support summary copied.");
    } catch {
      setShowText(true);
      setNotice("Clipboard unavailable. Select and copy the support summary below.");
    }
  }

  return (
    <>
      <p>Run one check below, or run them all. Checks don’t change settings, start searches, or control playback.</p>
      <div className="connection-actions">
        <PendingButton
          className="setup-primary"
          pending={running === "all"}
          blocked={running !== null}
          pendingLabel="Running all checks…"
          onClick={() => void check("all")}
        >
          Run all checks
        </PendingButton>
        {summary ? (
          <button type="button" className="setup-secondary" disabled={running !== null} onClick={() => void copy()}>
            Copy support summary
          </button>
        ) : null}
      </div>
      <p role="status" className="diagnostic-notice">
        {notice}
      </p>
      {showText ? (
        <label className="setup-field diagnostic-summary">
          <span>Support summary</span>
          <textarea rows={8} readOnly value={summary} />
        </label>
      ) : null}
      {summary ? (
        <p className="field-hint">
          The summary includes the version and completed results, not URLs, credentials, library or server names, or
          media paths.
        </p>
      ) : null}
      <div className="diagnostic-checks">
        <ConnectionRecords
          label="Installation checks"
          firstColumn="Check"
          fields={["Status", "Last run"]}
          actions
          stackedHeading="h3"
          wide
          rows={checks.map(item => {
            const description = `${descriptionId}-${item.id}`;
            const result = results.get(item.id);
            return {
              ...diagnosticRow(item, result, running, description),
              actions: (
                <DiagnosticRowActions
                  check={item}
                  result={result}
                  running={running}
                  descriptionId={description}
                  onRun={() => void check(item)}
                  onTabChange={onTabChange}
                />
              ),
            };
          })}
        />
      </div>
      <p>
        <a href="/pwa-diagnostics.html" target="_blank" rel="noopener noreferrer">
          Test sound on this device (opens in a new tab)
        </a>
      </p>
      <p>
        <a href="/docs/troubleshooting.html" target="_blank" rel="noopener noreferrer">
          Open Troubleshooting in the Wiki (opens in a new tab)
        </a>
      </p>
    </>
  );
}

function diagnosticRow(
  check: InstallationCheck,
  result: CheckResult | undefined,
  running: string | null,
  descriptionId: string,
) {
  const available = check.kind !== "unavailable";
  const pending = available && (running === check.id || running === "all");
  const outcome = pending ? "Checking…" : (result?.outcome ?? (available ? "Not run" : "Not checked"));
  return {
    id: check.id,
    title: check.label,
    description: <span id={descriptionId}>{check.description}</span>,
    values: [
      <>
        <strong className="diagnostic-outcome" data-outcome={outcome}>
          {outcome}
        </strong>
        {result && result.outcome !== "Passed" ? <p className="diagnostic-result">{result.message}</p> : null}
        {result?.detail ? <p className="diagnostic-result">{result.detail}</p> : null}
      </>,
      result ? (
        <time dateTime={result.checkedAt.toISOString()}>{result.checkedAt.toLocaleString()}</time>
      ) : available ? (
        "Never"
      ) : (
        "Not applicable"
      ),
    ],
  };
}

function DiagnosticRowActions({
  check,
  result,
  running,
  descriptionId,
  onRun,
  onTabChange,
}: {
  check: InstallationCheck;
  result: CheckResult | undefined;
  running: string | null;
  descriptionId: string;
  onRun: () => void;
  onTabChange: (tab: SettingsTab) => void;
}) {
  const available = check.kind !== "unavailable";
  return (
    <>
      {available ? (
        <PendingButton
          className="setup-secondary"
          pending={running === check.id}
          blocked={running !== null}
          pendingLabel="Checking…"
          aria-label={`Run check: ${check.label}`}
          aria-describedby={descriptionId}
          onClick={onRun}
        >
          Run check
        </PendingButton>
      ) : null}
      {!available || (result && result.outcome !== "Passed") ? (
        <DiagnosticActions check={check} onTabChange={onTabChange} />
      ) : null}
    </>
  );
}

function DiagnosticActions({
  check,
  onTabChange,
}: {
  check: InstallationCheck;
  onTabChange: (tab: SettingsTab) => void;
}) {
  const { section, guide } = check;
  return (
    <>
      {section ? (
        <button type="button" className="setup-text-button" onClick={() => onTabChange(section)}>
          {section === "emby" ? "Open Media servers" : "Open Plugins"}
        </button>
      ) : null}
      {guide ? (
        <a href={guide} target="_blank" rel="noopener noreferrer">
          {section === "emby" ? "Media connection guide" : "App and decoder guide"} (opens in a new tab)
        </a>
      ) : null}
    </>
  );
}
