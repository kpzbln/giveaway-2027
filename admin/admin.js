const login = document.querySelector("#admin-login");
const app = document.querySelector("#admin-app");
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
async function generateCodes(rotateUnused) {
  const response = await request("/api/admin/generate-codes", { method: "POST", body: { rotateUnused } });
  const message = document.querySelector("#admin-message");
  message.textContent = response.ok ? (response.data.codes.length ? `Создано кодов: ${response.data.codes.length}. Сохрани лист до закрытия страницы.` : "Новых кодов нет.") : (response.data.error || "Не удалось создать коды");
  message.className = `message ${response.ok ? "success" : "error"}`;
  message.hidden = false;
  if (response.ok && response.data.codes.length) { document.querySelector("#code-sheet").textContent = response.data.codes.map((item) => `${item.type === "main" ? "Главный подарок" : `Подарок №${item.number}`}\t${formatCode(item.code)}`).join("\n"); document.querySelector("#code-sheet").hidden = false; document.querySelector("#print-codes").hidden = false; }
  await load();
});
document.querySelector("#create-batch").addEventListener("click", async () => {
  const label = document.querySelector("#batch-label").value.trim();
  const selectionIds = [...document.querySelectorAll("[data-selection-id]:checked")].map((input) => Number(input.dataset.selectionId));
  const response = await request("/api/admin/batches", { method: "POST", body: { label, selectionIds } });
  const message = document.querySelector("#admin-message"); message.textContent = response.ok ? `Партия «${label}» создана.` : (response.data.error || "Не удалось создать партию"); message.className = `message ${response.ok ? "success" : "error"}`; message.hidden = false;
  if (response.ok) document.querySelector("#batch-label").value = "";
  await load();
});
async function load() {
  const response = await request("/api/admin/overview");
  if (!response.ok) return;
  login.hidden = true; app.hidden = false;
  const data = response.data;
  document.querySelector("#admin-server-time").textContent = `Серверное время: ${new Date(data.serverNow).toLocaleString("ru-RU")} · ${data.season.timezone}`;
  const selected = data.gifts.filter((gift) => gift.slot_date).length;
  const redeemed = data.gifts.filter((gift) => gift.status === "redeemed").length;
  document.querySelector("#admin-summary").textContent = `Выбрано ${selected} · открыто ${redeemed}`;
  document.querySelector("#admin-gifts").innerHTML = data.gifts.map((gift) => `<tr><td>${gift.selection_id && gift.status !== "redeemed" ? `<input type="checkbox" data-selection-id="${gift.selection_id}" aria-label="Выбрать подарок №${gift.number} для партии" />` : ""}</td><td>${gift.number}</td><td><strong>${escapeHtml(gift.title)}</strong><small>${escapeHtml(gift.details || "")}</small></td><td>${gift.slot_date ? new Date(`${gift.slot_date}T00:00:00`).toLocaleDateString("ru-RU") : "—"}</td><td>${gift.selection_id ? `<select data-status-id="${gift.selection_id}" aria-label="Статус передачи подарка №${gift.number}"><option value="pending" ${gift.delivery_status === "pending" ? "selected" : ""}>Выбран</option><option value="packed" ${gift.delivery_status === "packed" ? "selected" : ""}>Собран</option><option value="delivered" ${gift.delivery_status === "delivered" ? "selected" : ""}>Передан</option></select>` : "Свободен"}</td><td>${gift.code_hint ? `••••${escapeHtml(gift.code_hint)}` : "Не создан"}</td></tr>`).join("");
  document.querySelectorAll("[data-status-id]").forEach((select) => select.addEventListener("change", async () => { await request(`/api/admin/selections/${select.dataset.statusId}/status`, { method: "POST", body: { status: select.value } }); await load(); }));
  document.querySelector("#admin-batches").innerHTML = data.batches.length ? `<p class="eyebrow batch-heading">Партии</p>${data.batches.map((batch) => `<div class="batch-row"><div><strong>${escapeHtml(batch.label)}</strong><span>${batch.item_count} подарков · ${batch.status === "delivered" ? "передана" : "открыта"}</span></div>${batch.status === "delivered" ? "" : `<button class="button button-ghost batch-deliver" data-batch-id="${batch.id}" type="button">Передана</button>`}</div>`).join("")}` : "";
  document.querySelectorAll("[data-batch-id]").forEach((button) => button.addEventListener("click", async () => { await request("/api/admin/batches/deliver", { method: "POST", body: { batchId: Number(button.dataset.batchId) } }); await load(); }));
}
async function request(url, options = {}) { const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined }); let data = {}; try { data = await response.json(); } catch {} return { ok: response.ok, data }; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
function formatCode(value) { return String(value).replace(/(\d{3})(\d{3})$/, "$1 $2"); }
load();
