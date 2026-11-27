const login = document.querySelector("#admin-login");
const app = document.querySelector("#admin-app");
let overview;

document.querySelector("#admin-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await request("/api/login", { method: "POST", body: { role: "admin", password: document.querySelector("#admin-password").value } });
  if (!response.ok) { const error = document.querySelector("#admin-error"); error.textContent = response.data.error || "Неверный пароль"; error.hidden = false; return; }
  await load();
});
document.querySelector("#admin-logout").addEventListener("click", async () => { await request("/api/logout", { method: "POST" }); location.reload(); });
document.querySelector("#print-codes").addEventListener("click", () => window.print());
document.querySelector("#generate-codes").addEventListener("click", () => generateCodes());

async function generateCodes() {
  const response = await request("/api/admin/generate-codes", { method: "POST", body: {} });
  showMessage(response.ok ? (response.data.codes.length ? `Создано кодов: ${response.data.codes.length}. Сохрани лист до закрытия страницы.` : "Новых кодов нет.") : (response.data.error || "Не удалось создать коды"), response.ok);
  if (response.ok && response.data.codes.length) {
    document.querySelector("#code-sheet").textContent = response.data.codes.map((item) => `${item.type === "main" ? "Главный подарок" : `Подарок №${item.number}`}\t${formatCode(item.code)}`).join("\n");
    document.querySelector("#code-sheet").hidden = false;
    document.querySelector("#print-codes").hidden = false;
  }
  await load();
}

async function load() {
  const response = await request("/api/admin/overview");
  if (!response.ok) { login.hidden = false; app.hidden = true; return; }
  login.hidden = true;
  app.hidden = false;
  overview = response.data;
  const selected = overview.gifts.filter((gift) => gift.selection_id).length;
  const redeemed = overview.gifts.filter((gift) => gift.activated).length;
  document.querySelector("#admin-summary").textContent = `Выбрано ${selected} · открыто ${redeemed}`;
  renderSelected();
  renderInventory();
}

function renderSelected() {
  const selected = overview.gifts.filter((gift) => gift.selection_id);
  const root = document.querySelector("#selected-gifts");
  if (!selected.length) { root.innerHTML = '<p class="empty-state">Пока никто ничего не выбрал.</p>'; return; }
  root.innerHTML = selected.map((gift) => {
    const activated = gift.activated;
    return `<article class="selected-gift"><div class="selected-gift-top"><span class="selected-number">${String(gift.number).padStart(2, "0")}</span><div class="selected-copy"><strong>${escapeHtml(gift.title)}</strong><span>Выбран ${formatDate(gift.slot_date)} · ${gift.mode === "random" ? "случайно" : "вручную"}</span></div><span class="activation ${activated ? "is-active" : ""}">${activated ? "Активирован" : "Код не активирован"}</span></div><div class="selected-gift-bottom"><span class="code-value">Код: <b>${escapeHtml(gift.code_value || "ещё не создан")}</b></span><select data-status-id="${gift.selection_id}" aria-label="Статус передачи подарка №${gift.number}"><option value="pending" ${gift.delivery_status === "pending" ? "selected" : ""}>Выбран</option><option value="packed" ${gift.delivery_status === "packed" ? "selected" : ""}>Собран</option><option value="delivered" ${gift.delivery_status === "delivered" ? "selected" : ""}>Передан</option></select></div></article>`;
  }).join("");
  document.querySelectorAll("[data-status-id]").forEach((select) => select.addEventListener("change", async () => { await request(`/api/admin/selections/${select.dataset.statusId}/status`, { method: "POST", body: { status: select.value } }); await load(); }));
}

function renderInventory() {
  document.querySelector("#admin-gifts").innerHTML = overview.gifts.map((gift) => `<tr><td>${gift.number}</td><td><strong>${escapeHtml(gift.title)}</strong><small>${escapeHtml(gift.details || "")}</small></td><td>${gift.selection_id ? (gift.activated ? "Открыт пользователем" : "Выбран пользователем") : "Свободен"}</td><td>${escapeHtml(gift.code_value || "Не создан")}</td></tr>`).join("");
}

function showMessage(text, success) { const message = document.querySelector("#admin-message"); message.textContent = text; message.className = `message ${success ? "success" : "error"}`; message.hidden = false; }
async function request(url, options = {}) { const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined }); let data = {}; try { data = await response.json(); } catch {} return { ok: response.ok, data }; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
function formatCode(value) { return String(value).replace(/(\d{3})(\d{3})$/, "$1 $2"); }
function formatDate(value) { return value ? new Date(`${value}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }) : ""; }
load();
window.addEventListener("focus", () => load());
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
window.setInterval(() => { if (!document.hidden && !app.hidden) load(); }, 10000);
