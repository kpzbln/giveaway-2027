import { cacheOpenedGifts, holdUpdates } from "./pwa.js";

const loginView = document.querySelector("#login-view");
const sealedView = document.querySelector("#sealed-view");
const appView = document.querySelector("#app-view");
const welcomeOverlay = document.querySelector("#welcome-overlay");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const choiceDialog = document.querySelector("#choice-dialog");
const giftGrid = document.querySelector("#gift-grid");
const choiceError = document.querySelector("#choice-error");
const rouletteNumber = document.querySelector("#roulette-number");
const spinChoice = document.querySelector("#spin-choice");
const confirmChoice = document.querySelector("#confirm-choice");
let state;
let activeSlot;
let selectedGiftNumber = null;
let spinning = false;
let spinTimer = null;
let spinFinishTimer = null;
let choosing = false;
let revealPulseNumber = null;
let showingPreseason = false;
let renderedGiftState = null;
let redeeming = false;
let visitPending = true;

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const response = await request("/api/login", {
    method: "POST",
    body: {
      role: "recipient",
      password: document.querySelector("#login-password").value,
    },
  });
  if (!response.ok) {
    loginError.textContent = response.data.error || "Не удалось войти";
    loginError.hidden = false;
    return;
  }
  await loadState();
});
document.querySelector("#welcome-enter").addEventListener("click", () => {
  const key = welcomeStorageKey();
  if (key) {
    try {
      localStorage.setItem(key, "closed");
    } catch {
      /* storage may be unavailable */
    }
  }
  welcomeOverlay.hidden = true;
  document.body.classList.remove("intro-open");
  appView.hidden = false;
  render();
});
document.querySelector("#redeem-code").addEventListener("input", (event) => {
  event.target.value = event.target.value.replace(/\D/g, "").slice(0, 6);
});
document
  .querySelector("#redeem-form")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (redeeming) return;
    redeeming = true;
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    const message = document.querySelector("#redeem-message");
    const response = await request("/api/redeem", {
      method: "POST",
      body: { code: document.querySelector("#redeem-code").value },
    });
    redeeming = false;
    button.disabled = false;
    if (!response.ok) {
      message.textContent = response.data.error || "Не удалось открыть код";
      message.className = "message error";
      message.hidden = false;
      return;
    }
    message.hidden = true;
    document.querySelector("#redeem-code").value = "";
    revealPulseNumber = response.data.gift?.number || null;
    await loadState();
  });
document.querySelector("#current-action").addEventListener("click", () => {
  const slot = currentAvailableSlot();
  if (slot) openChoice(slot.slot_date);
});
document
  .querySelector("#choice-form")
  .addEventListener("submit", async (event) => {
    event.preventDefault();
    if (spinning || choosing || !activeSlot || selectedGiftNumber === null)
      return;
    await choose({ slotDate: activeSlot, giftNumber: selectedGiftNumber });
  });
document
  .querySelector("#choice-dialog .dialog-close")
  .addEventListener("click", () => choiceDialog.close());
spinChoice.addEventListener("click", spinRoulette);
choiceDialog.addEventListener("close", () => {
  if (spinTimer) window.clearInterval(spinTimer);
  if (spinFinishTimer) window.clearTimeout(spinFinishTimer);
  spinTimer = null;
  spinFinishTimer = null;
  spinning = false;
  choiceDialog.classList.remove("is-spinning");
  updateChoiceControls();
  document.body.classList.remove("modal-open");
});

async function loadState() {
  const response = await request("/api/state");
  if (!response.ok) {
    if (response.status !== 401 && state) return;
    visitPending = true;
    document.body.removeAttribute("data-auth-pending");
    loginView.hidden = false;
    sealedView.hidden = true;
    appView.hidden = true;
    welcomeOverlay.hidden = true;
    document.body.classList.remove("intro-open");
    if (response.status !== 401) {
      loginError.textContent = response.data.error;
      loginError.hidden = false;
    }
    return;
  }
  state = response.data;
  state.offline = response.offline;
  if (!state.offline) recordVisit();
  cacheOpenedGifts(state.gifts.filter((gift) => gift.redeemed && gift.image).map((gift) => gift.image));
  state.clientReceivedAt = Date.now();
  document.body.removeAttribute("data-auth-pending");
  showingPreseason = isBeforeSeasonStart();
  document.title = "2027";
  loginView.hidden = true;
  sealedView.hidden = !showingPreseason;
  appView.hidden = showingPreseason;
  if (showingPreseason) renderSealed();
  else {
    render();
    showWelcomeIfNeeded();
  }
}

