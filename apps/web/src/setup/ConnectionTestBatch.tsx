import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SetupRequestError } from "../api/setupApi.js";
import { PendingButton } from "../components/PendingButton.js";

export interface ConnectionTestJob {
  name: string;
  check: (signal: AbortSignal) => Promise<Array<{ name: string; message: string }>>;
}

export function ConnectionTestBatch({
  label,
  jobs,
  unavailable,
  onRunningChange,
  leadingAction,
}: {
  label: string;
  jobs: ConnectionTestJob[];
  unavailable?: string | undefined;
  onRunningChange?: (running: boolean) => void;
  leadingAction?: ReactNode;
}) {
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState<Array<{ name: string; message: string }>>([]);
  const description = useId();
  const currentRun = useRef<{ controller: AbortController; notifyEnd: () => void } | null>(null);
  const blocked = Boolean(progress || unavailable || !jobs.length);
  useEffect(
    () => () => {
      const run = currentRun.current;
      currentRun.current = null;
      run?.controller.abort();
      run?.notifyEnd();
    },
    [],
  );

  async function testAll() {
    if (blocked || currentRun.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = { controller, notifyEnd: () => onRunningChange?.(false) };
    currentRun.current = run;
    const next: typeof results = [];
    setResults([]);
    onRunningChange?.(true);
    try {
      for (const job of jobs) {
        setProgress(`Testing ${job.name}…`);
        try {
          next.push(...(await job.check(signal)));
        } catch (error) {
          if (signal.aborted) return;
          const reason = error instanceof SetupRequestError ? error.message : "No response from the connection test.";
          next.push({ name: job.name, message: `Could not verify. ${reason}` });
        }
        if (signal.aborted) return;
        setResults([...next]);
      }
    } finally {
      if (currentRun.current === run) {
        currentRun.current = null;
        setResults(next);
        setProgress("");
        run.notifyEnd();
      }
    }
  }

  const items = results.length ? (
    <ul>
      {results.map(({ name, message }, index) => (
        <li key={`${name}:${index}`}>
          {name}: {message}
        </li>
      ))}
    </ul>
  ) : null;
  return (
    <div>
      <div className="connection-actions">
        {leadingAction}
        <PendingButton
          className="setup-secondary"
          pending={Boolean(progress)}
          pendingLabel="Testing connections…"
          blocked={blocked}
          aria-describedby={description}
          onClick={() => void testAll()}
        >
          {label}
        </PendingButton>
      </div>
      <div className="field-hint">
        <p id={description}>
          {unavailable ?? "Checks saved connections without changing settings or starting searches."}
        </p>
        <div role="status" aria-atomic="true">
          {progress ? <p>{progress}</p> : items}
        </div>
        {progress ? items : null}
      </div>
    </div>
  );
}
