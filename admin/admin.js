const login = document.querySelector("#admin-login");
const app = document.querySelector("#admin-app");
const batchDialog = document.querySelector("#batch-dialog");
let overview;

 document.querySelector("#admin-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await request("/api/login", { method: "POST", body: { role: "admin", password: document.querySelector("#admin-password").value } });
  if (!response.ok) { const error = document.querySelector("#admin-error"); error.textContent = response.data.error || "Неверный пароль"; error.hidden = false; return; }
  await load();
});
document.querySelector("#admin-logout").addEventListener("click", async () => { await request("/api/logout", { method: "POST" }); location.reload(); });
document.querySelector("#print-codes").addEventListener("click", () => window.print());
document.querySelector("#generate-codes").addEventListener("click", () => generateCodes(false));
document.querySelector("#rotate-codes").addEventListener("click", () => { if (confirm("Старые неиспользованные коды перестанут работать. Продолжить?")) generateCodes(true); });
document.querySelector("#create-batch").addEventListener("click", createBatch);
document.querySelector("#save-batch").addEventListener("click", saveBatch);

async function generateCodes(rotateUnused) {
  const response = await request("/api/admin/generate-codes", { method: "POST", body: { rotateUnused } });
  showMessage(response.ok ? (response.data.codes.length ? `Создано кодов: ${response.data.codes.length}. Сохрани лист до закрытия страницы.` : "Новых кодов нет.") : (response.data.error || "Не удалось создать коды"), response.ok);
  if (response.ok && response.data.codes.length) {
    document.querySelector("#code-sheet").textContent = response.data.codes.map((item) => `${item.type === "main" ? "Главный подарок" : `Подарок №${item.number}`}\t${formatCode(item.code)}`).join("\n");
    document.querySelector("#code-sheet").hidden = false;
    document.querySelector("#print-codes").hidden = false;
  }
  await load();
}

async function createBatch() {
  const label = document.querySelector("#batch-label").value.trim();
  const selectionIds = [...document.querySelectorAll("[data-selection-id]:checked")].map((input) => Number(input.dataset.selectionId));
  const response = await request("/api/admin/batches", { method: "POST", body: { label, selectionIds } });
  showMessage(response.ok ? `Партия «${label}» создана.` : (response.data.error || "Не удалось создать партию"), response.ok);
  if (response.ok) document.querySelector("#batch-label").value = "";
  await load();
}

async function load() {
  const response = await request("/api/admin/overview");
  if (!response.ok) return;
  login.hidden = true;
  app.hidden = false;
  overview = response.data;
  const selected = overview.gifts.filter((gift) => gift.selection_id).length;
  const redeemed = overview.gifts.filter((gift) => gift.status === "redeemed").length;
  document.querySelector("#admin-server-time").textContent = `Серверное время: ${new Date(overview.serverNow).toLocaleString("ru-RU")} · ${overview.season.timezone}`;
  document.querySelector("#admin-summary").textContent = `Выбрано ${selected} · открыто ${redeemed}`;
  renderSelected();
  renderInventory();
  renderBatches();
}

function renderSelected() {
  const selected = overview.gifts.filter((gift) => gift.selection_id);
  const root = document.querySelector("#selected-gifts");
  if (!selected.length) { root.innerHTML = '<p class="empty-state">Пока никто ничего не выбрал.</p>'; return; }
  root.innerHTML = selected.map((gift) => {
    const activated = gift.status === "redeemed";
    return `<article class="selected-gift"><div class="selected-gift-top"><label class="selection-check"><input type="checkbox" data-selection-id="${gift.selection_id}" ${activated ? "disabled" : ""} aria-label="Выбрать подарок №${gift.number} для партии" /><span></span></label><span class="selected-number">${String(gift.number).padStart(2, "0")}</span><div class="selected-copy"><strong>${escapeHtml(gift.title)}</strong><span>Выбран ${formatDate(gift.slot_date)} · ${gift.mode === "random" ? "случайно" : "вручную"}</span></div><span class="activation ${activated ? "is-active" : ""}">${activated ? "Активирован" : "Код не активирован"}</span></div><div class="selected-gift-bottom"><span class="code-value">Код: <b>${escapeHtml(gift.code_value || "ещё не создан")}</b></span><select data-status-id="${gift.selection_id}" aria-label="Статус передачи подарка №${gift.number}"><option value="pending" ${gift.delivery_status === "pending" ? "selected" : ""}>Выбран</option><option value="packed" ${gift.delivery_status === "packed" ? "selected" : ""}>Собран</option><option value="delivered" ${gift.delivery_status === "delivered" ? "selected" : ""}>Передан</option></select><span class="batch-label">${gift.batch_label ? `Партия: ${escapeHtml(gift.batch_label)}` : "Без партии"}</span></div></article>`;
  }).join("");
  document.querySelectorAll("[data-status-id]").forEach((select) => select.addEventListener("change", async () => { await request(`/api/admin/selections/${select.dataset.statusId}/status`, { method: "POST", body: { status: select.value } }); await load(); }));
}

