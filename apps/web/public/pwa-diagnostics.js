const summary = globalThis.document.querySelector("#summary");
const results = globalThis.document.querySelector("#results");
const retry = globalThis.document.querySelector("#retry");
const nextStep = globalThis.document.querySelector("#next-step");
const soundButton = globalThis.document.querySelector("#test-audio");
const soundStatus = globalThis.document.querySelector("#sound-status");
retry.addEventListener("click", () => globalThis.location.reload());
let guidance = "Open HearAlong over HTTPS and run diagnostics again.";

soundButton.addEventListener("click", async () => {
  if (soundButton.getAttribute("aria-disabled") === "true") return;
  soundButton.setAttribute("aria-disabled", "true");
  soundStatus.textContent = "Playing test sound…";
  let context;
  try {
    context = new globalThis.AudioContext();
    await withTimeout(context.resume(), "Starting audio");
    const tone = context.createOscillator();
    const volume = context.createGain();
    const start = context.currentTime;
    tone.frequency.value = 440;
    tone.connect(volume).connect(context.destination);
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.12, start + 0.04);
    volume.gain.linearRampToValueAtTime(0, start + 0.45);
    const finished = new Promise(resolve => tone.addEventListener("ended", resolve, { once: true }));
    tone.start();
    tone.stop(start + 0.46);
    await withTimeout(finished, "Playing the test sound");
    soundStatus.textContent =
      "Test sound finished. If you did not hear it, check your volume and selected audio output.";
  } catch {
    soundStatus.textContent =
      "The browser could not play the test sound. Check that audio is allowed for this site and try again.";
  } finally {
    void context?.close().catch(() => {});
    soundButton.removeAttribute("aria-disabled");
  }
});

async function withTimeout(operation, label) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), 5_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function addResult(label, passed, detail) {
  const item = globalThis.document.createElement("li");
  item.className = passed ? "pass" : "fail";
  item.textContent = `${passed ? "Pass" : "Fail"}: ${label}${detail ? ` — ${detail}` : ""}`;
  results.append(item);
  return passed;
}

try {
  const secure = addResult("Secure browser context", globalThis.isSecureContext, globalThis.location.protocol);
  if (!secure || !navigator.serviceWorker) throw new Error("Service workers are unavailable in this browser context.");
  guidance = "Allow service workers and site storage for HearAlong in this browser, then reload the app.";
  const registration = await withTimeout(
    navigator.serviceWorker.register("/service-worker.js"),
    "Service-worker registration",
  );
  await withTimeout(navigator.serviceWorker.ready, "Service-worker activation");
  if (!navigator.serviceWorker.controller) {
    await Promise.race([
      new Promise(resolve => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true })),
      new Promise(resolve => setTimeout(resolve, 5_000)),
    ]);
  }
  const controlled = addResult(
    "Active service worker controls this page",
    Boolean(navigator.serviceWorker.controller),
    registration.scope,
  );
  guidance = "Close other HearAlong tabs, then reopen the app to activate its current offline shell.";
  const channel = new MessageChannel();
  let cacheName;
  try {
    cacheName = await withTimeout(
      new Promise(resolve => {
        channel.port1.onmessage = event => resolve(event.data);
        navigator.serviceWorker.controller?.postMessage("hearalong-shell-cache", [channel.port2]);
      }),
      "Active HearAlong cache lookup",
    );
  } finally {
    channel.port1.close();
  }
  if (!/^hearalong-shell-v\d+$/.test(cacheName) || !(await caches.has(cacheName)))
    throw new Error("The active HearAlong shell cache is missing. Reopen the application to initialize it.");
  const cache = await caches.open(cacheName);
  const paths = (await cache.keys()).map(request => new URL(request.url).pathname);
  const index = (await (await cache.match("/"))?.text()) ?? "";
  const required = [...index.matchAll(/\b(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1]);
  const assets = addResult(
    "Offline application shell is complete",
    required.some(path => path.endsWith(".js")) &&
      required.some(path => path.endsWith(".css")) &&
      required.every(path => paths.includes(path)),
    `${cacheName}, ${paths.length} cached files`,
  );
  const apiIsolated = addResult(
    "HearAlong shell does not cache API or audio responses",
    !paths.some(path => path === "/api" || path.startsWith("/api/")),
  );
  if (!apiIsolated)
    guidance =
      "Clear site data for HearAlong and reload. This will sign you out. If the check still fails, contact your administrator.";
  else if (!assets)
    guidance = "Reopen HearAlong while connected to your server to download the missing application files.";
  const passed = secure && controlled && assets && apiIsolated;
  summary.textContent = passed ? "PWA diagnostics passed." : "PWA diagnostics found a problem.";
  summary.className = passed ? "pass" : "fail";
  globalThis.document.documentElement.dataset.result = passed ? "pass" : "fail";
} catch (error) {
  summary.textContent = `PWA diagnostics failed: ${error instanceof Error ? error.message : String(error)}`;
  summary.className = "fail";
  globalThis.document.documentElement.dataset.result = "fail";
} finally {
  if (globalThis.document.documentElement.dataset.result === "fail") {
    retry.hidden = false;
    nextStep.textContent = guidance;
    nextStep.hidden = false;
  }
}
