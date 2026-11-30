let controlled = Boolean(navigator.serviceWorker?.controller);
let reloading = false;
const registration = "serviceWorker" in navigator
  ? navigator.serviceWorker.register("/service-worker.js", { updateViaCache: "none" }).catch(() => null)
  : Promise.resolve(null);

navigator.serviceWorker?.addEventListener("controllerchange", () => {
  if (controlled && !reloading) { reloading = true; location.reload(); }
  if (!controlled) window.dispatchEvent(new Event("focus"));
  controlled = true;
});

let lastCheck = Date.now();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastCheck > 60_000) {
    lastCheck = Date.now();
    registration.then((value) => value?.update().catch(() => {}));
  }
});
document.addEventListener("pointerdown", () => navigator.storage?.persist?.().catch(() => {}), { once: true });

export function cacheOpenedGifts(urls) {
  if (!urls.length) return;
  registration.then(async (value) => {
    if (!value) return;
    const ready = await navigator.serviceWorker.ready;
    ready.active?.postMessage({ type: "CACHE_OPENED_GIFTS", urls });
  }).catch(() => {});
}
