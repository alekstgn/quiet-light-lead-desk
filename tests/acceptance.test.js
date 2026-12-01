// Приёмочные проверки на подменном транспорте (без платных вызовов API).
// Подменный транспорт используется только в автотестах; пользовательские запросы
// всегда обрабатываются настоящим API. Этот файл НЕ проверяет доступ API-аккаунта.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createApp } = require("../src/app");
const { LeadStore } = require("../src/crm");

// Папка временных данных для изоляции тестов
function makeTmp(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-" + label + "-"));
  return dir;
}

// Подменный транспорт Chat Completions: сценарии через конфигурацию
function makeMock(cfg) {
  return async function transport(params) {
    if (cfg.failNetwork) {
      const err = new Error("Connection error");
      err.name = "APIConnectionError";
      throw err;
    }
    if (cfg.apiError) {
      const err = new Error("provider");
      err.status = cfg.apiError.status;
      err.error = { code: cfg.apiError.code || "" };
      throw err;
    }
    if (cfg.throwOnCall && cfg.throwOnCall > cfg._calls) {
      cfg._calls += 1;
      const err = new Error("timed out");
      err.name = "APIUserAbortError";
      throw err;
    }
    cfg._calls = (cfg._calls || 0) + 1;

    const id = "mock-" + cfg._calls;

    // JSON-режим (этап 2: карточка)
    if (params.response_format) {
      if (cfg.refusal) {
        return { id, choices: [{ finish_reason: "stop", message: { role: "assistant", refusal: "Не буду помогать." } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
      }
      if (cfg.unfinished) {
        return { id, choices: [{ finish_reason: "length", message: { role: "assistant", content: "{\"pro" } }], usage: { prompt_tokens: 10, completion_tokens: 50, total_tokens: 60 } };
      }
      if (cfg.badJson) {
        return { id, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "не json" } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
      }
      const card = cfg.card
        ? cfg.card
        : {
            product: "Луна 01",
            color: "белый",
            quantity: 12,
            budget_rub: 60000,
            desired_date_text: "20 ноября",
            contact: null,
            delivery_address: null,
            missing_fields: [],
            status: "needs_clarification",
          };
      return { id, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(card) } }], usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 } };
    }

    // Инструменты
    if (params.tools && params.tool_choice) {
      const forced = params.tool_choice.function.name;
      if (forced === "get_catalog_item") {
        if (cfg.wrongToolName) {
          return {
            id,
            choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "search_web", arguments: "{}" } }] } }],
            usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
          };
        }
        if (cfg.noToolCall) {
          return { id, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Попробуем без функции." } }], usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 } };
        }
        return {
          id,
          choices: [{
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "call-1", type: "function", function: { name: "get_catalog_item", arguments: JSON.stringify({ product_name: cfg.productArg || "Луна 01" }) } }],
            },
          }],
          usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 },
        };
      }
      if (forced === "create_lead") {
        if (cfg.noToolCall) {
          return { id, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Не буду вызывать сохранение." } }], usage: { prompt_tokens: 120, completion_tokens: 10, total_tokens: 130 } };
        }
        if (cfg.wrongLeadArgs) {
          return {
            id,
            choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call-2", type: "function", function: { name: "create_lead", arguments: JSON.stringify({ product: "Луна 01", quantity: 99, budget_rub: 60000, price_rub: 5900, total_rub: 99999 }) } }] } }],
            usage: { prompt_tokens: 140, completion_tokens: 20, total_tokens: 160 },
          };
        }
        // Аргументы строит тест: либо снимок (честно), либо подменённые значения
        const args = cfg.leadArgs || params.messages.find((m) => m.role === "user").content;
        const snapshotJson = JSON.parse(args.split("Утверждённый снимок карточки обращения:\n")[1].split("\n\nСоздай")[0]);
        return {
          id,
          choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call-2", type: "function", function: { name: "create_lead", arguments: JSON.stringify(snapshotJson) } }] } }],
          usage: { prompt_tokens: 140, completion_tokens: 20, total_tokens: 160 },
        };
      }
    }

    // Обычный текст / финальное объяснение
    if (cfg.failFinalText) {
      // Роняем только повторный текстовый вызов (финальное объяснение), не предыдущие этапы
      cfg._textCalls = (cfg._textCalls || 0) + 1;
      if (cfg._textCalls >= 2) {
        const err = new Error("timed out");
        err.name = "APIUserAbortError";
        throw err;
      }
    }
    return {
      id,
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: cfg.text || "Понятно: покупателю нужны лампы, условия уточняем." } }],
      usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
    };
  };
}

