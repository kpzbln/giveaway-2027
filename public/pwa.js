let controlled = Boolean(navigator.serviceWorker?.controller);
let reloading = false;
let reloadPending = false;
let pendingRequests = 0;
let activeRegistration;
let requestedWorker;
let updateTimer;

function applyUpdateWhenReady() {
  const editing = [...document.querySelectorAll("input, textarea")].some(field =>
    field.getClientRects().length > 0 && (field.value || field === document.activeElement));
  if (reloading || pendingRequests || document.hidden || editing ||
      document.body.hasAttribute("data-auth-pending") ||
      document.body.classList.contains("intro-open") ||
      document.querySelector("dialog[open], .is-newly-opened")) return;
  if (reloadPending) {
    reloading = true;
    location.reload();
    return;
  }
  const waiting = activeRegistration?.waiting;
  if (navigator.serviceWorker?.controller && waiting && waiting !== requestedWorker) {
    requestedWorker = waiting;
    waiting.postMessage({ type: "ACTIVATE_UPDATE" });
  }
}

function scheduleUpdate() {
  window.clearTimeout(updateTimer);
  // Let response handlers finish rendering or start their state refresh first.
  updateTimer = window.setTimeout(applyUpdateWhenReady, 0);
}

export function holdUpdates() {
  pendingRequests++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    pendingRequests--;
    scheduleUpdate();
  };
}

const registration = "serviceWorker" in navigator
  ? navigator.serviceWorker.register("/service-worker.js", { updateViaCache: "none" }).catch(() => null)
  : Promise.resolve(null);

registration.then(value => {
  if (!value) return;
  activeRegistration = value;
  const watchInstalling = () => value.installing?.addEventListener("statechange", scheduleUpdate);
  value.addEventListener("updatefound", watchInstalling);
  watchInstalling();
  scheduleUpdate();
});

navigator.serviceWorker?.addEventListener("controllerchange", () => {
  const firstInstall = !controlled;
  if (controlled) reloadPending = true;
  controlled = true;
  if (firstInstall) window.dispatchEvent(new Event("focus"));
  scheduleUpdate();
});

new MutationObserver(scheduleUpdate).observe(document.body, {
  subtree: true, attributes: true, attributeFilter: ["class", "hidden", "open", "data-auth-pending"],
});
for (const type of ["input", "change", "focusout"]) document.addEventListener(type, scheduleUpdate);

let lastCheck = Date.now();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastCheck > 60_000) {
    lastCheck = Date.now();
    registration.then((value) => value?.update().catch(() => {}));
  }
  scheduleUpdate();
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
