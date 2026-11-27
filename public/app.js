const loginView = document.querySelector("#login-view");
const appView = document.querySelector("#app-view");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const choiceDialog = document.querySelector("#choice-dialog");
const giftGrid = document.querySelector("#gift-grid");
const choiceClue = document.querySelector("#choice-clue");
const choiceError = document.querySelector("#choice-error");
const giftDialog = document.querySelector("#gift-dialog");
const giftDialogClose = document.querySelector("#gift-dialog-close");
const giftDialogCloseAction = document.querySelector("#gift-dialog-close-action");
const giftDialogEyebrow = document.querySelector("#gift-dialog-eyebrow");
const giftDialogTitle = document.querySelector("#gift-dialog-title");
const giftDialogDescription = document.querySelector("#gift-dialog-description");
const giftDialogImageWrap = document.querySelector("#gift-dialog-image-wrap");
const giftDialogImage = document.querySelector("#gift-dialog-image");
let state;
let activeSlot;
let selectedGiftNumber = null;

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const response = await request("/api/login", { method: "POST", body: { role: "recipient", password: document.querySelector("#login-password").value } });
  if (!response.ok) { loginError.textContent = response.data.error || "Не удалось войти"; loginError.hidden = false; return; }
  await loadState();
});
document.querySelector("#logout-button").addEventListener("click", async () => { await request("/api/logout", { method: "POST" }); location.reload(); });
document.querySelector("#redeem-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = document.querySelector("#redeem-message");
  const response = await request("/api/redeem", { method: "POST", body: { code: document.querySelector("#redeem-code").value } });
  message.textContent = response.ok ? "Подарок открыт." : (response.data.error || "Не удалось открыть код");
  message.className = `message ${response.ok ? "success" : "error"}`;
  message.hidden = false;
  if (response.ok) {
    document.querySelector("#redeem-code").value = "";
    openGiftDialog(response.data.gift || response.data.mainGift, "revealed");
    await loadState();
  }
});
document.querySelector("#confirm-choice").addEventListener("click", async (event) => {
  event.preventDefault();
  if (!activeSlot) return;
  await choose("/api/select", { slotDate: activeSlot, giftNumber: selectedGiftNumber });
});

async function loadState() {
  const response = await request("/api/state");
  if (!response.ok) { loginView.hidden = false; appView.hidden = true; return; }
  state = response.data;
  state.clientReceivedAt = Date.now();
  loginView.hidden = true;
  appView.hidden = false;
  render();
}

function render() {
  const selected = state.gifts.filter((gift) => gift.selected).length;
  const redeemed = state.gifts.filter((gift) => gift.redeemed).length;
  const available = state.slots.filter((slot) => slot.state === "available").length;
  document.querySelector("#selected-count").textContent = selected;
  document.querySelector("#redeemed-count").textContent = redeemed;
  document.querySelector("#available-count").textContent = available;
  document.querySelector("#season-label").textContent = `${state.season.year} год`;
  renderCountdown();
  document.querySelector("#slots").innerHTML = state.slots.map(slotMarkup).join("");
  document.querySelectorAll("[data-select-slot]").forEach((button) => button.addEventListener("click", () => openChoice(button.dataset.selectSlot)));
  document.querySelectorAll("[data-open-slot]").forEach((button) => button.addEventListener("click", () => openSlot(button.dataset.openSlot)));
  const main = state.mainGift;
  document.querySelector("#main-state").textContent = main.state === "redeemed" ? "Открыт" : main.state === "available" ? "Код можно ввести" : "Закрыт до 1 января";
  document.querySelector("#main-text").textContent = main.state === "locked" ? "Главный сюрприз ждёт отдельного кода после полуночи." : main.state === "available" ? "Введи код из главного подарка выше." : "Главный подарок уже открыт.";
  const opened = state.gifts.filter((gift) => gift.redeemed);
  document.querySelector("#history-section").hidden = !opened.length;
  document.querySelector("#history-count").textContent = `${opened.length} из 31`;
  document.querySelector("#opened-history").innerHTML = opened.map((gift) => `<button type="button" class="history-item" data-history-gift="${gift.number}"><span class="history-number">${String(gift.number).padStart(2, "0")}</span><span><strong>${escapeHtml(gift.title || `Подарок №${gift.number}`)}</strong><span>${escapeHtml(gift.details || gift.clueTitle)}</span></span></button>`).join("");
  document.querySelectorAll("[data-history-gift]").forEach((button) => button.addEventListener("click", () => openGiftDialog(state.gifts.find((gift) => gift.number === Number(button.dataset.historyGift)), "revealed")));
  const mainOpen = document.querySelector("#main-open");
  mainOpen.hidden = main.state !== "redeemed";
  mainOpen.onclick = () => openGiftDialog(main, "revealed");
  renderPending();
  renderToday();
}