// Запуск приложения на свободном порту; возвращает helper для запросов
async function startApp({ transport, storePath, apiKey = "test-key", model = "glm-5.3" }) {
  const app = createApp({ apiKey, model, transport, storePath });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  return {
    base,
    async get(p) {
      const res = await fetch(base + p, { headers: cookie ? { cookie } : {} });
      if (res.headers.get("set-cookie")) cookie = res.headers.get("set-cookie").split(";")[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    async post(p, payload, { origin, freshCookie } = {}) {
      const headers = { "Content-Type": "application/json" };
      if (cookie && !freshCookie) headers.cookie = cookie;
      if (origin) headers.origin = origin;
      const res = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(payload || {}) });
      if (res.headers.get("set-cookie")) cookie = res.headers.get("set-cookie").split(";")[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    close: () =>
      new Promise((r) => {
        // fetch (undici) держит keep-alive соединения — закрываем их принудительно
        server.closeIdleConnections();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

const MSG_MAIN = "Нужны 12 белых ламп «Луна 01» для отеля. Бюджет до 60 000 ₽. Хотим получить их к 20 ноября.";

test("Этап 0: health показывает настройку без секретов", async () => {
  const s = await startApp({ transport: makeMock({}), storePath: path.join(makeTmp("h"), "crm.json") });
  try {
    const r = await s.get("/api/health");
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, true);
    assert.equal(r.body.model, "glm-5.3");
    assert.ok(!JSON.stringify(r.body).includes("test-key"), "ключ не должен попадать в ответы");
  } finally {
    await s.close();
  }
});

test("Этап 1: текстовый ответ возвращает текст и мету выполнения", async () => {
  const s = await startApp({ transport: makeMock({ text: "Из обращения ясно: 12 ламп, бюджет 60000." }), storePath: path.join(makeTmp("t1"), "crm.json") });
  try {
    const r = await s.post("/api/text", { message: MSG_MAIN });
    assert.equal(r.status, 200);
    assert.ok(r.body.text.includes("12 ламп"));
    assert.equal(r.body.meta.model, "glm-5.3");
    assert.equal(r.body.meta.usage.total_tokens, 90);
    assert.ok(r.body.meta.response_id.startsWith("mock-"));
  } finally {
    await s.close();
  }
});

test("Этап 2: карточка по главному сообщению; контакт и адрес остаются неизвестными", async () => {
  const s = await startApp({ transport: makeMock({}), storePath: path.join(makeTmp("c1"), "crm.json") });
  try {
    const r = await s.post("/api/card", { message: MSG_MAIN });
    assert.equal(r.status, 200);
    const c = r.body.card;
    assert.equal(c.product, "Луна 01");
    assert.equal(c.color, "белый");
    assert.equal(c.quantity, 12);
    assert.equal(c.budget_rub, 60000);
    assert.equal(c.desired_date_text, "20 ноября");
    assert.equal(c.contact, null);
    assert.equal(c.delivery_address, null);
    assert.ok(c.missing_fields.includes("контакт"));
    assert.ok(c.missing_fields.includes("точный адрес"));
    assert.equal(c.status, "needs_clarification");
  } finally {
    await s.close();
  }
});

test("Этап 2: отсутствие бюджета остаётся null, а не нулём", async () => {
  const s = await startApp({
    transport: makeMock({ card: { product: "Луна 01", color: "белый", quantity: 12, budget_rub: null, desired_date_text: "20 ноября", contact: null, delivery_address: null, missing_fields: [], status: "needs_clarification" } }),
    storePath: path.join(makeTmp("c2"), "crm.json"),
  });
  try {
    const r = await s.post("/api/card", { message: "Нужны 12 белых ламп «Луна 01»." });
    assert.equal(r.status, 200);
    assert.equal(r.body.card.budget_rub, null);
    assert.ok(r.body.card.missing_fields.includes("бюджет"));
  } finally {
    await s.close();
  }
});

test("Этап 2: отрицательное количество отклоняется бизнес-проверкой (422)", async () => {
  const s = await startApp({
    transport: makeMock({ card: { product: "Луна 01", color: "белый", quantity: -5, budget_rub: 60000, desired_date_text: null, contact: null, delivery_address: null, missing_fields: [], status: "ready_for_review" } }),
    storePath: path.join(makeTmp("c3"), "crm.json"),
  });
  try {
    const r = await s.post("/api/card", { message: "Нужны минус 5 ламп." });
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, "card_invalid");
    assert.ok(r.body.error.message.includes("положительным целым"));
  } finally {
    await s.close();
  }
});

test("Этап 2: отказ модели и обрыв обрабатываются отдельно от обычной карточки", async () => {
  const s1 = await startApp({ transport: makeMock({ refusal: true }), storePath: path.join(makeTmp("c4"), "crm.json") });
  const r1 = await s1.post("/api/card", { message: MSG_MAIN });
  assert.equal(r1.status, 422);
  assert.equal(r1.body.error.code, "refusal");
  await s1.close();

  const s2 = await startApp({ transport: makeMock({ unfinished: true }), storePath: path.join(makeTmp("c5"), "crm.json") });
  const r2 = await s2.post("/api/card", { message: MSG_MAIN });
  assert.equal(r2.status, 422);
  assert.equal(r2.body.error.code, "unfinished");
  await s2.close();
});

test("Этап 3: каталог даёт 70800 / превышение 10800 / нехватку 4 / дату null", async () => {
  const s = await startApp({ transport: makeMock({}), storePath: path.join(makeTmp("k1"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    const r = await s.post("/api/catalog-check", {});
    assert.equal(r.status, 200);
    assert.equal(r.body.found, true);
    assert.equal(r.body.calc.total_rub, 70800);
    assert.equal(r.body.calc.over_budget_rub, 10800);
    assert.equal(r.body.calc.shortage_qty, 4);
    assert.equal(r.body.calc.delivery_date, null);
    assert.equal(r.body.journal.function, "get_catalog_item");
    assert.equal(r.body.journal.args.product_name, "Луна 01");
    assert.equal(r.body.item.available_qty, 8);
  } finally {
    await s.close();
  }
});

test("Этап 3: товар не найден — ничего не подменяется, сумма недоступна", async () => {
  const s = await startApp({ transport: makeMock({ productArg: "Солнце 99" }), storePath: path.join(makeTmp("k2"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    const r = await s.post("/api/catalog-check", {});
    assert.equal(r.status, 200);
    assert.equal(r.body.found, false);
    assert.equal(r.body.calc.total_rub, null);
    assert.equal(r.body.item, null);
  } finally {
    await s.close();
  }
});

test("Этап 3: неверное имя функции и отсутствие вызова дают явную ошибку", async () => {
  const s1 = await startApp({ transport: makeMock({ wrongToolName: true }), storePath: path.join(makeTmp("k3"), "crm.json") });
  await s1.post("/api/card", { message: MSG_MAIN });
  const r1 = await s1.post("/api/catalog-check", {});
  assert.equal(r1.status, 502);
  assert.equal(r1.body.error.code, "no_tool_call");
  await s1.close();

  const s2 = await startApp({ transport: makeMock({ noToolCall: true }), storePath: path.join(makeTmp("k4"), "crm.json") });
  await s2.post("/api/card", { message: MSG_MAIN });
  const r2 = await s2.post("/api/catalog-check", {});
  assert.equal(r2.status, 502);
  assert.equal(r2.body.error.code, "no_tool_call");
  await s2.close();
});

test("Этап 4: сохранение требует подтверждения; повтор возвращает ту же запись", async () => {
  const storePath = path.join(makeTmp("s1"), "crm.json");
  const s = await startApp({ transport: makeMock({}), storePath });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    await s.post("/api/catalog-check", {});

    // Прямой вызов сохранения без подтверждения
    const bad = await s.post("/api/save", { operationId: "op-direct-0001", confirmToken: "нет" });
    assert.equal(bad.status, 403);

    const intent = await s.post("/api/save-intent", {});
    assert.equal(intent.status, 200);
    const r1 = await s.post("/api/save", { operationId: "op-save-0001", confirmToken: intent.body.confirmToken });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.saved, true);
    assert.equal(r1.body.duplicate, false);
    const leadId = r1.body.leadId;

    // Повтор той же операции: тот же lead_id, дубль не создан
    const intent2 = await s.post("/api/save-intent", {});
    const r2 = await s.post("/api/save", { operationId: "op-save-0001", confirmToken: intent2.body.confirmToken });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.duplicate, true);
    assert.equal(r2.body.leadId, leadId);

    const list = await s.get("/api/leads");
    assert.equal(list.body.leads.filter((l) => l.id === leadId).length, 1);
  } finally {
    await s.close();
  }
});

test("Этап 4: устаревшая карточка не сохраняется; смена текста сбрасывает актуальность", async () => {
  const s = await startApp({ transport: makeMock({}), storePath: path.join(makeTmp("s2"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    await s.post("/api/catalog-check", {});
    const intent = await s.post("/api/save-intent", {});

    // Пересобираем карточку по тому же тексту — версия растёт
    await s.post("/api/card", { message: MSG_MAIN });
    const r = await s.post("/api/save", { operationId: "op-stale-0001", confirmToken: intent.body.confirmToken });
    // После пересборки карточка не отмечена проверенной — сохранение отклоняется
    assert.equal(r.status, 409);
    assert.ok(r.body.error.message.includes("каталога"));
  } finally {
    await s.close();
  }
});

test("Этап 4: изменённые аргументы модели отклоняются, запись не создаётся", async () => {
  const s = await startApp({ transport: makeMock({ wrongLeadArgs: true }), storePath: path.join(makeTmp("s3"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    await s.post("/api/catalog-check", {});
    const intent = await s.post("/api/save-intent", {});
    const r = await s.post("/api/save", { operationId: "op-wrong-0001", confirmToken: intent.body.confirmToken });
    assert.equal(r.status, 409);
    const list = await s.get("/api/leads");
    assert.equal(list.body.leads.length, 0);
  } finally {
    await s.close();
  }
});

test("Этап 4: запись успешна, даже если финальный ответ модели не пришёл", async () => {
  const s = await startApp({ transport: makeMock({ failFinalText: true }), storePath: path.join(makeTmp("s4"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    await s.post("/api/catalog-check", {});
    const intent = await s.post("/api/save-intent", {});
    const r = await s.post("/api/save", { operationId: "op-final-0001", confirmToken: intent.body.confirmToken });
    assert.equal(r.status, 200);
    assert.equal(r.body.saved, true);
    assert.ok(r.body.explanationError);
    const list = await s.get("/api/leads");
    assert.equal(list.body.leads.length, 1);
  } finally {
    await s.close();
  }
});

test("Этап 4: перезапуск сервера — повтор операции находит существующую запись", async () => {
  const dir = makeTmp("s5");
  const storePath = path.join(dir, "crm.json");
  const s = await startApp({ transport: makeMock({}), storePath });
  await s.post("/api/card", { message: MSG_MAIN });
  await s.post("/api/catalog-check", {});
  const intent = await s.post("/api/save-intent", {});
  const r1 = await s.post("/api/save", { operationId: "op-restart-01", confirmToken: intent.body.confirmToken });
  assert.equal(r1.status, 200);
  await s.close();

  // «Перезапуск»: новый store на том же файле; аргументы восстанавливаем из записи
  const store2 = new LeadStore(storePath);
  const lead = store2.get(r1.body.leadId);
  const snapshotKeys = [
    "product", "color", "quantity", "budget_rub", "desired_date_text", "contact",
    "delivery_address", "price_rub", "available_qty", "total_rub", "over_budget_rub",
    "shortage_qty", "delivery_date", "open_questions",
  ];
  const args = {};
  for (const k of snapshotKeys) args[k] = lead[k];
  const again = await store2.saveLead("op-restart-01", args, { cardId: "x" });
  assert.equal(again.duplicate, true);
  assert.equal(again.leadId, r1.body.leadId);
  assert.equal(store2.list().length, 1);
});

test("Каталог не меняется после сохранения; .env не раздаётся; сторонний Origin запрещён", async () => {
  const root = path.join(__dirname, "..");
  const catalogBefore = fs.readFileSync(path.join(root, "catalog.json"), "utf8");
  const s = await startApp({ transport: makeMock({}), storePath: path.join(makeTmp("s6"), "crm.json") });
  try {
    await s.post("/api/card", { message: MSG_MAIN });
    await s.post("/api/catalog-check", {});
    const intent = await s.post("/api/save-intent", {});
    await s.post("/api/save", { operationId: "op-catalog-01", confirmToken: intent.body.confirmToken });
    const catalogAfter = fs.readFileSync(path.join(root, "catalog.json"), "utf8");
    assert.equal(catalogAfter, catalogBefore, "каталог должен остаться неизменным");

    // Статика: только public
    const envRes = await fetch(s.base + "/.env");
    assert.equal(envRes.status, 404);
    const indexRes = await fetch(s.base + "/");
    assert.equal(indexRes.status, 200);
    assert.ok((await indexRes.text()).includes("Тихий свет"));

    // Сторонний Origin
    const evil = await s.post("/api/text", { message: "привет" }, { origin: "http://evil.example" });
    assert.equal(evil.status, 403);
  } finally {
    await s.close();
  }
});

test("Ошибки API различаются по безопасной причине: лимит частоты, ключ, баланс", async () => {
  const s1 = await startApp({ transport: makeMock({ apiError: { status: 429 } }), storePath: path.join(makeTmp("e1"), "crm.json") });
  const r1 = await s1.post("/api/text", { message: MSG_MAIN });
  assert.equal(r1.body.error.code, "rate_limit");
  await s1.close();

  const s2 = await startApp({ transport: makeMock({ apiError: { status: 401 } }), storePath: path.join(makeTmp("e2"), "crm.json") });
  const r2 = await s2.post("/api/text", { message: MSG_MAIN });
  assert.equal(r2.body.error.code, "auth");
  assert.ok(r2.body.error.message.includes("ключ"));
  await s2.close();

  const s3 = await startApp({ transport: makeMock({ apiError: { status: 400, code: "insufficient_balance" } }), storePath: path.join(makeTmp("e3"), "crm.json") });
  const r3 = await s3.post("/api/text", { message: MSG_MAIN });
  assert.equal(r3.body.error.code, "balance");
  await s3.close();

  // Нет ключа: понятное состояние вместо имитации ответа
  const s4 = await startApp({ transport: undefined, apiKey: "", storePath: path.join(makeTmp("e4"), "crm.json") });
  const h4 = await s4.get("/api/health");
  assert.equal(h4.body.configured, false);
  const r4 = await s4.post("/api/text", { message: MSG_MAIN });
  assert.equal(r4.body.error.code, "no_key");
  await s4.close();
});
