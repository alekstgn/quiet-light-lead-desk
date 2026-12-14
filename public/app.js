// Клиентская логика «Лид-студии Тихий свет».
// Правила: загрузка примера не вызывает модель; во время запроса кнопки отключены;
// исходный текст не стирается при ошибке; неизвестные значения показываются как «Не указано».
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // Минимальный Markdown-рендер для ответов модели (без внешних библиотек)
  function mdToHtml(src) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const lines = esc(src || "").split(/\r?\n/);
    const out = [];
    let inList = false;
    for (const line of lines) {
      let h = line
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|\s)\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/`([^`]+)`/g, "<code>$1</code>");
      const hm = h.match(/^(#{1,4})\s+(.*)$/);
      const li = h.match(/^\s*[-*]\s+(.*)$/) || h.match(/^\s*\d+\.\s+(.*)$/);
      if (hm) { if (inList) { out.push("</ul>"); inList = false; } out.push("<h3>" + hm[2] + "</h3>"); continue; }
      if (li) { if (!inList) { out.push("<ul>"); inList = true; } out.push("<li>" + li[1] + "</li>"); continue; }
      if (inList) { out.push("</ul>"); inList = false; }
      if (h.trim() === "") out.push("<br>"); else out.push("<p>" + h + "</p>");
    }
    if (inList) out.push("</ul>");
    return out.join("");
  }

  const els = {
    message: $("message"), counter: $("counter"), health: $("health"),
    load: $("btn-load"), sample: $("sample"),
    text: $("btn-text"), card: $("btn-card"), catalog: $("btn-catalog"), save: $("btn-save"),
    error: $("error"), busy: $("busy"),
    textPanel: $("text-panel"), textResult: $("text-result"),
    cardPanel: $("card-panel"), cardStatus: $("card-status"), cardGrid: $("card-grid"), cardMissing: $("card-missing"),
    catalogPanel: $("catalog-panel"), catMsg: $("cat-from-message"), catCat: $("cat-from-catalog"),
    catCalc: $("cat-calc"), catClar: $("cat-clarify"), catExpl: $("cat-explanation"),
    savePanel: $("save-panel"), savePreview: $("save-preview"), confirm: $("btn-confirm"), saveResult: $("save-result"),
    leadsPanel: $("leads-panel"), leadsBody: document.querySelector("#leads-table tbody"), leadDetail: $("lead-detail"),
    how: $("how"),
  };

  let lastCard = null;       // {card, cardId, version}
  let catalogDone = false;   // каталог проверен для текущей карточки
  let pendingConfirm = null; // {operationId, confirmToken, snapshot}
  let busy = false;
  // Одно намерение сохранения на одну версию карточки: повтор кнопки не создаёт дубль
  let saveOperation = null;  // {cardId, version, operationId}

  const STATUS_LABEL = { needs_clarification: "Нужно уточнение", ready_for_review: "Готово к проверке" };
  const NA = "Не указано";

  function setBusy(state) {
    busy = state;
    els.busy.classList.toggle("hidden", !state);
    [els.text, els.card, els.catalog, els.save, els.load].forEach((b) => (b.disabled = state));
    if (!state) {
      els.catalog.disabled = !lastCard;
      els.save.disabled = !(lastCard && catalogDone);
    }
  }

  function showError(msg) {
    els.error.textContent = msg;
    els.error.classList.remove("hidden");
  }

  function clearError() {
    els.error.textContent = "";
    els.error.classList.add("hidden");
  }

  function renderHow(title, meta, extra) {
    if (els.how.textContent.startsWith("Пока нет")) els.how.textContent = "";
    const div = document.createElement("div");
    div.className = "step";
    const usage = meta && meta.usage
      ? `${meta.usage.prompt_tokens ?? "?"} вход. + ${meta.usage.completion_tokens ?? "?"} ответ = ${meta.usage.total_tokens ?? "?"} токенов`
      : "токены не получены";
    div.innerHTML =
      "<b>" + title + "</b><br>" +
      "Модель: <code>" + (meta && meta.model ? meta.model : "-") + "</code> · ID ответа: <code>" +
      (meta && meta.response_id ? meta.response_id : "-") + "</code> · Токены: " + usage +
      (extra ? "<br>" + extra : "");
    els.how.appendChild(div);
  }

  async function api(path, options) {
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data.error && data.error.message) || "Ошибка запроса (" + res.status + ")");
    }
    return data;
  }

  async function post(path, body) {
    return api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  }

  // Состояние настройки: ключ и модель, без секретов
  async function loadHealth() {
    try {
      const h = await api("/api/health");
      els.health.textContent = h.configured
        ? "Ключ настроен · модель " + h.model
        : "Ключ не настроен — заполните .env и перезапустите сервер";
      els.health.className = "health " + (h.configured ? "ok" : "warn");
    } catch (e) {
      els.health.textContent = "Сервер недоступен";
      els.health.className = "health warn";
    }
  }

  // Примеры сообщений: только текст из папки examples, модель не вызывается
  async function loadSamples() {
    try {
      const data = await api("/api/examples");
      els.sample.innerHTML = "";
      data.samples.forEach((s, i) => {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.textContent = s.id.replace(".txt", "").replace(/_/g, " ");
        if (i === 0) opt.selected = true;
        els.sample.appendChild(opt);
      });
    } catch (e) { /* выбор примеров не критичен */ }
  }

  els.message.addEventListener("input", () => {
    els.counter.textContent = els.message.value.length + " / 4000";
  });

  // Загрузка примера: только заполняет поле
  els.load.addEventListener("click", () => {
    const id = els.sample.value;
    const opt = Array.from(els.sample.options).find((o) => o.value === id);
    const btn = Array.from(document.querySelectorAll(".hidden"));
    void btn;
    // Текст примеров берём из загруженного списка; при пустом списке — запросим заново
    if (opt && opt.dataset && opt.dataset.text) {
      els.message.value = opt.dataset.text;
    } else {
      api("/api/examples").then((data) => {
        const s = data.samples.find((x) => x.id === id) || data.samples[0];
        if (s) els.message.value = s.text;
        els.counter.textContent = els.message.value.length + " / 4000";
      }).catch((e) => showError(e.message));
      clearError();
      return;
    }
    els.counter.textContent = els.message.value.length + " / 4000";
    clearError();
  });

  // Этап 1: текстовый ответ
  els.text.addEventListener("click", async () => {
    clearError();
    setBusy(true);
    try {
      const data = await post("/api/text", { message: els.message.value });
      els.textPanel.classList.remove("hidden");
      els.textResult.innerHTML = mdToHtml(data.text);
      renderHow("Текстовый ответ", data.meta);
    } catch (e) {
      showError(e.message + "\nТекст сообщения сохранён.");
    } finally {
      setBusy(false);
    }
  });

  function cell(k, v) {
    return '<div class="cell"><div class="k">' + k + '</div><div class="v">' + (v === null || v === undefined || v === "" ? NA : v) + "</div></div>";
  }

  // Этап 2: карточка
  els.card.addEventListener("click", async () => {
    clearError();
    setBusy(true);
    try {
      const data = await post("/api/card", { message: els.message.value });
      lastCard = data;
      catalogDone = false;
      saveOperation = null; // новая карточка — новое намерение сохранения
      const c = data.card;
      els.cardPanel.classList.remove("hidden");
      els.cardStatus.textContent = STATUS_LABEL[c.status] || c.status;
      els.cardStatus.className = "badge " + (c.status === "needs_clarification" ? "clar" : "ready");
      els.cardGrid.innerHTML =
        cell("Товар", c.product) + cell("Цвет", c.color) + cell("Количество", c.quantity) +
        cell("Бюджет, ₽", c.budget_rub) + cell("Желаемый срок", c.desired_date_text) +
        cell("Контакт", c.contact) + cell("Адрес", c.delivery_address);
      els.cardMissing.innerHTML = "";
      (c.missing_fields || []).forEach((m) => {
        const li = document.createElement("li");
        li.textContent = m;
        els.cardMissing.appendChild(li);
      });
      if (!c.missing_fields.length) els.cardMissing.innerHTML = "<li>Нечего — все сведения присутствуют.</li>";
      els.catalogPanel.classList.add("hidden");
      els.savePanel.classList.add("hidden");
      renderHow("Карточка (JSON-режим + серверная проверка схемы)", data.meta, "Карточка: " + data.cardId + " v" + data.version);
    } catch (e) {
      showError(e.message + "\nТекст сообщения сохранён.");
    } finally {
      setBusy(false);
    }
  });

  const money = (v) => v === null ? NA : v.toLocaleString("ru-RU") + " ₽";

  // Этап 3: каталог
  els.catalog.addEventListener("click", async () => {
    clearError();
    setBusy(true);
    try {
      const data = await post("/api/catalog-check", {});
      catalogDone = true;
      const c = data.item;
      els.catalogPanel.classList.remove("hidden");
      els.catMsg.innerHTML =
        "<li>Товар: " + (lastCard.card.product || NA) + "</li>" +
        "<li>Цвет: " + (lastCard.card.color || NA) + "</li>" +
        "<li>Количество: " + (lastCard.card.quantity ?? NA) + "</li>" +
        "<li>Бюджет: " + money(lastCard.card.budget_rub) + "</li>" +
        "<li>Желаемый срок: " + (lastCard.card.desired_date_text || NA) + "</li>";
      if (data.found) {
        els.catCat.innerHTML =
          "<li>Найден: " + c.product + "</li>" +
          "<li>Цвет: " + c.color + "</li>" +
          "<li>Цена: " + money(c.price_rub) + "</li>" +
          "<li>Остаток: " + c.available_qty + " шт.</li>" +
          "<li>Дата поставки: " + (c.delivery_date || "неизвестна (null)") + "</li>";
      } else {
        els.catCat.innerHTML = "<li>Товар не найден — похожие не подставляются.</li>";
      }
      const calc = data.calc;
      els.catCalc.innerHTML =
        "<li>Сумма: " + money(calc.total_rub) + "</li>" +
        "<li>Сравнение с бюджетом: " + (calc.budget_comparison === "available"
          ? (calc.over_budget_rub > 0 ? "превышение на " + money(calc.over_budget_rub) : "в рамках бюджета")
          : "недоступно (нет бюджета или товара)") + "</li>" +
        "<li>Не хватает: " + (calc.shortage_qty === null ? NA : calc.shortage_qty + " шт.") + "</li>" +
        "<li>Срок поставки: " + (calc.delivery_date ? calc.delivery_date : "не подтверждён") + "</li>" +
        (calc.color_mismatch ? '<li class="warn">Цвет из сообщения расходится с каталогом.</li>' : "");
      const clarify = [];
      if (!data.found) clarify.push("Товара нет в каталоге — уточните название у покупателя.");
      if (calc.shortage_qty > 0) clarify.push("Остатка не хватает: " + calc.shortage_qty + " шт. — согласовать замену или частичную поставку.");
      if (calc.over_budget_rub > 0) clarify.push("Сумма превышает бюджет на " + money(calc.over_budget_rub) + ".");
      if (!calc.delivery_date) clarify.push("Дата поставки не подтверждена — срок согласовать отдельно.");
      (lastCard.card.missing_fields || []).forEach((m) => clarify.push("Нет сведения: " + m + "."));
      els.catClar.innerHTML = clarify.map((x) => "<li>" + x + "</li>").join("") || "<li>Нечего уточнять.</li>";
      els.catExpl.innerHTML = mdToHtml(data.explanation || "");
      els.save.disabled = false;
      els.savePanel.classList.add("hidden");
      renderHow("Функция get_catalog_item (реальный function_call)", data.meta,
        "Функция: <code>get_catalog_item(" + JSON.stringify(data.journal.args) + ")</code> → найдено: " + data.found);
    } catch (e) {
      showError(e.message);
    } finally {
      setBusy(false);
    }
  });

  // Этап 4a: окно подтверждения
  els.save.addEventListener("click", async () => {
    clearError();
    setBusy(true);
    try {
      const data = await post("/api/save-intent", {});
      pendingConfirm = data;
      const s = data.snapshot;
      els.savePanel.classList.remove("hidden");
      els.saveResult.textContent = "";
      els.savePreview.textContent =
        "Проверьте карточку перед сохранением.\n" +
        "Потребность: " + (s.product || NA) + (s.color ? ", " + s.color : "") + ", " + (s.quantity ?? NA) + " шт." +
        "; бюджет " + money(s.budget_rub) + "; срок: " + (s.desired_date_text || NA) + ".\n" +
        "Каталог: цена " + money(s.price_rub) + ", остаток " + (s.available_qty ?? NA) + " шт." +
        "; расчётная сумма " + money(s.total_rub) + ".\n" +
        "Неразрешённые вопросы: " + (s.open_questions.length ? s.open_questions.join(", ") : "нет") + ".\n" +
        "Черновик — не заказ и не резерв. Сохранение требует подтверждения.";
    } catch (e) {
      showError(e.message);
    } finally {
      setBusy(false);
    }
  });

  // Этап 4b: подтверждение и запись
  els.confirm.addEventListener("click", async () => {
    if (!pendingConfirm) return;
    clearError();
    setBusy(true);
    try {
      // Тот же снимок карточки = то же намерение: operation_id переиспользуется,
      // повтор кнопки вернёт ту же запись без дубля (идемпотентность на сервере)
      if (!saveOperation || saveOperation.cardId !== lastCard.cardId || saveOperation.version !== lastCard.version) {
        saveOperation = {
          cardId: lastCard.cardId,
          version: lastCard.version,
          operationId: "op-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10),
        };
      }
      const data = await post("/api/save", { operationId: saveOperation.operationId, confirmToken: pendingConfirm.confirmToken });
      pendingConfirm = null;
      els.savePanel.classList.remove("hidden");
      els.saveResult.textContent =
        "Сохранено: черновик " + data.leadId + (data.duplicate ? " (повтор операции — та же запись, дубль не создан)" : "") +
        "\n" + (data.explanation || ("Примечание: объяснение модели не получено (" + (data.explanationError || "") + "), запись сохранена."));
      renderHow("Сохранение create_lead (после подтверждения)", data.meta,
        "Функция: <code>create_lead</code> → " + data.leadId + (data.duplicate ? " (идемпотентный повтор)" : ""));
      await refreshLeads();
      els.save.disabled = true;
    } catch (e) {
      showError(e.message + "\nТребуется повторное подтверждение — нажмите «Сохранить черновик» снова.");
      els.savePanel.classList.add("hidden");
    } finally {
      setBusy(false);
    }
  });

  async function refreshLeads() {
    const data = await api("/api/leads");
    els.leadsPanel.classList.remove("hidden");
    els.leadsBody.innerHTML = "";
    data.leads.slice().reverse().forEach((l) => {
      const tr = document.createElement("tr");
      tr.innerHTML =
        "<td>" + l.id + "</td><td>" + new Date(l.createdAt).toLocaleString("ru-RU") + "</td><td>" +
        (l.product || NA) + "</td><td>" + (l.quantity ?? NA) + "</td><td>" +
        (l.total_rub === null ? NA : l.total_rub.toLocaleString("ru-RU")) + "</td><td>" +
        (l.hasQuestions ? "есть" : "нет") + "</td>";
      const td = document.createElement("td");
      const btn = document.createElement("button");
      btn.className = "ghost";
      btn.textContent = "Открыть";
      btn.addEventListener("click", async () => {
        const d = await api("/api/leads/" + l.id);
        const lead = d.lead;
        els.leadDetail.classList.remove("hidden");
        els.leadDetail.textContent =
          "Черновик " + lead.id + "\n" +
          "Товар: " + (lead.product || NA) + (lead.color ? ", " + lead.color : "") + "\n" +
          "Количество: " + (lead.quantity ?? NA) + " · Цена: " + money(lead.price_rub) +
          " · Сумма: " + money(lead.total_rub) + "\n" +
          "Бюджет клиента: " + money(lead.budget_rub) +
          (lead.over_budget_rub !== null && lead.over_budget_rub !== undefined ? " · Превышение: " + money(lead.over_budget_rub) : "") + "\n" +
          "Контакт: " + (lead.contact || NA) + " · Адрес: " + (lead.delivery_address || NA) + "\n" +
          "Открытые вопросы: " + (lead.open_questions && lead.open_questions.length ? lead.open_questions.join(", ") : "нет") + "\n" +
          "Статус: " + (lead.status === "needs_clarification" ? "нужно уточнение" : "готово к проверке") +
          " · Заказом не является";
      });
      td.appendChild(btn);
      tr.appendChild(td);
      els.leadsBody.appendChild(tr);
    });
    if (!data.leads.length) {
      els.leadsBody.innerHTML = '<tr><td colspan="7">Пока нет сохранённых черновиков.</td></tr>';
    }
  }

  // Стартовая загрузка: состояние, примеры, список черновиков
  loadHealth();
  loadSamples().then(() => {
    // подтянуть тексты примеров в опции для мгновенной загрузки
    api("/api/examples").then((data) => {
      data.samples.forEach((s) => {
        const opt = Array.from(els.sample.options).find((o) => o.value === s.id);
        if (opt) opt.dataset.text = s.text;
      });
    }).catch(() => {});
  });
  refreshLeads().catch(() => {});
})();