async function recordVisit() {
  if (!visitPending) return;
  visitPending = false;
  const response = await request("/api/visit", { method: "POST" });
  if (!response.ok) visitPending = true;
}

function renderSealed() {
  const firstOpen = Date.parse(state.slots[0]?.opens_at || "");
  document.querySelector("#sealed-countdown").textContent =
    `Откроется через ${formatCountdown(Math.max(0, firstOpen - currentServerMs()))}`;
}

function isBeforeSeasonStart() {
  return currentServerMs() < Date.parse(state?.slots[0]?.opens_at || "");
}

function render() {
  document.querySelector("#offline-notice").hidden = !state.offline;
  document.querySelectorAll("#redeem-form input, #redeem-form button").forEach((element) => { element.disabled = state.offline; });
  const selected = state.gifts.filter((gift) => gift.selected).length;
  const redeemed = state.gifts.filter((gift) => gift.redeemed).length;
  const available = state.slots.filter(
    (slot) => slot.state === "available",
  ).length;
  document.querySelector("#selected-count").textContent = selected;
  document.querySelector("#redeemed-count").textContent = redeemed;
  document.querySelector("#available-count").textContent = available;
  renderCurrentPrize();
  renderSelectedGifts();
}

function renderCurrentPrize() {
  if (!state) return;
  const title = document.querySelector("#current-title");
  const text = document.querySelector("#current-text");
  const eyebrow = document.querySelector("#current-eyebrow");
  const countdown = document.querySelector("#current-countdown");
  const action = document.querySelector("#current-action");
  const number = document.querySelector("#current-number");
  const now = currentServerMs();
  action.disabled = state.offline;
  const firstSlot = state.slots[0];
  const firstOpen = firstSlot ? Date.parse(firstSlot.opens_at) : now;
  const available = state.slots
    .filter((slot) => slot.state === "available")
    .sort((a, b) => a.slot_date.localeCompare(b.slot_date));
  const locked = state.slots
    .filter((slot) => slot.state === "locked")
    .sort((a, b) => a.slot_date.localeCompare(b.slot_date));
  action.hidden = true;
  countdown.hidden = true;
  action.textContent = "Выбрать подарок";
  number.hidden = false;

  if (now < firstOpen) {
    eyebrow.textContent = "До старта осталось";
    title.textContent = "Подарки уже упакованы";
    text.textContent =
      "Первый номер откроется 1 декабря в полночь. До встречи у ёлки.";
    countdown.hidden = false;
    countdown.textContent = formatCountdown(firstOpen - now);
    number.hidden = true;
    return;
  }
  if (available.length) {
    const slot = available[0];
    eyebrow.textContent =
      available.length > 1
        ? "Самый ранний свободный выбор"
        : "Сегодняшний выбор";
    title.textContent = `Подарок №${dayFromSlot(slot)}`;
    text.textContent =
      available.length > 1
        ? `Твой подарок за ${formatDate(slot.slot_date)}. Осталось доступных выборов: ${available.length}.`
        : `Твой подарок за ${formatDate(slot.slot_date)}.`;
    action.hidden = false;
    number.textContent = String(dayFromSlot(slot)).padStart(2, "0");
    return;
  }
  if (locked.length) {
    const slot = locked[0];
    eyebrow.textContent = "Следующий сюрприз";
    title.textContent = `Подарок №${dayFromSlot(slot)}`;
    text.textContent = `Следующий подарок станет доступен ${formatDate(slot.slot_date)} в 00:00.`;
    countdown.hidden = false;
    countdown.textContent = formatCountdown(
      Math.max(0, Date.parse(slot.opens_at) - now),
    );
    number.textContent = String(dayFromSlot(slot)).padStart(2, "0");
    return;
  }
  eyebrow.textContent = "Декабрь завершён";
  title.textContent = "Все сюрпризы уже нашли тебя";
  text.textContent =
    "Здесь больше нечего выбирать — остаётся только наслаждаться декабрьскими подарками.";
  number.textContent = "✦";
}

