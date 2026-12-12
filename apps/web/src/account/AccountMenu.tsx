import { useEffect, useId, useRef, useState } from "react";
import type { SignedInAccount } from "@hearalong/shared";
import { AccountAvatar } from "./AccountAvatar.js";
import { PendingButton } from "../components/PendingButton.js";

type Destination = "account" | "settings" | "activity";

export function AccountMenu({ account, current, onNavigate, onOpenSettings, onSignOut }: {
  account: SignedInAccount;
  current: string;
  onNavigate: (page: "account" | "activity") => void;
  onOpenSettings: () => void;
  onSignOut: () => Promise<void>;
}) {
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestPending = useRef(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  function visit(page: Destination) {
    close(page === current);
    if (page === current) return;
    if (page === "settings") onOpenSettings();
    else onNavigate(page);
  }

  async function signOut() {
    if (requestPending.current) return;
    requestPending.current = true;
    setBusy(true);
    setError("");
    try { await onSignOut(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "HearAlong could not sign out."); }
    finally { requestPending.current = false; setBusy(false); }
  }

  return <div className="account-menu" ref={container}
    onKeyDown={event => {
      if (!open || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
    }}>
    <button id="product-open-account" ref={trigger} type="button" className="account-shortcut"
      aria-label="Account and settings" title="Account and settings" aria-expanded={open} aria-controls={panelId}
      onClick={() => setOpen(!open)}>
      <AccountAvatar key={account.avatarVersion ?? account.id} version={account.avatarVersion} />
    </button>
    <div id={panelId} className="account-menu-panel" hidden={!open}>
      <ul className="account-menu-list">
        <li><button type="button" aria-current={current === "account" ? "page" : undefined} onClick={() => visit("account")}>My account</button></li>
        {account.role === "admin" ? <li><button type="button" aria-current={current === "settings" ? "page" : undefined}
          onClick={() => visit("settings")}>Admin settings</button></li> : null}
        {account.role === "admin" ? <li className="account-menu-compact"><button type="button"
          aria-current={current === "activity" ? "page" : undefined} onClick={() => visit("activity")}>Server activity</button></li> : null}
        <li><a href="/docs/index.html" target="_blank" rel="noopener noreferrer" onClick={() => close(true)}>
          Wiki <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span>
        </a></li>
        <li className="account-menu-compact"><a href="/docs/using-hearalong.html#add-hearalong-to-your-phone"
          target="_blank" rel="noopener noreferrer" onClick={() => close(true)}>Install on this phone
          <span className="sr-only"> (opens in a new tab)</span></a></li>
        <li className="account-menu-signout"><PendingButton pending={busy} pendingLabel="Signing out…"
          onClick={() => void signOut()}>Sign out</PendingButton></li>
      </ul>
      <span className="sr-only" role="status">{busy ? "Signing out…" : ""}</span>
      {error ? <p className="account-menu-error" role="alert">{error}</p> : null}
    </div>
  </div>;
}
