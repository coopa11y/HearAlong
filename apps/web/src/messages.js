// Interface copy only. Media languages come from the selected provider and listener.
export const actions = {
  accountMenu: "Account and settings",
  account: "My account",
  settings: "Admin settings",
  activity: "Server activity",
  signOut: "Sign out",
  skip: "Skip to main content",
  playback: "Now playing",
  browse: "Browse",
  join: "Join companion audio",
  stop: "Stop headphone audio",
  cancelJoin: "Cancel connecting headphones",
  refresh: "Refresh library",
  refreshing: "Refreshing library…",
};
export const errors = {
  signOut: "HearAlong could not sign out.",
  library: "Couldn’t load library results.",
  wiki: "Search is unavailable. You can still browse the guides below.",
};
const units = {
  title: { one: "title", other: "titles" },
  episode: { one: "episode", other: "episodes" },
  season: { one: "season", other: "seasons" },
  guide: { one: "guide", other: "guides" },
};
const locale = globalThis.document?.documentElement.lang || "en";
const plural = new Intl.PluralRules(locale);
const number = new Intl.NumberFormat(locale);

export function counted(value, unit) {
  const forms = units[unit];
  return `${number.format(value)} ${forms[plural.select(value)] ?? forms.other}`;
}

export function loadedTitles(value, more) {
  const label = plural.select(value) === "one" ? "title" : "titles";
  return `Loaded ${number.format(value)} more ${label}.${more ? "" : " All results are shown."}`;
}

export function notificationLabel(count) {
  if (!count) return "Notifications";
  return `Notifications, ${number.format(count)} ${plural.select(count) === "one" ? "needs" : "need"} attention`;
}