function renderInventory() {
  document.querySelector("#admin-gifts").innerHTML = overview.gifts.map((gift) => `<tr><td>${gift.number}</td><td><strong>${escapeHtml(gift.title)}</strong><small>${escapeHtml(gift.details || "")}</small></td><td>${gift.selection_id ? (gift.status === "redeemed" ? "Открыт пользователем" : "Выбран пользователем") : "Свободен"}</td><td>${escapeHtml(gift.code_value || "Не создан")}</td></tr>`).join("");
}

function renderBatches() {
  document.querySelector("#admin-batches").innerHTML = overview.batches.length ? `<p class="eyebrow batch-heading">Партии</p>${overview.batches.map((batch) => `<details class="batch-card"><summary><span><strong>${escapeHtml(batch.label)}</strong><small>${batch.item_count} подарков · ${batch.status === "delivered" ? "передана" : "открыта"}</small></span><span class="batch-summary-actions">${batch.status === "delivered" ? "✓" : ""}<button type="button" class="button button-ghost batch-edit" data-batch-id="${batch.id}">Изменить</button><button type="button" class="button button-ghost batch-delete" data-batch-id="${batch.id}">Удалить</button></span></summary><div class="batch-content">${batch.items.map((item) => `<div class="batch-item"><span>№${item.number} · ${escapeHtml(item.title)}</span><span>${escapeHtml(item.code_value || "Код не создан")} · ${item.status === "redeemed" ? "активирован" : item.delivery_status === "delivered" ? "передан" : "не активирован"}</span></div>`).join("")}<div class="batch-footer">${batch.status === "delivered" ? "Партия передана" : `<button type="button" class="button button-primary batch-deliver" data-batch-id="${batch.id}">Отметить переданной</button>`}</div></div></details>`).join("")}` : "";
  document.querySelectorAll(".batch-deliver").forEach((button) => button.addEventListener("click", async () => { await request("/api/admin/batches/deliver", { method: "POST", body: { batchId: Number(button.dataset.batchId) } }); await load(); }));
  document.querySelectorAll(".batch-delete").forEach((button) => button.addEventListener("click", async () => { if (confirm("Удалить эту партию? Подарки останутся выбранными.")) { await request(`/api/admin/batches/${button.dataset.batchId}`, { method: "DELETE" }); await load(); } }));
  document.querySelectorAll(".batch-edit").forEach((button) => button.addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); openBatchEditor(Number(button.dataset.batchId)); }));
}

function openBatchEditor(batchId) {
  const batch = overview.batches.find((item) => item.id === batchId);
  if (!batch) return;
  document.querySelector("#edit-batch-id").value = batch.id;
  document.querySelector("#edit-batch-label").value = batch.label;
  const included = new Set(batch.items.map((item) => item.selection_id));
  document.querySelector("#edit-batch-grid").innerHTML = overview.gifts.filter((gift) => gift.selection_id).map((gift) => `<label class="batch-edit-item"><input type="checkbox" value="${gift.selection_id}" ${included.has(gift.selection_id) ? "checked" : ""} ${gift.status === "redeemed" ? "disabled" : ""} /><span>№${gift.number} · ${escapeHtml(gift.title)}</span></label>`).join("");
  document.querySelector("#batch-error").hidden = true;
  batchDialog.showModal();
}

async function saveBatch(event) {
  event.preventDefault();
  const id = Number(document.querySelector("#edit-batch-id").value);
  const label = document.querySelector("#edit-batch-label").value.trim();
  const selectionIds = [...document.querySelectorAll("#edit-batch-grid input:checked")].map((input) => Number(input.value));
  const response = await request(`/api/admin/batches/${id}`, { method: "PUT", body: { label, selectionIds } });
  if (!response.ok) { const error = document.querySelector("#batch-error"); error.textContent = response.data.error || "Не удалось сохранить"; error.hidden = false; return; }
  batchDialog.close();
  await load();
}

function showMessage(text, success) { const message = document.querySelector("#admin-message"); message.textContent = text; message.className = `message ${success ? "success" : "error"}`; message.hidden = false; }
async function request(url, options = {}) { const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined }); let data = {}; try { data = await response.json(); } catch {} return { ok: response.ok, data }; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
function formatCode(value) { return String(value).replace(/(\d{3})(\d{3})$/, "$1 $2"); }
function formatDate(value) { return value ? new Date(`${value}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }) : ""; }
load();