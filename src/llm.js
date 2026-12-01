// Сервис модели: официальный пакет openai, направленный на z.ai API (Chat Completions).
// Адаптация урока: Responses API заменён на Chat Completions; max_output_tokens → max_tokens;
// reasoning.effort и store у z.ai отсутствуют (параметры убраны, см. README).
// Реальные вызовы выполняет пользователь из интерфейса; автотесты используют подменный транспорт.
const OpenAI = require("openai");

// Базовый адрес z.ai (совместим с OpenAI SDK)
const ZAI_BASE_URL = "https://api.z.ai/api/paas/v4";
// Счётчик обращений приложения к модели за один запуск сервера
const MAX_CALLS_PER_RUN = 50;
// Ограничение ответа. У GLM-5.3/Flash размышление принудительное (thinking type:enabled,
// отключить нельзя — z.ai docs): токены размышления входят в лимит, поэтому лимит задан с запасом.
// Отдельного уровня «средний» в API нет — модель приходит из .env (GLM_MODEL=glm-5.3-flash).
const MAX_TOKENS = 4000;
const THINKING_ENABLED = { type: "enabled" };

// Понятная ошибка приложения (без секретов и внутренних деталей)
class SafeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "SafeError";
    this.code = code || "error";
  }
}

// Приводит ошибку SDK/API к безопасному сообщению для интерфейса
function mapApiError(err) {
  const status = err && err.status;
  const code = (err && err.error && err.error.code) || err.code || "";
  const text = String((err && err.message) || "");
  if (status === 401 || status === 403) {
    return new SafeError("Ошибка доступа: API-ключ не принят. Проверьте ZAI_API_KEY в .env и перезапустите сервер.", "auth");
  }
  if (status === 429) {
    return new SafeError("Превышен лимит частоты запросов (rate limit). Подождите и повторите.", "rate_limit");
  }
  if (/insufficient|balance|credit|quota/i.test(code + " " + text)) {
    return new SafeError("Недостаточно средств на балансе API. Пополните счёт и повторите.", "balance");
  }
  if (err && err.name === "APIConnectionError") {
    return new SafeError("Сеть: сервис API недоступен. Проверьте интернет и повторите.", "network");
  }
  if (/timed?\s?out|timeout/i.test(text) || (err && err.name === "APIUserAbortError")) {
    return new SafeError("Ответ не пришёл вовремя (таймаут 30 секунд). Текст сообщения сохранён.", "timeout");
  }
  // Деталь без секретов: убираем всё, что похоже на ключ
  const detail = text.replace(/sk-[A-Za-z0-9._-]+/g, "sk-***").slice(0, 160);
  return new SafeError("Ошибка обращения к API: " + detail, "api");
}

class LLMService {
  // transport — подменный транспорт только для автотестов (форма ответа как у Chat Completions)
  constructor({ apiKey, model, transport, baseUrl } = {}) {
    this.model = model || "glm-5.3-flash";
    this.calls = 0;
    if (transport) {
      this._raw = transport;
    } else {
      // Без ключа сервис создаётся, но вызовы вернут понятную ошибку
      this.client = apiKey
        ? new OpenAI({ apiKey, baseURL: baseUrl || ZAI_BASE_URL, maxRetries: 0, timeout: 30000 })
        : null;
    }
  }

  get remainingCalls() {
    return Math.max(0, MAX_CALLS_PER_RUN - this.calls);
  }

  // Единая точка вызова: счётчик, логирование без секретов, маппинг ошибок
  async _invoke(params) {
    if (!this._raw && !this.client) {
      throw new SafeError(
        "Ключ API не настроен. Заполните .env (ZAI_API_KEY) и перезапустите сервер — запросы не отправлялись.",
        "no_key"
      );
    }
    if (this.calls >= MAX_CALLS_PER_RUN) {
      throw new SafeError(
        "Достигнут счётчик обращений к модели (" + MAX_CALLS_PER_RUN + " за один запуск сервера). Перезапустите сервер.",
        "call_limit"
      );
    }
    this.calls += 1;
    const started = Date.now();
    let res;
    try {
      res = this._raw
        ? await this._raw(params)
        : await this.client.chat.completions.create(params);
    } catch (err) {
      throw mapApiError(err);
    }
    console.log(
      `[INFO] Вызов модели ${this.calls}/${MAX_CALLS_PER_RUN}: id=${res.id || "-"}, ` +
        `${Date.now() - started} мс, finish=${(res.choices && res.choices[0] && res.choices[0].finish_reason) || "-"}`
    );
    return res;
  }

  // Разбор базового выбора: отказ и обрыв обрабатываются отдельно от обычного ответа
  _extract(res) {
    const choice = res.choices && res.choices[0];
    if (!choice) throw new SafeError("Пустой ответ модели.", "empty");
    const msg = choice.message || {};
    if (msg.refusal) {
      throw new SafeError("Модель отказалась выполнять запрос: " + String(msg.refusal).slice(0, 160), "refusal");
    }
    if (choice.finish_reason === "length") {
      throw new SafeError("Ответ модели оборвался из-за лимита токенов. Сформулируйте запрос короче и повторите.", "unfinished");
    }
    return { msg, id: res.id, usage: res.usage || null };
  }

  // Обычный текстовый ответ
  async chatText({ system, user }) {
    const res = await this._invoke({
      model: this.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: MAX_TOKENS,
      thinking: THINKING_ENABLED,
    });
    const { msg, id, usage } = this._extract(res);
    return { text: msg.content || "", id, usage };
  }

  // Структурированный ответ: JSON-режим + схема в системной подсказке.
  // Гарантию соответствия схеме даёт серверная валидация (см. cardSchema.js).
  async chatJSON({ system, user, schema }) {
    const sys =
      system +
      "\n\nВерни только один JSON-объект без пояснений и без Markdown. " +
      "Ответ должен строго соответствовать JSON Schema:\n" +
      JSON.stringify(schema);
    const res = await this._invoke({
      model: this.model,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: user },
      ],
      max_tokens: MAX_TOKENS,
      response_format: { type: "json_object" },
      thinking: THINKING_ENABLED,
    });
    const { msg, id, usage } = this._extract(res);
    let parsed;
    try {
      parsed = JSON.parse(msg.content || "");
    } catch (e) {
      throw new SafeError("Модель вернула ответ, не являющийся JSON. Повторите запрос.", "bad_json");
    }
    return { data: parsed, id, usage };
  }

  // Вызов с инструментами: forceTool принудительно выбирает функцию
  async chatTools({ messages, tools, forceTool }) {
    const params = { model: this.model, messages, tools, thinking: THINKING_ENABLED };
    if (forceTool) params.tool_choice = { type: "function", function: { name: forceTool } };
    const res = await this._invoke(params);
    const { msg, id, usage } = this._extract(res);
    return { message: msg, id, usage };
  }
}

module.exports = { LLMService, SafeError, ZAI_BASE_URL, MAX_CALLS_PER_RUN, MAX_TOKENS };
