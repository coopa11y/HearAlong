import { useEffect, useState } from "react";
import type { EndingRuleSettingsState } from "@hearalong/shared";
import { EndingRuleForm, GlobalEndingRuleForm } from "./EndingRuleForms.js";
import { formatEndingTime } from "./endingTime.js";
import { StepError } from "./SetupShell.js";
import { setupApi } from "../api/setupApi.js";
import { RetryRead } from "./RetryRead.js";
import { SettingsDialog } from "./SettingsDialog.js";

export function EndingRuleSettings() {
  const [settings, setSettings] = useState<EndingRuleSettingsState | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editor, setEditor] = useState<"global" | "title">();
  useEffect(() => {
    let active = true;
    void setupApi
      .endingRules()
      .then(result => {
        if (!active) return;
        setSettings(result);
        setSelectedId(result.titles[0]?.id ?? "");
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  const selected = settings?.titles.find(({ id }) => id === selectedId);

  return (
    <section aria-labelledby="ending-settings-heading">
      <h4 id="ending-settings-heading">Companion ending rules</h4>
      <p className="setup-intro">
        Allow an unverified credits or post-credit ending on the next preparation. HearAlong keeps verified companion
        audio and silences only an unmatched tail. Primary playback audio is unchanged.
      </p>
      <RetryRead
        subject="ending rules"
        failed={failed}
        loaded={Boolean(settings)}
        destination="[data-ending-start]"
        retry={() => {
          setFailed(false);
          setAttempt(n => n + 1);
        }}
      />
      {failed ? (
        <StepError message="Ending rules are currently unavailable." />
      ) : !settings ? (
        <p role="status">Loading titles…</p>
      ) : null}
      {settings ? (
        <>
          <p>
            Global default:{" "}
            {settings.defaultPercentage === null
              ? "Standard verification"
              : `Allow an unverified ending after ${settings.defaultPercentage}%`}
            .
          </p>
          <button
            data-ending-start
            type="button"
            className="setup-secondary"
            onClick={event => {
              event.currentTarget.focus();
              setEditor("global");
            }}
          >
            Edit global ending rule
          </button>
          {editor === "global" ? (
            <SettingsDialog
              closeLabel="Done"
              closePlacement="footer"
              title="Edit global ending rule"
              onClose={() => setEditor(undefined)}
            >
              <GlobalEndingRuleForm
                initial={settings.defaultPercentage}
                onSaved={defaultPercentage => setSettings(current => current && { ...current, defaultPercentage })}
              />
            </SettingsDialog>
          ) : null}
          <h4>Per-title overrides</h4>
        </>
      ) : null}
      {selected && settings ? (
        <>
          <label className="setup-field">
            <span>Media title</span>
            <select value={selectedId} onChange={event => setSelectedId(event.target.value)}>
              {settings.titles.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <p>
            Inherited default:{" "}
            {settings.defaultPercentage === null
              ? "Verify the full runtime"
              : `Allow an unverified ending after ${settings.defaultPercentage}%`}
            .
          </p>
          <p>
            Title override:{" "}
            {selected.rule?.mode === "timestamp"
              ? `Allow after ${formatEndingTime(selected.rule.value)}`
              : selected.rule?.mode === "percentage"
                ? `Allow after ${selected.rule.value}%`
                : selected.rule?.mode === "strict"
                  ? "Verify the full runtime"
                  : "Use the global default"}
            .
          </p>
          <button
            type="button"
            className="setup-secondary"
            onClick={event => {
              event.currentTarget.focus();
              setEditor("title");
            }}
          >
            Edit title ending rule
          </button>
          {editor === "title" ? (
            <SettingsDialog
              closeLabel="Done"
              closePlacement="footer"
              title={`Edit ending rule for ${selected.title}`}
              onClose={() => setEditor(undefined)}
            >
              <EndingRuleForm
                key={selected.id}
                title={selected}
                onSaved={rule =>
                  setSettings(
                    current =>
                      current && {
                        ...current,
                        titles: current.titles.map(title => (title.id === selected.id ? { ...title, rule } : title)),
                      },
                  )
                }
              />
            </SettingsDialog>
          ) : null}
        </>
      ) : settings ? (
        <p>No titles have been prepared, flagged for review, or given an override yet.</p>
      ) : null}
    </section>
  );
}
