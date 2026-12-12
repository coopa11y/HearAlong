export async function registerServiceWorker(workers: Pick<ServiceWorkerContainer, "register">): Promise<boolean> {
  try {
    const registration = await workers.register("/service-worker.js", { updateViaCache: "none" });
    if (!registration) return false;
    await registration.update();
    return true;
  } catch {
    // Offline install and updates are optional; do not block online playback.
    return false;
  }
}
