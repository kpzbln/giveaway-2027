const login = document.querySelector("#admin-login");
const app = document.querySelector("#admin-app");
document.querySelector("#admin-login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await request("/api/login", { method: "POST", body: { role: "admin", password: document.querySelector("#admin-password").value } });
  if (!response.ok) { const error = document.querySelector("#admin-error"); error.textContent = response.data.error || "Неверный пароль"; error.hidden = false; return; }
  await load();
});
document.querySelector("#admin-logout").addEventListener("click", async () => { await request("/api/logout", { method: "POST" }); location.reload(); });
async function load() {
  const response = await request("/api/admin/overview");
  if (!response.ok) return;
  login.hidden = true; app.hidden = false;
  const data = response.data;
  document.querySelector("#admin-server-time").textContent = `Серверное время: ${new Date(data.serverNow).toLocaleString("ru-RU")} · ${data.season.timezone}`;
  const selected = data.gifts.filter((gift) => gift.slot_date).length;
  const redeemed = data.gifts.filter((gift) => gift.status === "redeemed").length;
  document.querySelector("#admin-summary").textContent = `Выбрано ${selected} · открыто ${redeemed}`;
  document.querySelector("#admin-gifts").innerHTML = data.gifts.map((gift) => `<tr><td>${gift.number}</td><td><strong>${escapeHtml(gift.title)}</strong><small>${escapeHtml(gift.details || "")}</small></td><td>${gift.slot_date ? new Date(`${gift.slot_date}T00:00:00`).toLocaleDateString("ru-RU") : "—"}</td><td>${gift.status === "redeemed" ? "Открыт" : gift.status === "delivered" ? "Передан" : gift.status === "selected" ? "Выбран" : "Свободен"}</td><td>${gift.code_hint ? `••••${escapeHtml(gift.code_hint)}` : "Не создан"}</td></tr>`).join("");
}
async function request(url, options = {}) { const response = await fetch(url, { method: options.method || "GET", headers: options.body ? { "Content-Type": "application/json" } : {}, body: options.body ? JSON.stringify(options.body) : undefined }); let data = {}; try { data = await response.json(); } catch {} return { ok: response.ok, data }; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char])); }
load();
