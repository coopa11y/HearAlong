import markers from "./track-markers.json" with { type: "json" };

const description = new RegExp(markers.descriptionPattern, "u");

/** Narration alone does not identify a described soundtrack. */
export function isDescribedTrack(title: string, explicitlyDescribed = false): boolean {
  return explicitlyDescribed || description.test(title.toLowerCase());
}
