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
let resetting = false;
document.querySelector("#admin-reset-progress").addEventListener("click", async (event) => {
  if (resetting || !window.confirm("Удалить все выборы и активации подарков? Это действие нельзя отменить.")) return;
  resetting = true;
  const button = event.currentTarget;
  const message = document.querySelector("#admin-reset-message");
  button.disabled = true;
  message.hidden = true;
  const response = await request("/api/admin/reset-progress", { method: "POST", body: { confirm: true } });
  resetting = false;
  button.disabled = false;
  message.className = response.ok ? "muted" : "error";
  message.textContent = response.ok ? "Прогресс сброшен. Все подарки снова свободны." : response.data.error || "Не удалось сбросить прогресс.";
  message.hidden = false;
  if (response.ok) await load();
});
async function load() {
  const response = await request("/api/admin/overview");
  if (!response.ok && response.status !== 401 && response.status !== 403 && overview) return;
  if (!response.ok) { document.body.removeAttribute("data-auth-pending"); login.hidden = false; app.hidden = true; return; }
  document.body.removeAttribute("data-auth-pending");
  login.hidden = true;
  app.hidden = false;
  overview = response.data;
  const selected = overview.gifts.filter((gift) => gift.selection_id).length;
  const redeemed = overview.gifts.filter((gift) => gift.activated).length;
  document.querySelector("#admin-summary").textContent = `Выбрано ${selected} · открыто ${redeemed}`;
  renderSelected();
  renderInventory();
  renderVisits();
}

function renderVisits() {
  const { items, total } = overview.visits;
  document.querySelector("#visits-count").textContent = String(total);
  document.querySelector("#visits-empty").hidden = items.length > 0;
  document.querySelector("#visits-table").hidden = !items.length;
  document.querySelector("#visits-summary").textContent = items.length
    ? `Последний заход: ${formatDateTime(items[0].visited_at)}.${total > items.length ? " Показаны последние 100 посещений." : ""}`
    : "Записываются открытие сайта и возвращение в приложение.";
  document.querySelector("#admin-visits").innerHTML = items.map((visit) => `<tr><td><time datetime="${escapeHtml(visit.visited_at)}">${escapeHtml(formatDateTime(visit.visited_at))}</time></td><td class="visit-ip">${escapeHtml(visit.ip)}</td></tr>`).join("");
}

function formatDateTime(value) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: overview.season.timezone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

function renderSelected() {
  const selected = overview.gifts.filter((gift) => gift.selection_id);
  const root = document.querySelector("#selected-gifts");
  if (!selected.length) { root.innerHTML = '<p class="empty-state">Пока никто ничего не выбрал.</p>'; return; }
  root.innerHTML = selected.map((gift) => {
    const activated = gift.activated;
    return `<article class="selected-gift"><div class="selected-gift-top"><span class="selected-number">${String(gift.number).padStart(2, "0")}</span><div class="selected-copy"><strong>${escapeHtml(gift.title)}</strong><span>Выбран <time datetime="${escapeHtml(gift.selected_at)}">${escapeHtml(formatDateTime(gift.selected_at))}</time> МСК</span></div><span class="activation ${activated ? "is-active" : ""}">${activated ? "Активирован" : "Код не активирован"}</span></div><div class="selected-gift-bottom"><span class="code-value">Код: <b>${escapeHtml(gift.code_value || "не найден")}</b></span></div></article>`;
  }).join("");
}

function renderInventory() {
  document.querySelector("#admin-gifts").innerHTML = overview.gifts.map((gift) => `<tr><td>${gift.number}</td><td><strong>${escapeHtml(gift.title)}</strong><small>${escapeHtml(gift.details || "")}</small></td><td>${gift.selection_id ? (gift.activated ? "Открыт пользователем" : "Выбран пользователем") : "Свободен"}</td><td>${escapeHtml(gift.code_value || "Не создан")}</td></tr>`).join("");
}

async function request(url, options = {}) {
  try {
    const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined });
    return { ok: response.ok, status: response.status, data: await response.json() };
  } catch {
    return { ok: false, status: 0, data: { error: "Не удалось связаться с сервером. Попробуй ещё раз." } };
  }
}
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
load();
window.addEventListener("focus", () => load());
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
window.setInterval(() => { if (!document.hidden && !app.hidden) load(); }, 10000);
