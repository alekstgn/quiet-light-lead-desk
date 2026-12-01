// Локальная мини-CRM: черновики обращений в data/generated/crm.json.
// Идемпотентность: один operation_id — одна запись; повтор возвращает тот же lead_id.
// Записи атомарные (временный файл + переименование), операции переживают перезапуск.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { SafeError } = require("./llm");

class LeadStore {
  constructor(filePath) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this._lock = Promise.resolve();
    this._load();
  }

  _load() {
    if (fs.existsSync(this.filePath)) {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      this._data = { leads: raw.leads || [], operations: raw.operations || {} };
    } else {
      this._data = { leads: [], operations: {} };
    }
  }

  // Атомарная запись: сначала временный файл, затем переименование
  _persist() {
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this._data, null, 2), "utf8");
    fs.renameSync(tmp, this.filePath);
  }

  // Хеш содержимого операции: одинаковый operation_id с другим содержимым отклоняется
  argsHash(args) {
    return crypto.createHash("sha256").update(JSON.stringify(args), "utf8").digest("hex");
  }

  // Сериализация операций через «замок»: одновременные запросы выполняются по очереди
  _serialized(fn) {
    const run = this._lock.then(fn);
    // Замыкание ошибки, чтобы цепочка не вставала после отказа
    this._lock = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  // Сохранение черновика. Повтор того же operation_id возвращает существующий lead_id.
  saveLead(operationId, args, record) {
    const hash = this.argsHash(args);
    return this._serialized(() => {
      const known = this._data.operations[operationId];
      if (known) {
        if (known.hash !== hash) {
          throw new SafeError(
            "operation_id уже использован с другим содержимым — операция отклонена.",
            "operation_conflict"
          );
        }
        return { leadId: known.leadId, duplicate: true, created: false };
      }
      const leadId = "LEAD-" + crypto.randomUUID().slice(0, 8);
      this._data.leads.push(Object.assign({ id: leadId, createdAt: new Date().toISOString() }, record));
      this._data.operations[operationId] = { hash, leadId, createdAt: new Date().toISOString() };
      this._persist();
      console.log(`[INFO] Черновик сохранён: ${leadId} (операция ${operationId.slice(0, 8)}…)`);
      return { leadId, duplicate: false, created: true };
    });
  }

  list() {
    return this._data.leads.map((l) => ({
      id: l.id,
      createdAt: l.createdAt,
      product: l.product,
      quantity: l.quantity,
      total_rub: l.total_rub,
      hasQuestions: Array.isArray(l.open_questions) && l.open_questions.length > 0,
    }));
  }

  get(id) {
    return this._data.leads.find((l) => l.id === id) || null;
  }
}

module.exports = { LeadStore };
