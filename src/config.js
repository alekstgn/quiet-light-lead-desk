// Конфигурация приложения: чтение .env без вывода секретов.
// Адаптация урока: вместо OPENAI_API_KEY/OPENAI_MODEL используются ZAI_API_KEY/GLM_MODEL.
require("dotenv").config();

const port = Number(process.env.PORT || 3030);

// Ключ может лежать и в старом имени OPENAI_API_KEY — это упрощает перенос настроек.
const apiKey = process.env.ZAI_API_KEY || process.env.OPENAI_API_KEY || "";
const model = process.env.GLM_MODEL || process.env.OPENAI_MODEL || "glm-5.3";

module.exports = { port, apiKey, model };
