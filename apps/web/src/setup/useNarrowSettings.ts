import { useSyncExternalStore } from "react";

const query = "(max-width: 42rem)";
const media = () => window.matchMedia?.(query);
const wideMedia = () => window.matchMedia?.("(max-width: 56rem)");

function responsiveLayout(matchMedia: typeof media) {
  return {
    matches: () => matchMedia()?.matches ?? false,
    subscribe(notify: () => void) {
      const match = matchMedia();
      match?.addEventListener("change", notify);
      return () => match?.removeEventListener("change", notify);
    },
  };
}

const settingsLayout = responsiveLayout(media);
const wideTableLayout = responsiveLayout(wideMedia);

export function useNarrowSettings(wideTable = false) {
  const layout = wideTable ? wideTableLayout : settingsLayout;
  return useSyncExternalStore(layout.subscribe, layout.matches);
}
