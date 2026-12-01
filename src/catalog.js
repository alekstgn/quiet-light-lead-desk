// Каталог магазина: источник цены и остатка. Наш второй API (локальный endpoint).
// Товары ищутся только здесь; отсутствующий товар не подменяется похожим.
const fs = require("fs");
const path = require("path");

// Нормализация названия: регистр, кавычки, лишние пробелы
function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[«»"'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

class CatalogService {
  constructor(filePath) {
    this.filePath = filePath;
    this._cache = null;
  }

  // Читаем каталог с диска (короткое кеширование не требуется — файл маленький)
  _load() {
    if (!this._cache) {
      this._cache = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    }
    return this._cache;
  }

  // Точный поиск по нормализованному названию товара
  find(productName) {
    const want = normalizeName(productName);
    if (!want) return { found: false };
    const item = this._load().products.find((p) => normalizeName(p.product) === want);
    if (!item) return { found: false };
    // Отдаём копию, чтобы каталог нельзя было изменить по ссылке
    return { found: true, item: JSON.parse(JSON.stringify(item)) };
  }

  // Снимок каталога для проверки неизменности в тестах
  raw() {
    return JSON.parse(JSON.stringify(this._load()));
  }
}

module.exports = { CatalogService, normalizeName };
