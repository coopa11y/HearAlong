import { parseMinimumConfidence, parsePreparationTrack } from "./audio-source-config.js";
import type { SetupStore } from "./store.js";

export async function savePreparationPreferences(
  store: SetupStore,
  body: Record<string, unknown>,
  guard: () => void,
): Promise<void> {
  const minimumConfidence = parseMinimumConfidence(body.minimumConfidence);
  const preparationTrack = parsePreparationTrack(body.preparationTrack);
  if (!preparationTrack) throw new Error("Choose a track for companion preparation.");
  await store.update(({ configuration }) => {
    configuration.companionAudio = { ...configuration.companionAudio, minimumConfidence, preparationTrack };
  }, guard);
  store.applyRuntime();
  await store.reconcileWorkerPolicy();
}