function renderSelectedGifts() {
  const signature = JSON.stringify([state.gifts, state.slots]);
  if (renderedGiftState === signature && !revealPulseNumber) return;
  renderedGiftState = signature;
  const selectedSlots = state.slots
    .filter((slot) => slot.state === "selected" || slot.state === "redeemed")
    .sort((a, b) => b.slot_date.localeCompare(a.slot_date));
  const root = document.querySelector("#selected-gifts");
  document.querySelector("#gifts-caption").textContent = selectedSlots.length
    ? `${selectedSlots.length} из 31`
    : "Пока пусто";
  if (!selectedSlots.length) {
    root.innerHTML =
      '<div class="empty-state"><span class="empty-spark" aria-hidden="true">✦</span><strong>Твои выбранные подарки появятся здесь</strong><p>Каждый день выбирай номер, а когда подарок окажется у тебя — открывай его кодом.</p></div>';
    return;
  }
  root.innerHTML = selectedSlots
    .map((slot) => {
      const gift = state.gifts.find((item) => item.number === slot.gift_number);
      if (!gift) return "";
      const redeemed = slot.state === "redeemed";
      const clue = gift.clueText;
      const body = redeemed
        ? `<div class="revealed-gift-content"><div class="revealed-gift-image"><img src="${escapeHtml(gift.image || "")}" alt="${escapeHtml(gift.title || `Подарок №${gift.number}`)}" loading="lazy" decoding="async" /></div><div><h3>${escapeHtml(gift.title || `Подарок №${gift.number}`)}</h3><p>${escapeHtml(gift.details || "Подарок уже открыт — самое время его распаковать.")}</p><p class="gift-clue"><b>Твоя подсказка:</b> ${escapeHtml(clue)}</p></div></div>`
        : `<div class="pending-gift-content"><span class="pending-lock" aria-hidden="true">✦</span><div><strong>Подсказка ждёт своего подарка</strong><p>${escapeHtml(clue)}</p><span class="muted">Введи код, когда получишь подарок.</span></div></div>`;
      const cardClass = `selected-gift-card ${redeemed ? "is-revealed" : "is-pending"}${revealPulseNumber === gift.number ? " is-newly-opened" : ""}`;
      return `<article class="${cardClass}" data-gift-card="${gift.number}"><div class="selected-gift-meta"><span class="selected-number">${String(gift.number).padStart(2, "0")}</span><div><strong>${redeemed ? "Подарок открыт" : "Подарок выбран"}</strong><span>${formatDate(slot.slot_date)}</span></div><span class="gift-state">${redeemed ? "открыт" : "ждёт кода"}</span></div>${body}</article>`;
    })
    .join("");
  if (revealPulseNumber) {
    const card = root.querySelector(`[data-gift-card="${revealPulseNumber}"]`);
    if (card)
      window.setTimeout(() => card.classList.remove("is-newly-opened"), 1800);
    revealPulseNumber = null;
  }
}

function currentAvailableSlot() {
  return state?.slots
    .filter((slot) => slot.state === "available")
    .sort((a, b) => a.slot_date.localeCompare(b.slot_date))[0];
}

function openChoice(slotDate) {
  if (choiceDialog.open || choosing || state.offline) return;
  activeSlot = slotDate;
  choiceError.hidden = true;
  selectedGiftNumber = null;
  renderChoiceGrid();
  document.querySelector("#choice-title").textContent =
    `Выбор за ${formatDate(slotDate)}`;
  updateChoiceControls();
  choiceDialog.showModal();
  document.body.classList.add("modal-open");
  spinRoulette();
}

