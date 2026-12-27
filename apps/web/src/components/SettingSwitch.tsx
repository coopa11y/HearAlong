import { WorkingLabel } from "./PendingButton.js";

type SwitchProps = {
  label: string;
  checked: boolean;
  pending: boolean;
  blocked: boolean;
  describedBy: string;
  onToggle: (target: HTMLButtonElement) => void;
};

/** The confirmed value stays visible until the server accepts a change. */
export function SettingSwitch({ label, checked, pending, blocked, describedBy, onToggle }: SwitchProps) {
  const unavailable = blocked || pending;
  return (
    <button
      type="button"
      role="switch"
      className="setting-switch"
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-busy={pending || undefined}
      aria-disabled={unavailable || undefined}
      onClick={event => {
        if (!unavailable) onToggle(event.currentTarget);
      }}
    >
      <span>{label}</span>
      <span aria-hidden="true" className="setting-switch-state">
        {pending ? <WorkingLabel>Saving…</WorkingLabel> : checked ? "On" : "Off"}
      </span>
    </button>
  );
}
