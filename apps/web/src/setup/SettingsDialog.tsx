import { useContext, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useDraftGuard } from "./useDraftGuard.js";
import { createPortal } from "react-dom";
import { SettingsFormContext } from "./SettingsFormContext.js";

type DialogProps = {
  title: string;
  onClose: () => void;
  children: ReactNode;
  returnFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  titleId?: string;
  descriptionId?: string;
  closeLabel?: string;
  closePlacement?: "header" | "footer";
  closeHint?: string;
  focusFallback?: string;
};

export function SettingsDialog(props: DialogProps) {
  const settings = useContext(SettingsFormContext);
  return settings?.active === false ? null : <ModalDialog {...props} />;
}

export function DraftPrompt({ prompt, clear }: ReturnType<typeof useDraftGuard>) {
  if (!prompt) return null;
  if (prompt === "waiting")
    return (
      <SettingsDialog title="Save in progress" onClose={clear} closeLabel="Return to editing">
        <p>Wait for the current save to finish and try again.</p>
      </SettingsDialog>
    );
  return (
    <SettingsDialog title="Discard unsaved changes?" onClose={clear} closeLabel="Keep editing">
      <p>{prompt.message}</p>
      <button
        type="button"
        className="setup-primary"
        onClick={() => {
          clear();
          prompt.proceed();
        }}
      >
        Discard changes
      </button>
    </SettingsDialog>
  );
}

function ModalDialog({
  title,
  onClose,
  children,
  returnFocusRef,
  className = "settings-dialog",
  titleId,
  descriptionId,
  closeLabel = "Close",
  closePlacement = "header",
  closeHint,
  focusFallback,
}: DialogProps) {
  const generatedId = useId();
  const labelId = titleId ?? generatedId;
  const modal = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const footerClose = closePlacement === "footer";
  useLayoutEffect(() => {
    const dialog = modal.current;
    const opener = returnFocusRef?.current ?? document.activeElement;
    dialog?.showModal();
    (footerClose ? heading.current : closeButton.current)?.focus();
    return () => {
      dialog?.close();
      const restoreOpener = () => {
        if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
      };
      restoreOpener();
      // Discard can unmount both dialogs at once. The nested modal still makes
      // the outer opener inert until React finishes closing the portals.
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        restoreOpener();
        if (focusFallback && document.activeElement === document.body)
          document.querySelector<HTMLElement>(focusFallback)?.focus();
      });
    };
  }, [returnFocusRef, focusFallback, footerClose]);

  const edits = useDraftGuard();
  const requestClose = () => edits.guard(modal.current, onClose);
  const dismiss = (
    <button
      ref={closeButton}
      className={footerClose ? "setup-secondary" : "dialog-close"}
      type="button"
      onClick={requestClose}
    >
      {closeLabel}
    </button>
  );
  return createPortal(
    <dialog
      ref={modal}
      className={`dialog ${className}${footerClose ? " dialog--footer-close" : ""}`}
      aria-modal="true"
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }}
    >
      <header className="dialog-header">
        <h2 ref={heading} id={labelId} tabIndex={footerClose ? -1 : undefined}>
          {title}
        </h2>
        {footerClose ? null : dismiss}
      </header>
      <div className="dialog-content">{children}</div>
      {footerClose ? (
        <div className="dialog-footer">
          {closeHint ? <p>{closeHint}</p> : null}
          {dismiss}
        </div>
      ) : null}
      <DraftPrompt {...edits} />
    </dialog>,
    document.body,
  );
}
