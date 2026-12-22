export const actions: Readonly<
  Record<
    | "accountMenu"
    | "account"
    | "settings"
    | "activity"
    | "signOut"
    | "skip"
    | "playback"
    | "browse"
    | "join"
    | "stop"
    | "cancelJoin"
    | "refresh"
    | "refreshing",
    string
  >
>;
export const errors: Readonly<Record<"signOut" | "library" | "wiki", string>>;
export function counted(value: number, unit: "title" | "episode" | "season" | "guide"): string;
export function loadedTitles(value: number, more: boolean): string;
export function notificationLabel(count: number): string;
