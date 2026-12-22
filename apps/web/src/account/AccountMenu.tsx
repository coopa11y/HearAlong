import { actions, errors } from "../messages.js";
import { useEffect, useId, useRef, useState } from "react";
import type { SignedInAccount } from "@hearalong/shared";
import { AccountAvatar } from "./AccountAvatar.js";
import { RouteLink } from "../components/RouteLink.js";
import { lastSettingsTab } from "../setup/settingsNavigation.js";
import { PendingButton } from "../components/PendingButton.js";

type Destination = "account" | "settings" | "activity";

export function AccountMenu({
  account,
  current,
  onNavigate,
  onOpenSettings,
  onSignOut,
}: {
  account: SignedInAccount;
  current: string;
  onNavigate: (page: "account" | "activity") => void;
  onOpenSettings: () => void;
  onSignOut: () => Promise<void>;
}) {
  const panelId = useId();
  const destination = current === "account" || current === "settings" || current === "activity" ? current : undefined;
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
    try {
      await onSignOut();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : errors.signOut);
    } finally {
      requestPending.current = false;
      setBusy(false);
    }
  }

  return (
    <div
      className="account-menu"
      ref={container}
      onKeyDown={event => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <button
        id="product-open-account"
        ref={trigger}
        type="button"
        className="account-shortcut"
        data-current={destination}
        aria-label={actions.accountMenu}
        title={actions.accountMenu}
        aria-description={destination && actions[destination]}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <AccountAvatar key={account.avatarVersion ?? account.id} version={account.avatarVersion} />
      </button>
      <div id={panelId} className="account-menu-panel" hidden={!open}>
        <ul className="account-menu-list">
          <AccountNavigation account={account} current={current} visit={visit} />
          <li>
            <a href="/docs/index.html" target="_blank" rel="noopener noreferrer" onClick={() => close(true)}>
              Wiki <span aria-hidden="true">↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
          <li className="account-menu-compact">
            <a
              href="/docs/using-hearalong.html#add-hearalong-to-your-phone"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => close(true)}
            >
              Install on this phone
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
          <li>
            <label className="theme-choice">
              Appearance on this device
              <select data-appearance="" defaultValue={document.documentElement.dataset.theme ?? "system"}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
          </li>
          <li className="account-menu-signout">
            <PendingButton pending={busy} pendingLabel="Signing out…" onClick={() => void signOut()}>
              {actions.signOut}
            </PendingButton>
          </li>
        </ul>
        <span className="sr-only" role="status">
          {busy ? "Signing out…" : ""}
        </span>
        {error ? (
          <p className="account-menu-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function AccountNavigation({
  account,
  current,
  visit,
}: {
  account: SignedInAccount;
  current: string;
  visit: (page: Destination) => void;
}) {
  return (
    <>
      <li>
        <RouteLink
          route={{ view: "account" }}
          aria-current={current === "account" ? "page" : undefined}
          onNavigate={() => visit("account")}
        >
          {actions.account}
        </RouteLink>
      </li>
      {account.role === "admin" ? (
        <li>
          <RouteLink
            route={{
              view: "settings",
              tab: lastSettingsTab(account.id),
              from: current === "browse" ? "browse" : "playback",
            }}
            aria-current={current === "settings" ? "page" : undefined}
            onNavigate={() => visit("settings")}
          >
            {actions.settings}
          </RouteLink>
        </li>
      ) : null}
      {account.role === "admin" ? (
        <li className="account-menu-compact">
          <RouteLink
            route={{ view: "activity" }}
            aria-current={current === "activity" ? "page" : undefined}
            onNavigate={() => visit("activity")}
          >
            {actions.activity}
          </RouteLink>
        </li>
      ) : null}
    </>
  );
}
