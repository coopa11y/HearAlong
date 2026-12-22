import type { ComponentPropsWithRef, ReactNode } from "react";

type Props = Omit<ComponentPropsWithRef<"button">, "children" | "aria-disabled" | "aria-busy"> & {
  children: string;
  pending: boolean;
  pendingLabel: string;
  blocked?: boolean;
  icon?: ReactNode;
};

function Spinner() {
  return <span className="progress-spinner" aria-hidden="true" />;
}

export function WorkingLabel({ children }: { children: string }) {
  return (
    <span className="working-label">
      <Spinner />
      {children}
    </span>
  );
}

export function PendingButton({
  children,
  pending,
  pendingLabel,
  blocked = false,
  icon,
  type = "button",
  onClick,
  "aria-label": name,
  ...button
}: Props) {
  const unavailable = pending || blocked;
  return (
    <button
      {...button}
      type={type}
      aria-label={name ?? children}
      aria-busy={pending || undefined}
      aria-disabled={unavailable || undefined}
      onClick={event => {
        if (unavailable) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      <span className="pending-button-labels" aria-hidden="true">
        <span className={icon ? "pending-button-with-icon" : undefined} data-visible={!pending}>
          {icon}
          {children}
        </span>
        <span className="pending-button-active" data-visible={pending}>
          <span className="progress-slot">{pending ? <Spinner /> : null}</span>
          <span>{pendingLabel}</span>
        </span>
      </span>
    </button>
  );
}
