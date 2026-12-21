import { useContext, useId, useState, type ReactNode, type Ref } from "react";
import { SettingsFormContext } from "./SettingsFormContext.js";

export function SettingsDisclosure({ title, description, active = false, headingLevel = 3, triggerRef, children }: {
  title: string; description?: string; active?: boolean; headingLevel?: 2 | 3 | 4 | 5; triggerRef?: Ref<HTMLButtonElement>; children: ReactNode;
}) {
  const id = useId();
  const context = useContext(SettingsFormContext);
  const [state, setState] = useState({ open: active, visited: active, requested: active });
  // A newly selected section opens once. The user can then collapse it.
  if (state.requested !== active) setState({
    open: active || state.open, visited: active || state.visited, requested: active,
  });
  const Heading = `h${headingLevel}` as const;
  return <div className="settings-disclosure">
    <Heading className="settings-disclosure-heading">
      <button ref={triggerRef} type="button" className="settings-disclosure-trigger" aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-description` : undefined}
        aria-expanded={state.open} aria-controls={`${id}-panel`}
        onClick={() => setState(current => ({ ...current, open: !current.open, visited: true }))}>
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path d="m9 5 7 7-7 7" />
        </svg>
        <span id={`${id}-title`}>{title}</span>
      </button>
    </Heading>
    {description ? <p className="settings-disclosure-description" id={`${id}-description`}>{description}</p> : null}
    <div className="settings-disclosure-content" id={`${id}-panel`} hidden={!state.open}>
      {state.visited ? <SettingsFormContext.Provider value={{ ...context, active: state.open && context?.active !== false }}>
        {children}
      </SettingsFormContext.Provider> : null}
    </div>
  </div>;
}
