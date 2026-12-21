import { useState } from "react";

type Prompt = { message: string; proceed: () => void } | "waiting";

/** Guard only forms in this modal. Nested dialogs live in separate portals. */
export function useDraftGuard() {
  const [prompt, setPrompt] = useState<Prompt>();
  function guard(container: HTMLElement | null, proceed: () => void, message = "Closing will discard unsaved changes.") {
    if (container?.querySelector('[data-settings-draft="saving"]')) {
      setPrompt("waiting");
    } else if (container?.querySelector('[data-settings-draft="dirty"]')) {
      setPrompt({ proceed, message });
    } else proceed();
  }
  return { guard, prompt, clear: () => setPrompt(undefined) };
}
