// Временный сценарий отладки теста 13 (удаляется после проверки)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createApp } = require("./src/app");

const cfg = { failFinalText: true, _calls: 0 };
const transport = async (params) => {
  cfg._calls++;
  if (params.response_format) {
    const card = { product: "Луна 01", color: "белый", quantity: 12, budget_rub: 60000, desired_date_text: "20 ноября", contact: null, delivery_address: null, missing_fields: [], status: "needs_clarification" };
    return { id: "m" + cfg._calls, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(card) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  }
  if (params.tools && params.tool_choice) {
    const forced = params.tool_choice.function.name;
    if (forced === "get_catalog_item") return { id: "m" + cfg._calls, choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_catalog_item", arguments: JSON.stringify({ product_name: "Луна 01" }) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    if (forced === "create_lead") {
      const content = params.messages.find((m) => m.role === "user").content;
      const snap = JSON.parse(content.split("Утверждённый снимок карточки обращения:\n")[1].split("\n\nСоздай")[0]);
      return { id: "m" + cfg._calls, choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "create_lead", arguments: JSON.stringify(snap) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    }
  }
  if (cfg.failFinalText) { const e = new Error("timed out"); e.name = "APIUserAbortError"; throw e; }
  return { id: "m" + cfg._calls, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ок" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
};

const storePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ts-r-")), "crm.json");
const app = createApp({ apiKey: "k", model: "glm-5.3", transport, storePath });
const server = app.listen(0, "127.0.0.1");
const base = "http://127.0.0.1:" + server.address().port;
await new Promise((r) => server.once("listening", r));
let cookie = "";
const wrap = async (r) => { if (r.headers.get("set-cookie")) cookie = r.headers.get("set-cookie").split(";")[0]; const b = await r.json().catch(() => null); return { status: r.status, body: b }; };
const post = (p, x) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(x || {}) }).then(wrap);

(async () => {
  const c = await post("/api/card", { message: "Нужны 12 белых ламп «Луна 01» для отеля. Бюджет до 60 000 ₽. Хотим получить их к 20 ноября." });
  console.log("card:", c.status);
  const cc = await post("/api/catalog-check", {});
  console.log("catalog:", cc.status, cc.body && cc.body.error ? cc.body.error.message : "found=" + cc.body.found);
  const si = await post("/api/save-intent", {});
  console.log("intent:", si.status, si.body && si.body.error ? si.body.error.message : "token ok");
  const sv = await post("/api/save", { operationId: "op-final-0001", confirmToken: si.body.confirmToken });
  console.log("save:", sv.status, JSON.stringify(sv.body).slice(0, 400));
  server.closeIdleConnections();
  server.closeAllConnections();
  server.close(() => process.exit(0));
})();
