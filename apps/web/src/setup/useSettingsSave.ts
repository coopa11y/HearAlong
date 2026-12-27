import { useRef, useState, type FormEvent } from "react";

type Phase = "idle" | "dirty" | "saving" | "saved" | "changed";

/** A response confirms the submitted revision only. Callers update the reset baseline
 * in commit() even when a newer draft has been typed while waiting for the response. */
export function useSettingsSave(commit: () => Promise<void>, blocked = false) {
  const revision = useRef(0);
  const submitting = useRef(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  function edit() {
    revision.current++;
    setError(null);
    if (!submitting.current) setPhase("dirty");
  }
  function reset() {
    revision.current++;
    setPhase("idle");
    setError(null);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || blocked) return;
    submitting.current = true;
    const submitted = revision.current;
    setPhase("saving");
    setError(null);
    try {
      await commit();
      setPhase(revision.current === submitted ? "saved" : "changed");
    } catch (reason) {
      setPhase("dirty");
      setError(
        revision.current !== submitted
          ? "The earlier save failed. Your latest edits are still unsaved."
          : reason instanceof Error
            ? reason.message
            : "Changes could not be saved. Please try again.",
      );
    } finally {
      submitting.current = false;
    }
  }
  const busy = phase === "saving";
  const dirty = phase === "dirty" || phase === "changed";
  return {
    edit,
    reset,
    error,
    form: { onSubmit: submit, onChange: edit, "data-settings-draft": busy ? "saving" : dirty ? "dirty" : undefined },
    actions: { busy, blocked, saved: phase === "saved", newerDraft: phase === "changed" },
  };
}
