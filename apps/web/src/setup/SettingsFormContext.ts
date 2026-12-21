import { createContext } from "react";

// Lets configuration forms clear sensitive fields when their section is hidden.
export const SettingsFormContext = createContext<{ active: boolean; workerPending?: boolean } | null>(null);
