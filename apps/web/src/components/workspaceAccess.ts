import { useEffect } from "react";
import { setupAction, type SetupAction, type SetupStatus, type SetupStep } from "@hearalong/shared";
import type { Route } from "../setup/settingsNavigation.js";
import { actions } from "../messages.js";

const setupTab: Record<SetupAction, SetupStep> = {
  owner: "security",
  connection: "emby",
  access: "access",
  folders: "media",
  "audio-sources": "companion-audio",
  finish: "review",
};

export function workspaceAccess(status: SetupStatus, selected: string) {
  const { account } = status;
  const isListener = account?.role === "listener";
  const server = status.mediaServers?.find(item => item.id === selected);
  const needsServerSetup = selected !== "default" && account?.role === "admin" && server?.ready === false;
  const configured = !status.locked && status.mode === "ready";
  const action = setupAction(status, selected);
  return {
    isListener,
    canBrowse: !isListener || account.canBrowse === true,
    listenerId: isListener ? account.id : undefined,
    needsServerSetup,
    initialTab: action ? setupTab[action] : status.currentStep,
    ready: configured && !needsServerSetup,
  };
}

export function usePageTitle(view: Route["view"]) {
  useEffect(() => {
    document.title = (view === "settings" ? "Settings" : actions[view]) + " · HearAlong";
    return () => {
      document.title = "HearAlong";
    };
  }, [view]);
}
