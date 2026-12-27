import type { ComponentProps } from "react";
import { writeRoute } from "../setup/settingsNavigation.js";

type Props = Omit<ComponentProps<"a">, "href" | "onClick"> & {
  route: Parameters<typeof writeRoute>[1];
  onNavigate: () => void;
};

/** Keep the mounted player for ordinary navigation, preserve native new-tab actions. */
export function RouteLink({ route, onNavigate, ...props }: Props) {
  return (
    <a
      {...props}
      href={writeRoute(new URL(location.href), route).href}
      onClick={event => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        event.preventDefault();
        onNavigate();
      }}
    />
  );
}
