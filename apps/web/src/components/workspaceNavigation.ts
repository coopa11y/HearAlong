import { createContext } from "react";
import type { ActivityNotification, SignedInAccount } from "@hearalong/shared";
import type { useNotifications } from "../activity/useNotifications.js";
import type { ExtraView } from "../setup/settingsNavigation.js";

export const WorkspaceNavigation = createContext<{
  isAdmin: boolean;
  account: SignedInAccount | undefined;
  open: (view: ExtraView) => void;
  signOut: () => Promise<void>;
  openActivity: (notification: ActivityNotification) => void;
  notifications: ReturnType<typeof useNotifications>;
} | null>(null);