function renderCountdown() {
  const target = state.slots.find((slot) => slot.state === "locked");
  const element = document.querySelector("#next-countdown");
  if (!target) { element.textContent = "Все декабрьские выборы уже доступны или завершены"; return; }
  const currentServerMs = Date.parse(state.serverNow) + (Date.now() - state.clientReceivedAt);
  const remaining = Math.max(0, new Date(target.opens_at).getTime() - currentServerMs);
  const hours = Math.floor(remaining / 3_600_000);
  const minutes = Math.floor((remaining % 3_600_000) / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1_000);
  element.textContent = `Следующий выбор через ${String(hours).padStart(2, "0")} ч ${String(minutes).padStart(2, "0")} мин ${String(seconds).padStart(2, "0")} сек`;
}

function slotMarkup(slot) {
  const date = formatDate(slot.slot_date);
  const day = String(Number(slot.slot_date.slice(-2))).padStart(2, "0");
  if (slot.state === "locked") return `<article class="slot locked"><span class="slot-number">${day}</span><div class="slot-copy"><strong>${date}</strong><span>Откроется в 00:00</span></div><span class="slot-icon">✦</span></article>`;
  if (slot.state === "available") return `<article class="slot available"><span class="slot-number">${day}</span><div class="slot-copy"><strong>${date}</strong><span>Можно выбрать один подарок</span></div><button class="button button-primary" data-select-slot="${slot.slot_date}">Выбрать</button></article>`;
  const status = slot.state === "redeemed" ? `Подарок №${slot.gift_number} открыт` : `Выбран подарок №${slot.gift_number}`;
  return `<button class="slot selected slot-button" type="button" data-open-slot="${slot.slot_date}"><span class="slot-number">${day}</span><div class="slot-copy"><strong>${date}</strong><span>${status}</span></div><span class="slot-check">✓</span></button>`;
}

function renderPending() {
  const pending = state.gifts.filter((gift) => gift.selected && !gift.redeemed);
  document.querySelector("#pending-empty").hidden = pending.length > 0;
  document.querySelector("#pending-count").textContent = `${pending.length}`;
  document.querySelector("#pending-gifts").innerHTML = pending.map((gift) => {
    const slot = state.slots.find((item) => item.gift_number === gift.number);
    return `<button class="pending-gift" type="button" data-pending-gift="${gift.number}"><span class="pending-number">${String(gift.number).padStart(2, "0")}</span><span><strong>${escapeHtml(gift.clueTitle)}</strong><small>${slot ? formatDate(slot.slot_date) : ""} · подарок №${gift.number} · ожидает кода</small></span><span>›</span></button>`;
  }).join("");
  document.querySelectorAll("[data-pending-gift]").forEach((button) => button.addEventListener("click", () => openGiftDialog(state.gifts.find((gift) => gift.number === Number(button.dataset.pendingGift)), "pending")));
}

