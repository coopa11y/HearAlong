import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { SettingsFormContext } from "./SettingsFormContext.js";

type DisclosureProps = {
  title: string;
  description?: string;
  summary?: string | undefined;
  active?: boolean;
  headingLevel?: 2 | 3 | 4 | 5;
  triggerRef?: Ref<HTMLButtonElement>;
  children: ReactNode;
};

// Visited forms stay mounted. Track pending saves and failures even if the user closes the section.
function useCollapsedFeedback(closed: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  const [feedback, setFeedback] = useState({ summary: "", notice: "" });
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root || !closed) return;
    const update = () => {
      const summary =
        root.querySelector<HTMLElement>(":scope > [data-settings-summary]")?.dataset.settingsSummary ?? "";
      const issue = Array.from(root.querySelectorAll('[role="alert"]')).find(alert => alert.textContent?.trim());
      let notice = issue?.textContent?.trim() ?? "";
      if (!notice && root.querySelector('[aria-invalid="true"]')) notice = "Open to correct the highlighted fields.";
      if (!notice && root.querySelector('[data-settings-draft="saving"]')) notice = "Saving…";
      if (!notice && root.querySelector('[data-settings-draft="dirty"]')) notice = "Unsaved changes";
      setFeedback(previous =>
        previous.summary === summary && previous.notice === notice ? previous : { summary, notice },
      );
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["data-settings-draft", "aria-invalid", "data-settings-summary"],
    });
    return () => observer.disconnect();
  }, [closed]);
  return { panel, saved: closed ? feedback.summary : "", feedback: closed ? feedback.notice : "" };
}

export function SettingsDisclosure({
  title,
  description,
  summary,
  active = false,
  headingLevel = 3,
  triggerRef,
  children,
}: DisclosureProps) {
  const id = useId();
  const context = useContext(SettingsFormContext);
  const [state, setState] = useState({ open: active, visited: active, requested: active });
  // A newly selected section opens once. The user can then collapse it.
  if (state.requested !== active)
    setState({
      open: active || state.open,
      visited: active || state.visited,
      requested: active,
    });
  const { panel, saved, feedback } = useCollapsedFeedback(state.visited && !state.open);
  const Heading = `h${headingLevel}` as const;
  const detail = saved || summary || description;
  return (
    <div className="settings-disclosure">
      <Heading className="settings-disclosure-heading">
        <button
          ref={triggerRef}
          type="button"
          className="settings-disclosure-trigger"
          aria-labelledby={`${id}-title`}
          aria-describedby={detail || feedback ? `${id}-description` : undefined}
          aria-expanded={state.open}
          aria-controls={`${id}-panel`}
          onClick={() => setState(current => ({ ...current, open: !current.open, visited: true }))}
        >
          <span id={`${id}-title`}>{title}</span>
          {detail || feedback ? (
            <span className="settings-disclosure-description" id={`${id}-description`}>
              {detail}
              {feedback ? <strong>{feedback}</strong> : null}
            </span>
          ) : null}
        </button>
      </Heading>
      <div
        className="settings-disclosure-content"
        id={`${id}-panel`}
        ref={panel}
        hidden={!state.open}
        onInvalidCapture={() => {
          // Reveal invalid controls before native form validation tries to focus them.
          if (!state.open) flushSync(() => setState(current => ({ ...current, open: true })));
        }}
      >
        {state.visited ? (
          <SettingsFormContext.Provider value={{ ...context, active: state.open && context?.active !== false }}>
            {children}
          </SettingsFormContext.Provider>
        ) : null}
      </div>
    </div>
  );
}
