import { useCallback, useState } from "react";

type Prompt = { message: string; proceed: () => void } | "waiting";

/** Guard the given page or modal. Nested dialogs live in separate portals. */
export function useDraftGuard() {
  const [prompt, setPrompt] = useState<Prompt>();
  const guard = useCallback(
    (container: Element | null, proceed: () => void, message = "Closing will discard unsaved changes.") => {
      if (container?.querySelector('[data-settings-draft="saving"]')) {
        setPrompt("waiting");
      } else if (container?.querySelector('[data-settings-draft="dirty"]')) {
        setPrompt({ proceed, message });
      } else proceed();
    },
    [],
  );
  return { guard, prompt, clear: () => setPrompt(undefined) };
}