function renderToday() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: state.season.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(state.serverNow)).map((part) => [part.type, part.value]));
  const todayKey = `${parts.year}-${parts.month}-${parts.day}`;
  const today = state.slots.find((slot) => slot.slot_date === todayKey);
  const title = document.querySelector("#today-title");
  const text = document.querySelector("#today-text");
  const action = document.querySelector("#today-open");
  const name = document.querySelector("#today-gift-name");
  const imageWrap = document.querySelector("#today-image-wrap");
  const image = document.querySelector("#today-image");
  name.hidden = true;
  imageWrap.hidden = true;
  image.removeAttribute("src");
  image.alt = "";
  action.onclick = null;
  if (!today) { title.textContent = "Сегодняшний подарок"; text.textContent = "Сегодня нет слота текущего сезона."; document.querySelector("#today-state").textContent = "Вне сезона"; action.hidden = true; return; }
  const gift = today.gift_number ? state.gifts.find((item) => item.number === today.gift_number) : null;
  document.querySelector("#today-state").textContent = today.state === "redeemed" ? "Получен" : today.state === "selected" ? "Выбран" : today.state === "available" ? "Можно выбрать" : "Закрыт";
  title.textContent = `Подарок за ${formatDate(today.slot_date)}`;
  if (gift) {
    const received = today.state === "redeemed";
    name.hidden = false;
    name.textContent = received ? gift.title : gift.clueTitle;
    text.textContent = received ? gift.details : gift.clueText;
    if (received && gift.image) {
      imageWrap.hidden = false;
      image.src = gift.image;
      image.alt = gift.title;
    }
    action.hidden = false;
    action.textContent = received ? "Посмотреть подарок" : "Посмотреть выбор";
    action.onclick = () => openGiftDialog(gift, received ? "revealed" : "pending");
  } else {
    text.textContent = today.state === "available" ? "Выбери один подарок на сегодня." : "Сегодняшний выбор откроется в 00:00.";
    action.hidden = today.state !== "available";
    action.textContent = "Выбрать сегодняшний подарок";
    action.onclick = () => openChoice(today.slot_date);
  }
}

function openSlot(slotDate) {
  const slot = state.slots.find((item) => item.slot_date === slotDate);
  const gift = state.gifts.find((item) => item.number === slot?.gift_number);
  if (gift) openGiftDialog(gift, slot.state === "redeemed" ? "revealed" : "pending");
}

function openGiftDialog(gift, mode) {
  if (!gift) return;
  const revealed = mode === "revealed" || gift.redeemed;
  giftDialogEyebrow.textContent = revealed ? "Подарок открыт" : "Подарок выбран";
  giftDialogTitle.textContent = revealed ? (gift.title || `Подарок №${gift.number}`) : `Подарок №${gift.number}`;
  giftDialogDescription.textContent = revealed ? (gift.details || "Подарок уже открыт.") : `${gift.clueTitle}. ${gift.clueText}`;
  giftDialogImageWrap.hidden = !revealed || !gift.image;
  giftDialogImage.removeAttribute("src");
  giftDialogImage.alt = "";
  if (revealed && gift.image) { giftDialogImage.src = gift.image; giftDialogImage.alt = gift.title || `Подарок №${gift.number}`; }
  giftDialog.showModal();
}

function openChoice(slotDate) {
  activeSlot = slotDate;
  choiceError.hidden = true;
  const availableGifts = state.gifts.filter((gift) => !gift.selected);
  selectedGiftNumber = availableGifts[0]?.number ?? null;
  giftGrid.innerHTML = availableGifts.map((gift) => `<button type="button" class="choice-gift ${gift.number === selectedGiftNumber ? "is-selected" : ""}" data-gift-number="${gift.number}"><strong>${String(gift.number).padStart(2, "0")}</strong><span>${escapeHtml(gift.clueTitle)}</span></button>`).join("");
  giftGrid.querySelectorAll("[data-gift-number]").forEach((button) => button.addEventListener("click", () => { selectedGiftNumber = Number(button.dataset.giftNumber); giftGrid.querySelectorAll(".choice-gift").forEach((item) => item.classList.toggle("is-selected", item === button)); updateClue(); }));
  updateClue();
  choiceDialog.showModal();
}

function updateClue() {
  const gift = state.gifts.find((item) => item.number === selectedGiftNumber);
  choiceClue.textContent = gift ? `${gift.clueTitle}. ${gift.clueText}` : "";
}

async function choose(url, body) {
  const response = await request(url, { method: "POST", body });
  if (!response.ok) { choiceError.textContent = response.data.error || "Не удалось сохранить выбор"; choiceError.hidden = false; return; }
  choiceDialog.close();
  await loadState();
}

giftDialogClose.addEventListener("click", () => giftDialog.close());
giftDialogCloseAction.addEventListener("click", () => giftDialog.close());

async function request(url, options = {}) {
  const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined });
  let data = {};
  try { data = await response.json(); } catch { /* empty response */ }
  return { ok: response.ok, data };
}

function formatDate(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" }).format(new Date(`${value}T12:00:00`));
  return new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }

loadState();
window.setInterval(() => { if (state) renderCountdown(); }, 1000);
window.addEventListener("focus", () => loadState());
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadState(); });
window.setInterval(() => { if (!document.hidden && !appView.hidden && !choiceDialog.open && !giftDialog.open) loadState(); }, 15000);
