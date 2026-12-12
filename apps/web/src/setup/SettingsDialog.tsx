import { useContext, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { SettingsFormContext } from "./SettingsFormContext.js";

type DialogProps = {
  title: string; onClose: () => void; children: ReactNode;
  returnFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  titleId?: string;
  closeLabel?: string;
  closePlacement?: "header" | "footer";
  closeHint?: string;
  focusFallback?: string;
};

export function SettingsDialog(props: DialogProps) {
  const settings = useContext(SettingsFormContext);
  return settings?.active === false ? null : <ModalDialog {...props} />;
}

function ModalDialog({ title, onClose, children, returnFocusRef, className = "settings-dialog", titleId,
  closeLabel = "Close", closePlacement = "header", closeHint, focusFallback }: DialogProps) {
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
      if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
      if (focusFallback) {
        queueMicrotask(() => {
          if (document.activeElement === document.body) document.querySelector<HTMLElement>(focusFallback)?.focus();
        });
      }
    };
  }, [returnFocusRef, focusFallback, footerClose]);

  const dismiss = <button ref={closeButton} className={footerClose ? "setup-secondary" : "dialog-close"}
    type="button" onClick={onClose}>{closeLabel}</button>;
  return createPortal(<dialog ref={modal} className={`dialog ${className}${footerClose ? " dialog--footer-close" : ""}`} aria-modal="true" aria-labelledby={labelId}
    onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}>
    <header className="dialog-header">
      <h2 ref={heading} id={labelId} tabIndex={footerClose ? -1 : undefined}>{title}</h2>
      {footerClose ? null : dismiss}
    </header>
    <div className="dialog-content">{children}</div>
    {footerClose ? <div className="dialog-footer">{closeHint ? <p>{closeHint}</p> : null}{dismiss}</div> : null}
  </dialog>, document.body);
}
