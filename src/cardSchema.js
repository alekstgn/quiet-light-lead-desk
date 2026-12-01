// Карточка обращения: JSON Schema, валидация формы и смысла.
// Урок требовал строгую схему Responses API; в адаптации z.ai гарантию формы даёт
// серверная валидация: схема уходит модели в системной подсказке (JSON-режим),
// ответ проверяется здесь по этой же схеме.
const Ajv = require("ajv");
const { SafeError } = require("./llm");

// Строгая схема: все поля обязательны, посторонние запрещены, неизвестное — null
const CARD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "product",
    "color",
    "quantity",
    "budget_rub",
    "desired_date_text",
    "contact",
    "delivery_address",
    "missing_fields",
    "status",
  ],
  properties: {
    product: { type: ["string", "null"], description: "Название товара из сообщения" },
    color: { type: ["string", "null"], description: "Цвет, если указан" },
    quantity: { type: ["number", "null"], description: "Количество штук" },
    budget_rub: { type: ["number", "null"], description: "Бюджет в рублях, если указан" },
    desired_date_text: { type: ["string", "null"], description: "Желаемый срок текстом, без додумывания даты" },
    contact: { type: ["string", "null"], description: "Контакт для ответа" },
    delivery_address: { type: ["string", "null"], description: "Точный адрес доставки" },
    missing_fields: { type: "array", items: { type: "string" }, description: "Какие сведения нужно уточнить" },
    status: { enum: ["needs_clarification", "ready_for_review"], description: "Состояние карточки" },
  },
};

// Подписи полей для missing_fields и интерфейса
const FIELD_LABELS = {
  product: "товар",
  quantity: "количество",
  budget_rub: "бюджет",
  contact: "контакт",
  delivery_address: "точный адрес",
};

class CardValidator {
  constructor() {
    this.ajv = new Ajv({ allErrors: true });
    this._check = this.ajv.compile(CARD_SCHEMA);
  }

  // Проверка формы (схема) и смысла (бизнес-правила BRIEF.md).
  // Возвращает нормализованную карточку или список ошибок — без выбрасывания исключений.
  validate(raw) {
    const errors = [];
    const ok = this._check(raw);
    if (!ok) {
      for (const e of this._check.errors) {
        errors.push("форма: " + e.instancePath + " " + e.message);
      }
      return { ok: false, errors };
    }

    // Бизнес-проверки: количество — положительное целое; бюджет — неотрицательный
    const card = raw;
    if (card.quantity !== null) {
      if (!Number.isInteger(card.quantity) || card.quantity <= 0) {
        errors.push(
          "смысл: количество должно быть положительным целым числом, получено: " + JSON.stringify(card.quantity)
        );
      }
    }
    if (card.budget_rub !== null) {
      if (typeof card.budget_rub !== "number" || card.budget_rub < 0) {
        errors.push("смысл: бюджет, если указан, должен быть неотрицательным числом");
      }
    }
    if (errors.length) return { ok: false, errors };

    // Приложение пересчитывает missing_fields и статус по правилам BRIEF.md
    const missing = [];
    for (const [field, label] of Object.entries(FIELD_LABELS)) {
      if (card[field] === null || card[field] === undefined) missing.push(label);
    }
    card.missing_fields = missing;
    card.status = missing.length ? "needs_clarification" : "ready_for_review";
    return { ok: true, card };
  }
}

module.exports = { CardValidator, CARD_SCHEMA, FIELD_LABELS };
