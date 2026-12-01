// Сессии и подтверждения сохранения: локальная сессия в cookie, одноразовые токены,
// актуальность карточки (смена текста сбрасывает возможность использовать старую карточку).
const crypto = require("crypto");

const COOKIE_NAME = "ts_session";
const CONFIRM_TTL_MS = 10 * 60 * 1000; // подтверждение живёт 10 минут

class SessionManager {
  constructor() {
    // state: sessionId -> { cardId, version, messageHash, snapshot, catalogChecked, catalog }
    this.states = new Map();
    // confirms: token -> { sessionId, cardId, version, snapshotHash, expiresAt, used }
    this.confirms = new Map();
  }

  // Разбор и установка cookie (простая локальная сессия, не аккаунт-система)
  parseCookie(req) {
    const header = req.headers.cookie || "";
    const found = header.split(";").map((s) => s.trim()).find((s) => s.startsWith(COOKIE_NAME + "="));
    return found ? decodeURIComponent(found.slice(COOKIE_NAME.length + 1)) : null;
  }

  ensureSession(req, res) {
    let sid = this.parseCookie(req);
    if (!sid || !/^[a-f0-9-]{36}$/.test(sid)) {
      sid = crypto.randomUUID();
      res.setHeader("Set-Cookie", `${COOKIE_NAME}=${sid}; Path=/; HttpOnly; SameSite=Strict`);
    }
    // Ссылка на сессию для маршрутов: cookie мог быть только что создан
    req.sessionId = sid;
    if (!this.states.has(sid)) this.states.set(sid, {});
    return sid;
  }

  getState(sid) {
    return this.states.get(sid) || {};
  }

  // Новая карточка: тот же текст — версия растёт, другой текст — новая карточка
  registerCard(sid, messageHash, snapshot) {
    const st = this.getState(sid);
    if (st.messageHash === messageHash && st.cardId) {
      st.version += 1;
    } else {
      st.cardId = "CARD-" + crypto.randomUUID().slice(0, 8);
      st.version = 1;
      st.messageHash = messageHash;
    }
    st.snapshot = snapshot;
    st.catalogChecked = false;
    st.catalog = null;
    return { cardId: st.cardId, version: st.version };
  }

  // Проверка актуальности карточки для сохранения
  checkCardActual(sid, cardId, version) {
    const st = this.getState(sid);
    if (!st.cardId || st.cardId !== cardId || st.version !== version) {
      return { ok: false, reason: "Карточка устарела: текст сообщения менялся или карточка пересобрана." };
    }
    if (!st.catalogChecked) {
      return { ok: false, reason: "Сначала выполните проверку каталога для этой карточки." };
    }
    return { ok: true, st };
  }

  // Одноразовое серверное подтверждение, привязанное к ID и версии карточки
  issueConfirm(sid, snapshotHash) {
    const st = this.getState(sid);
    const token = crypto.randomBytes(16).toString("hex");
    this.confirms.set(token, {
      sessionId: sid,
      cardId: st.cardId,
      version: st.version,
      snapshotHash,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
      used: false,
    });
    return token;
  }

  // Проверка подтверждения именно этой версии карточки; токен одноразовый
  useConfirm(token, sid, cardId, version, snapshotHash) {
    const c = this.confirms.get(token);
    if (!c) return { ok: false, reason: "Подтверждение не найдено или уже использовано." };
    if (c.used) return { ok: false, reason: "Подтверждение уже использовано." };
    if (c.expiresAt < Date.now()) {
      this.confirms.delete(token);
      return { ok: false, reason: "Подтверждение истекло — запросите сохранение заново." };
    }
    if (c.sessionId !== sid || c.cardId !== cardId || c.version !== version || c.snapshotHash !== snapshotHash) {
      return { ok: false, reason: "Подтверждение относится к другой карточке или её версии." };
    }
    c.used = true;
    this.confirms.delete(token);
    return { ok: true };
  }
}

module.exports = { SessionManager, COOKIE_NAME };
