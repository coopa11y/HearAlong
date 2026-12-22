import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { PendingButton } from "./PendingButton.js";

type Props<T> = {
  name: string;
  initial: T[];
  total: number;
  revision: string | undefined;
  refreshKey?: string | undefined;
  load: (offset: number) => Promise<T[]>;
  children: (issues: T[]) => ReactNode;
};

export function IssuePages<T>({ name, initial, total, revision, refreshKey, load, children }: Props<T>) {
  const [page, setPage] = useState<{ offset: number; rows: T[]; revision: string | undefined }>();
  const [pending, setPending] = useState<number>();
  const [error, setError] = useState("");
  const request = useRef({ ticket: 0 });
  const field = useRef<HTMLInputElement>(null);
  const size = initial.length;
  const current = page?.revision === revision ? page : undefined;
  const offset = current?.offset ?? 0;
  const rows = current?.rows ?? initial;
  const count = size ? Math.ceil(total / size) : 0;
  const number = size ? 1 + offset / size : 1;
  const restorePage = useEffectEvent(() => {
    if (page?.offset && count > 1) {
      void go(Math.min(count, 1 + page.offset / size), true);
    }
  });
  useEffect(() => {
    setError("");
    setPending(undefined);
    restorePage();
    const sequence = request.current;
    return () => {
      sequence.ticket++;
    };
  }, [revision, refreshKey]);

  async function go(target: number, refresh = false) {
    if (pending !== undefined && !refresh) return;
    if (!Number.isInteger(target) || target < 1 || target > count) {
      setError(`Enter a page number between 1 and ${count}.`);
      field.current?.focus();
      return;
    }
    setError("");
    if (number === target && !refresh) return;
    const ticket = ++request.current.ticket;
    const start = (target - 1) * size;
    setPending(target);
    try {
      const result = start ? await load(start) : initial;
      if (result.length !== Math.min(size, total - start)) throw new Error("The list changed. Refresh and try again.");
      if (ticket === request.current.ticket) {
        setPage(start ? { offset: start, rows: result, revision } : undefined);
        if (field.current) field.current.value = "";
      }
    } catch (reason) {
      if (ticket === request.current.ticket)
        setError(reason instanceof Error ? reason.message : "Refresh and try again.");
    } finally {
      if (ticket === request.current.ticket) setPending(undefined);
    }
  }

  return (
    <>
      {count > 1 ? (
        <div className="issue-pager" role="group" aria-label={`${name} pages`}>
          <p role="status" aria-atomic="true">
            {pending !== undefined
              ? `Loading page ${pending}…`
              : `${name}: ${offset + 1} to ${offset + rows.length} of ${total}. Page ${number} of ${count}.`}
          </p>
          {([-1, 1] as const).map(step => (
            <PendingButton
              key={step}
              className="setup-secondary"
              blocked={pending !== undefined || number + step < 1 || number + step > count}
              pending={pending === number + step}
              pendingLabel="Loading…"
              aria-label={`${step < 0 ? "Previous" : "Next"} page of ${name}`}
              onClick={() => void go(number + step)}
            >
              {step < 0 ? "Previous" : "Next"}
            </PendingButton>
          ))}
          {count > 3 ? (
            <>
              <label>
                Page{" "}
                <input
                  type="text"
                  ref={field}
                  inputMode="numeric"
                  maxLength={8}
                  onKeyDown={event => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void go(Number(event.currentTarget.value));
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="setup-secondary"
                aria-disabled={pending !== undefined}
                onClick={() => void go(Number(field.current?.value))}
              >
                Go to page
              </button>
            </>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
        </div>
      ) : null}
      {children(rows)}
    </>
  );
}
