import { lazy, type ComponentType } from "react";
import { UnavailablePage } from "./DeferredPage.js";

// A missing chunk after an update must not unmount the player or force a reload.
export function lazyPage<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  return lazy(() =>
    load().then(
      component => ({ default: component }),
      () => ({ default: UnavailablePage }),
    ),
  );
}
