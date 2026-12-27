import { actions } from "../messages.js";
import { useContext } from "react";
import type { AudioPreparationStatus } from "@hearalong/shared";
import { AudioPreparationNotice } from "./AudioPreparationNotice.js";
import { MediaServerNavigation } from "./MediaServerNavigation.js";
import { WorkspaceNavigation } from "./workspaceNavigation.js";
import { Notifications } from "../activity/Notifications.js";
import type { ExtraView } from "../setup/settingsNavigation.js";
import { RouteLink } from "./RouteLink.js";
import { AccountMenu } from "../account/AccountMenu.js";

export type ProductView = "playback" | "browse";

export function AppNavigation({
  current,
  canBrowse = true,
  onNavigate,
  onOpenSettings,
  preparationStatus,
  onRetryPreparation,
}: {
  current: ProductView | "settings" | ExtraView;
  canBrowse?: boolean;
  onNavigate: (view: ProductView) => void;
  onOpenSettings: (tab?: "companion-audio") => void;
  preparationStatus?: AudioPreparationStatus | null | undefined;
  onRetryPreparation?: ((id: string) => Promise<void>) | undefined;
}) {
  const workspace = useContext(WorkspaceNavigation);
  return (
    <header className="product-header">
      <a
        href="#main-content"
        className="skip-link"
        onClick={event => {
          event.preventDefault();
          document
            .querySelector<HTMLElement>("[data-product-view-title], main h1, [role=tab][aria-selected=true]")
            ?.focus();
        }}
      >
        {actions.skip}
      </a>
      <div className="product-brand">
        <svg className="product-sync-mark" viewBox="0 0 40 40" focusable="false" aria-hidden="true">
          <rect x="1" y="1" width="38" height="38" rx="10" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M20 8v24" fill="none" stroke="currentColor" strokeOpacity=".45" strokeWidth="2" />
          <path
            d="M8 15h7l3-3 3 6 3-3h8M8 25h7l3-3 3 6 3-3h8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>HearAlong</span>
      </div>
      <nav aria-label="HearAlong">
        <ul>
          <li>
            <RouteLink
              route={{ view: "playback" }}
              aria-current={current === "playback" ? "page" : undefined}
              onNavigate={() => onNavigate("playback")}
            >
              {actions.playback}
            </RouteLink>
          </li>
          {canBrowse ? (
            <li>
              <RouteLink
                route={{ view: "browse" }}
                aria-current={current === "browse" ? "page" : undefined}
                onNavigate={() => onNavigate("browse")}
              >
                {actions.browse}
              </RouteLink>
            </li>
          ) : null}
          {!workspace?.account && (!workspace || workspace.isAdmin) ? (
            <li>
              <button
                id="product-open-settings"
                aria-current={current === "settings" ? "page" : undefined}
                type="button"
                onClick={() => onOpenSettings()}
              >
                Settings
              </button>
            </li>
          ) : null}
          {workspace?.isAdmin ? (
            <li className={workspace.account ? "product-activity-wide" : undefined}>
              <RouteLink
                route={{ view: "activity" }}
                aria-current={current === "activity" ? "page" : undefined}
                onNavigate={() => workspace.open("activity")}
              >
                {actions.activity}
              </RouteLink>
            </li>
          ) : null}
        </ul>
      </nav>
      <div className="product-utilities">
        <MediaServerNavigation />
        {workspace?.isAdmin ? (
          <Notifications notifications={workspace.notifications} openActivity={workspace.openActivity} />
        ) : !workspace && preparationStatus && onRetryPreparation ? (
          <AudioPreparationNotice
            status={preparationStatus}
            onRetry={onRetryPreparation}
            onOpenSettings={() => onOpenSettings("companion-audio")}
          />
        ) : null}
        {workspace?.account ? (
          <AccountMenu
            account={workspace.account}
            current={current}
            onNavigate={workspace.open}
            onOpenSettings={() => onOpenSettings()}
            onSignOut={workspace.signOut}
          />
        ) : null}
      </div>
    </header>
  );
}
