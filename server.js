// Точка входа «Лид-студия Тихий свет».
// Локальное приложение: сервер читает .env при запуске и раздаёт только папку public.
const { createApp } = require("./src/app");
const config = require("./src/config");

const app = createApp();
const port = config.port;

app.listen(port, "127.0.0.1", () => {
  // Логирование запуска без секретов
  console.log(
    `[INFO] Лид-студия «Тихий свет» запущена: http://127.0.0.1:${port} ` +
      `(ключ: ${config.apiKey ? "настроен" : "нет"}, модель: ${config.model})`
  );
  if (!config.apiKey) {
    console.log(
      "[INFO] Ключ API не настроен — заполните .env (см. .env.example) и перезапустите сервер. " +
        "Кнопки вызова модели покажут понятное состояние ошибки."
    );
  }
});
