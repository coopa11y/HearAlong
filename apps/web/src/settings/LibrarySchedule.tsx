import { useId, useState } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { useSettingsSave } from "../setup/useSettingsSave.js";
import { libraryApi } from "../api/libraryApi.js";
import { SetupActions, StepError } from "../setup/SetupShell.js";

export function LibrarySchedule({ initial, onSaved }: { initial: number; onSaved: (status: SetupStatus) => void }) {
  const refreshHint = useId();
  const [interval, setIntervalValue] = useState(initial);
  const save = useSettingsSave(async () => onSaved(await libraryApi.saveSchedule(interval, initial)));

  return (
    <form {...save.form}>
      <label className="setup-field">
        <span>Automatic refresh</span>
        <select
          value={interval}
          aria-describedby={refreshHint}
          onChange={event => {
            setIntervalValue(Number(event.target.value));
          }}
        >
          <option value={0}>Off</option>
          <option value={60}>Every hour</option>
          <option value={360}>Every 6 hours</option>
          <option value={720}>Every 12 hours</option>
          <option value={1440}>Daily</option>
        </select>
      </label>
      <p id={refreshHint} className="field-hint">
        Off stops scheduled refreshes. You can still refresh from Server activity.
      </p>
      <StepError message={save.error} />
      <SetupActions
        {...save.actions}
        savedMessage="Refresh schedule saved for all servers."
        reset={{
          section: "the library refresh schedule",
          restore: () => {
            setIntervalValue(initial);
            save.reset();
          },
        }}
      />
    </form>
  );
}