function renderChoiceGrid() {
  giftGrid.innerHTML = state.gifts
    .map((gift) => {
      const unavailable = gift.selected;
      const selected = gift.number === selectedGiftNumber;
      const classes = [
        "choice-gift",
        selected ? "is-selected" : "",
        unavailable ? "is-unavailable" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<button type="button" class="${classes}" data-gift-number="${gift.number}"${unavailable ? " disabled" : ""}><strong>${String(gift.number).padStart(2, "0")}</strong>${unavailable ? "<small>занят</small>" : ""}</button>`;
    })
    .join("");
  giftGrid.querySelectorAll("[data-gift-number]").forEach((button) =>
    button.addEventListener("click", () => {
      if (button.disabled || spinning || choosing) return;
      selectGiftNumber(Number(button.dataset.giftNumber));
    }),
  );
  updateRouletteNumber();
}

function selectGiftNumber(number) {
  if (state.gifts.find((gift) => gift.number === number)?.selected) return;
  selectedGiftNumber = number;
  giftGrid
    .querySelectorAll(".choice-gift")
    .forEach((item) =>
      item.classList.toggle(
        "is-selected",
        Number(item.dataset.giftNumber) === number,
      ),
    );
  updateRouletteNumber();
  updateChoiceControls();
}

function updateChoiceControls() {
  const busy = spinning || choosing;
  spinChoice.disabled = busy;
  confirmChoice.disabled = busy || selectedGiftNumber === null;
  giftGrid.querySelectorAll("[data-gift-number]").forEach((button) => {
    button.disabled =
      busy ||
      state.gifts.some(
        (gift) =>
          gift.number === Number(button.dataset.giftNumber) && gift.selected,
      );
  });
}

function updateRouletteNumber() {
  rouletteNumber.textContent = selectedGiftNumber
    ? String(selectedGiftNumber).padStart(2, "0")
    : "—";
}

function spinRoulette() {
  if (spinning || choosing || !choiceDialog.open) return;
  const free = state.gifts
    .filter((gift) => !gift.selected)
    .map((gift) => gift.number);
  if (!free.length) return;
  spinning = true;
  selectedGiftNumber = null;
  giftGrid
    .querySelectorAll(".choice-gift")
    .forEach((item) => item.classList.remove("is-selected"));
  choiceDialog.classList.add("is-spinning");
  updateChoiceControls();
  rouletteNumber.textContent = String(
    free[Math.floor(Math.random() * free.length)],
  ).padStart(2, "0");
  spinTimer = window.setInterval(() => {
    const candidate = free[Math.floor(Math.random() * free.length)];
    rouletteNumber.textContent = String(candidate).padStart(2, "0");
  }, 35);
  spinFinishTimer = window.setTimeout(() => {
    window.clearInterval(spinTimer);
    spinTimer = null;
    spinFinishTimer = null;
    spinning = false;
    choiceDialog.classList.remove("is-spinning");
    selectGiftNumber(free[Math.floor(Math.random() * free.length)]);
  }, 350);
}

async function choose(body) {
  if (choosing || spinning) return;
  choosing = true;
  updateChoiceControls();
  try {
    const response = await request("/api/select", { method: "POST", body });
    if (!response.ok) {
      choiceError.textContent =
        response.data.error || "Не удалось сохранить выбор";
      choiceError.hidden = false;
      return;
    }
    choiceDialog.close();
    await loadState();
  } catch {
    choiceError.textContent = "Не удалось сохранить выбор. Попробуй ещё раз.";
    choiceError.hidden = false;
  } finally {
    choosing = false;
    updateChoiceControls();
  }
}

function showWelcomeIfNeeded() {
  if (!state || currentServerMs() < Date.parse(state.slots[0]?.opens_at || ""))
    return;
  const key = welcomeStorageKey();
  if (!key) {
    welcomeOverlay.hidden = true;
    return;
  }
  try {
    if (localStorage.getItem(key)) {
      welcomeOverlay.hidden = true;
      return;
    }
  } catch {
    /* storage may be unavailable */
  }
  appView.hidden = true;
  welcomeOverlay.hidden = false;
  document.body.classList.add("intro-open");
}

async function request(url, options = {}) {
  const releaseUpdate = holdUpdates();
  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers: options.body ? { "Content-Type": "application/json" } : {},
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await response.json();
    return { ok: response.ok, status: response.status, offline: response.headers.get("X-Giveaway-Offline") === "1", data };
  } catch {
    return { ok: false, status: 0, data: { error: "Не удалось связаться с сервером. Проверь подключение и попробуй ещё раз." } };
  } finally {
    releaseUpdate();
  }
}

function welcomeStorageKey() {
  return state ? `giveaway-welcome-${state.season.year}` : null;
}
function currentServerMs() {
  return Date.parse(state.serverNow) + (Date.now() - state.clientReceivedAt);
}
function dayFromSlot(slot) {
  return Number(slot.slot_date.slice(-2));
}
function formatCountdown(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${days ? `${days} д ` : ""}${String(hours).padStart(2, "0")} ч ${String(minutes).padStart(2, "0")} мин ${String(seconds).padStart(2, "0")} сек`;
}
function formatDate(value) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
  }).format(new Date(`${value}T12:00:00`));
}
function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[char],
  );
}

loadState();
window.setInterval(() => {
  if (!state) return;
  if (showingPreseason && isBeforeSeasonStart()) renderSealed();
  else if (showingPreseason) loadState();
  else if (!appView.hidden) renderCurrentPrize();
}, 1000);
window.addEventListener("focus", () => loadState());
window.addEventListener("online", () => loadState());
window.addEventListener("offline", () => loadState());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    visitPending = true;
    loadState();
  }
});
window.setInterval(() => {
  if (!document.hidden && !appView.hidden && !choiceDialog.open) loadState();
}, 15000);
