const express = require("express");
const mysql = require("mysql2");
const axios = require("axios");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHash } = require("crypto");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

app.get("/", (req, res) => {
  res.redirect("/test/");
});

app.get("/admin.html", (req, res) => {
  res.redirect("/admin/");
});

app.get("/review.html", (req, res) => {
  res.redirect("/review/");
});

app.get("/live.html", (req, res) => {
  const params = new URLSearchParams(req.query || {});
  const qs = params.toString();
  res.redirect(qs ? `/live/?${qs}` : "/live/");
});

const PORT = Number(process.env.PORT) || 3000;
const STAFF = ["ianis", "bricheagg"];

// Render/Reverse-proxy friendly (needed for secure cookies behind HTTPS)
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

app.use(
  session({
    name: "gl_admin",
    secret: process.env.SESSION_SECRET || "change_this_secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production"
    }
  })
);

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (e) {
    console.error("Config JSON read error:", e?.message || e);
    return null;
  }
}

const WEBHOOKS_FILE = path.join(__dirname, "webhooks.local.json");
const WEBHOOKS_LOCAL = readJsonIfExists(WEBHOOKS_FILE) || {};
function normalizeBaseUrl(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  return s.replace(/\/+$/, "");
}

const BASE_URL = normalizeBaseUrl(process.env.BASE_URL || WEBHOOKS_LOCAL?.baseUrl) || null;

function getAutomaticLocalBaseUrl() {
  try {
    const interfaces = os.networkInterfaces();
    const candidates = [];
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries || []) {
        if (entry && entry.family === "IPv4" && !entry.internal) {
          candidates.push(entry.address);
        }
      }
    }

    const preferred =
      candidates.find((address) => /^192\.168\./.test(address)) ||
      candidates.find((address) => /^10\./.test(address)) ||
      candidates.find((address) => /^172\.(1[6-9]|2\d|3[01])\./.test(address)) ||
      candidates[0];

    if (preferred) return `http://${preferred}:${PORT}`;
  } catch {}
  return `http://localhost:${PORT}`;
}

function resolveLocalBaseUrl(value) {
  const normalized = normalizeBaseUrl(value);
  if (!normalized || normalized === "auto") return getAutomaticLocalBaseUrl();
  return normalized;
}

const DEFAULT_LOCAL_BASE_URL = resolveLocalBaseUrl(
  process.env.LOCAL_BASE_URL || WEBHOOKS_LOCAL?.localBaseUrl
);

function resolveStaffLocalBaseUrl(value) {
  const normalized = normalizeBaseUrl(value);
  if (!normalized || normalized === "auto") return `http://localhost:${PORT}`;
  return normalized;
}

const STAFF_LOCAL_BASE_URLS = {
  ianis: resolveStaffLocalBaseUrl(
    process.env.LOCAL_LIVE_BASE_URL_IANIS || WEBHOOKS_LOCAL?.localLiveBaseUrls?.ianis
  ),
  bricheagg: resolveStaffLocalBaseUrl(
    process.env.LOCAL_LIVE_BASE_URL_BRICHEAGG || WEBHOOKS_LOCAL?.localLiveBaseUrls?.bricheagg
  )
};

/* 🔴 WEBHOOKS (request + finished + result for each staff) */
const WEBHOOKS = {
  request: {
    ianis:
      process.env.WEBHOOK_IANIS_REQUEST ||
      WEBHOOKS_LOCAL?.request?.ianis ||
      "PUT_WEBHOOK_IANIS_REQUEST",
    bricheagg:
      process.env.WEBHOOK_BRICHEAGG_REQUEST ||
      WEBHOOKS_LOCAL?.request?.bricheagg ||
      "PUT_WEBHOOK_BRICHEAGG_REQUEST"
  },
  finished: {
    ianis:
      process.env.WEBHOOK_IANIS_FINISHED ||
      WEBHOOKS_LOCAL?.finished?.ianis ||
      "PUT_WEBHOOK_IANIS_FINISHED",
    bricheagg:
      process.env.WEBHOOK_BRICHEAGG_FINISHED ||
      WEBHOOKS_LOCAL?.finished?.bricheagg ||
      "PUT_WEBHOOK_BRICHEAGG_FINISHED"
  },
  result: {
    ianis:
      process.env.WEBHOOK_IANIS_RESULT ||
      WEBHOOKS_LOCAL?.result?.ianis ||
      "PUT_WEBHOOK_IANIS_RESULT",
    bricheagg:
      process.env.WEBHOOK_BRICHEAGG_RESULT ||
      WEBHOOKS_LOCAL?.result?.bricheagg ||
      "PUT_WEBHOOK_BRICHEAGG_RESULT"
  }
};

/* DB (optional) */
const db = mysql.createConnection({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "goldenlife"
});
let dbAvailable = false;

db.on("error", (e) => {
  dbAvailable = false;
  console.error("MySQL error:", e?.code || e?.message || e);
});

db.connect((err) => {
  if (err) {
    dbAvailable = false;
    console.error("MySQL unavailable, using file storage fallback.");
    return;
  }
  dbAvailable = true;
  console.log("MySQL connected.");
});

const DATA_DIR =
  (process.env.DATA_DIR || "").trim() ||
  (process.env.NODE_ENV === "production" ? "/var/data" : "");
const FILE_STORE_PATH = path.join(DATA_DIR || __dirname, "applications.json");

function readFileStore() {
  try {
    if (!fs.existsSync(FILE_STORE_PATH)) return [];
    const raw = fs.readFileSync(FILE_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFileStore(apps) {
  try {
    fs.writeFileSync(FILE_STORE_PATH, JSON.stringify(apps, null, 2), "utf8");
  } catch (e) {
    console.error("File store write error:", e?.message || e);
  }
}

function safeNow() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

function insertApplication(row) {
  return new Promise((resolve) => {
    if (dbAvailable) {
      db.query(
        `INSERT INTO applications
          (session_id, user_id, ic_name, ooc_name, ooc_age, target_staff, score, total, percentage, status, answers_json, started_at, finished_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          row.session_id,
          row.user_id,
          row.ic_name,
          row.ooc_name,
          row.ooc_age,
          row.target_staff,
          row.score,
          row.total,
          row.percentage,
          row.status,
          row.answers_json,
          row.started_at,
          row.finished_at
        ],
        (err, result) => {
          if (err) {
            console.error("DB insert error:", err);
            // Fallback to file storage so we always have an id for review links.
            const apps = readFileStore();
            const nextId =
              (apps[0]?.id ? Math.max(...apps.map((a) => a.id || 0)) : 0) + 1;
            const record = { id: nextId, ...row };
            apps.push(record);
            writeFileStore(apps);
            return resolve({ ok: true, id: nextId, file: true, dbError: true });
          }
          resolve({ ok: true, id: result.insertId });
        }
      );
      return;
    }

    const apps = readFileStore();
    const nextId =
      (apps[0]?.id ? Math.max(...apps.map((a) => a.id || 0)) : 0) + 1;
    const record = { id: nextId, ...row };
    apps.push(record);
    writeFileStore(apps);
    resolve({ ok: true, id: nextId, file: true });
  });
}

function listApplications(targetStaff) {
  return new Promise((resolve, reject) => {
    if (dbAvailable) {
      const params = [];
      let where = "";
      if (targetStaff && STAFF.includes(targetStaff)) {
        where = "WHERE target_staff = ?";
        params.push(targetStaff);
      }
      db.query(
        `SELECT id, session_id, user_id, ic_name, ooc_name, ooc_age, target_staff, score, total, percentage, status, started_at, finished_at
         FROM applications
         ${where}
         ORDER BY id DESC
         LIMIT 200`,
        params,
        (e, r) => {
          if (e) return reject(e);
          resolve(r);
        }
      );
      return;
    }

    const apps = readFileStore()
      .filter((a) => !targetStaff || a.target_staff === targetStaff)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, 200)
      .map((a) => ({
        id: a.id,
        session_id: a.session_id,
        user_id: a.user_id,
        ic_name: a.ic_name,
        ooc_name: a.ooc_name,
        ooc_age: a.ooc_age,
        target_staff: a.target_staff,
        score: a.score,
        total: a.total,
        percentage: a.percentage,
        status: a.status,
        started_at: a.started_at,
        finished_at: a.finished_at
      }));
    resolve(apps);
  });
}

function getApplicationById(id) {
  return new Promise((resolve, reject) => {
    if (dbAvailable) {
      db.query(
        `SELECT id, session_id, user_id, ic_name, ooc_name, ooc_age, target_staff, score, total, percentage, status, answers_json, started_at, finished_at
         FROM applications
         WHERE id=?
         LIMIT 1`,
        [id],
        (e, r) => {
          if (e) return reject(e);
          resolve(r?.[0] || null);
        }
      );
      return;
    }

    const apps = readFileStore();
    resolve(apps.find((a) => a.id === id) || null);
  });
}

function updateApplicationStatus(id, status) {
  return new Promise((resolve, reject) => {
    if (dbAvailable) {
      db.query("UPDATE applications SET status=? WHERE id=?", [status, id], (e) => {
        if (e) return reject(e);
        resolve();
      });
      return;
    }

    const apps = readFileStore();
    const idx = apps.findIndex((a) => a.id === id);
    if (idx >= 0) {
      apps[idx].status = status;
      writeFileStore(apps);
    }
    resolve();
  });
}

async function postWebhook(url, content) {
  if (!url || url.startsWith("PUT_WEBHOOK")) return;
  try {
    await axios.post(url, { content });
  } catch (e) {
    console.error("Webhook error:", e?.response?.status || e?.message || e);
  }
}

/* Questions (loaded from regulament.staff.json; NOT randomized) */
const REGULAMENT_FILE = path.join(__dirname, "regulament.staff.json");
const REGULAMENT = readJsonIfExists(REGULAMENT_FILE) || {};
const QUESTIONS = Array.isArray(REGULAMENT.questions) ? REGULAMENT.questions : [];

function pickQuestions(count = 25) {
  // Not randomized: always the same questions in the same order.
  return QUESTIONS.slice(0, count);
}

function getOptionText(question, optionId) {
  const opt = question?.options?.find((o) => o.id === optionId);
  return opt ? opt.text : null;
}

function questionsHash() {
  try {
    const payload = JSON.stringify(QUESTIONS.map((x) => ({ q: x.q, a: x.a })));
    return createHash("sha1").update(payload).digest("hex");
  } catch {
    return "unknown";
  }
}

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    port: PORT,
    questionsCount: QUESTIONS.length,
    questionsHash: questionsHash(),
    regulamentTitle: REGULAMENT?.title || null,
    regulamentVersion: REGULAMENT?.version || null,
    baseUrl: BASE_URL,
    localBaseUrl: DEFAULT_LOCAL_BASE_URL,
    localLiveBaseUrls: STAFF_LOCAL_BASE_URLS,
    links: {
      public: {
        apply: buildApplyUrl(),
        admin: buildAdminUrl()
      },
      local: {
        ianis: `${STAFF_LOCAL_BASE_URLS.ianis}/live/`,
        bricheagg: `${STAFF_LOCAL_BASE_URLS.bricheagg}/live/`
      }
    }
  });
});

/* In-memory live sessions */
const liveSessions = new Map(); // sessionId -> { ... }

function requireAdmin(req, res, next) {
  if (req.session?.admin?.username && STAFF.includes(req.session.admin.username))
    return next();
  res.status(401).json({ error: "unauthorized" });
}

function buildReviewUrl(appId) {
  const base = BASE_URL || DEFAULT_LOCAL_BASE_URL;
  return `${base}/review/?id=${encodeURIComponent(String(appId))}`;
}

function buildApplyUrl() {
  const base = BASE_URL || DEFAULT_LOCAL_BASE_URL;
  return `${base}/test/`;
}

function buildAdminUrl() {
  const base = BASE_URL || DEFAULT_LOCAL_BASE_URL;
  return `${base}/admin/`;
}

function getStaffLocalBaseUrl(staffKey) {
  return STAFF_LOCAL_BASE_URLS[staffKey] || DEFAULT_LOCAL_BASE_URL;
}

function buildLiveUrl(sessionId, staffKey) {
  const base = getStaffLocalBaseUrl(staffKey);
  return `${base}/live/?sessionId=${encodeURIComponent(sessionId)}`;
}

function buildLinkSections(sessionId, staffKey) {
  return {
    public: {
      apply: buildApplyUrl(),
      admin: buildAdminUrl()
    },
    local: {
      staff: staffKey,
      live: buildLiveUrl(sessionId, staffKey)
    }
  };
}

/* Admin auth */
const ADMIN_USERS = {
  ianis: {
    username: "ianis",
    passwordHash: process.env.ADMIN_IANIS_PASS_HASH || null,
    passwordPlainFallback: process.env.ADMIN_IANIS_PASS || "ianis123"
  },
  bricheagg: {
    username: "bricheagg",
    passwordHash: process.env.ADMIN_BRICHEAGG_PASS_HASH || null,
    passwordPlainFallback: process.env.ADMIN_BRICHEAGG_PASS || "bricheagg123"
  }
};

async function verifyPassword(userKey, password) {
  const u = ADMIN_USERS[userKey];
  if (!u) return false;
  if (u.passwordHash) return bcrypt.compare(password, u.passwordHash);
  return password === u.passwordPlainFallback;
}

app.get("/api/admin/me", (req, res) => {
  if (req.session?.admin?.username) return res.json(req.session.admin);
  res.status(401).json({ error: "unauthorized" });
});

app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (!STAFF.includes(username)) return res.status(400).json({ error: "invalid" });

  const ok = await verifyPassword(username, password || "");
  if (!ok) return res.status(401).json({ error: "invalid_credentials" });

  req.session.admin = { username };
  res.json({ ok: true, username });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

/* Start a test session */
app.post("/api/session/start", async (req, res) => {
  const { userId, icName, oocName, oocAge, targetStaff } = req.body || {};

  if (!STAFF.includes(targetStaff))
    return res.status(400).json({ error: "invalid_target_staff" });
  if (!userId || !icName || !oocName || !oocAge)
    return res.status(400).json({ error: "missing_fields" });
  if (QUESTIONS.length < 25)
    return res.status(500).json({ error: "questions_not_configured" });

  const sessionId = crypto.randomBytes(16).toString("hex");
  const selected = pickQuestions(25);

  const createdAt = safeNow();
  liveSessions.set(sessionId, {
    sessionId,
    userId: String(userId),
    icName: String(icName),
    oocName: String(oocName),
    oocAge: String(oocAge),
    targetStaff,
    createdAt,
    updatedAt: createdAt,
    status: "in_progress",
    questions: selected,
    answers: {}
  });

  const links = buildLinkSections(sessionId, targetStaff);
  const msg = [
    "📩 Cineva vrea să dea testul staff cu tine.",
    `👤 User: ${userId} | OOC: ${oocName} | IC: ${icName} | Vârstă: ${oocAge}`,
    `🎯 Target: ${targetStaff}`,
    "",
    "🌐 Linkuri publice",
    `🧪 Test Staff: ${links.public.apply}`,
    `🛡️ Admin Panel: ${links.public.admin}`,
    "",
    `🏠 Link local pentru ${links.local.staff}`,
    `🔴 Live Test: ${links.local.live}`
  ].join("\n");

  await postWebhook(WEBHOOKS.request[targetStaff], msg);

  res.json({
    sessionId,
    targetStaff,
    questions: selected.map((q) => ({
      q: q.q,
      options: Array.isArray(q.options) ? q.options.map((o) => ({ id: o.id, text: o.text })) : []
    }))
  });
});

/* Live progress updates */
app.post("/api/session/progress", (req, res) => {
  const { sessionId, questionIndex, answer } = req.body || {};
  const s = liveSessions.get(sessionId);
  if (!s) return res.status(404).json({ error: "session_not_found" });
  if (s.status !== "in_progress")
    return res.status(400).json({ error: "session_not_active" });

  const idx = Number(questionIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= s.questions.length)
    return res.status(400).json({ error: "invalid_question_index" });
  const q = s.questions[idx];
  const allowed = Array.isArray(q.options) ? q.options.map((o) => o.id) : [];
  if (!allowed.includes(answer)) return res.status(400).json({ error: "invalid_answer" });

  s.answers[idx] = { value: answer, at: safeNow() };
  s.updatedAt = safeNow();
  res.json({ ok: true });
});

/* Finish: save + notify finished to chosen staff only */
app.post("/api/session/finish", (req, res) => {
  const { sessionId } = req.body || {};
  const s = liveSessions.get(sessionId);
  if (!s) return res.status(404).json({ error: "session_not_found" });
  if (s.status !== "in_progress")
    return res.status(400).json({ error: "session_not_active" });

  const total = s.questions.length;
  let score = 0;
  for (let i = 0; i < total; i++) {
    const a = s.answers[i]?.value;
    if (a && a === s.questions[i].correctId) score++;
  }

  const percentage = Math.round((score / total) * 100);
  const finishedAt = safeNow();
  s.status = "finished";
  s.finishedAt = finishedAt;
  s.updatedAt = finishedAt;
  s.score = score;
  s.total = total;
  s.percentage = percentage;

  const answersJson = JSON.stringify(
    s.questions.map((q, i) => ({
      q: q.q,
      correctId: q.correctId,
      correctText: getOptionText(q, q.correctId),
      answerId: s.answers[i]?.value || null,
      answerText: s.answers[i]?.value ? getOptionText(q, s.answers[i]?.value) : null,
      at: s.answers[i]?.at || null
    }))
  );

  (async () => {
    const inserted = await insertApplication({
      session_id: s.sessionId,
      user_id: s.userId,
      ic_name: s.icName,
      ooc_name: s.oocName,
      ooc_age: s.oocAge,
      target_staff: s.targetStaff,
      score,
      total,
      percentage,
      status: "pending",
      answers_json: answersJson,
      started_at: s.createdAt,
      finished_at: finishedAt
    });

    const appId = inserted?.id;
    const msgFinished = [
      "🟡 Cineva tocmai a terminat testul.",
      `👤 User: ${s.userId} | OOC: ${s.oocName} | IC: ${s.icName}`,
      `🎯 Test dat cu: ${s.targetStaff}`,
      `📊 Scor: ${score}/${total} (${percentage}%)`,
      `🛡️ Admin Panel: ${buildAdminUrl()}`,
      appId ? `📝 Vezi testul: ${buildReviewUrl(appId)}` : "📝 Vezi testul: (id lipsă)"
    ].join("\n");

    await postWebhook(WEBHOOKS.finished[s.targetStaff], msgFinished);
    res.json({ ok: true, score, total, percentage });
  })().catch((e) => {
    console.error(e);
    res.status(500).json({ error: "finish_failed" });
  });
});

/* Admin: active live sessions */
app.get("/api/admin/live", requireAdmin, (req, res) => {
  const list = [...liveSessions.values()]
    .filter((s) => s.status === "in_progress")
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .map((s) => ({
      sessionId: s.sessionId,
      userId: s.userId,
      icName: s.icName,
      oocName: s.oocName,
      oocAge: s.oocAge,
      targetStaff: s.targetStaff,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      answeredCount: Object.keys(s.answers).length,
      total: s.questions.length
    }));
  res.json(list);
});

/* Admin: live details */
app.get("/api/admin/live/:sessionId", requireAdmin, (req, res) => {
  const s = liveSessions.get(req.params.sessionId);
  if (!s) return res.status(404).json({ error: "session_not_found" });
  res.json({
    sessionId: s.sessionId,
    userId: s.userId,
    icName: s.icName,
    oocName: s.oocName,
    oocAge: s.oocAge,
    targetStaff: s.targetStaff,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    status: s.status,
    questions: s.questions.map((q) => ({ q: q.q })),
    answers: s.answers
  });
});

/* Admin: applications */
app.get("/api/admin/applications", requireAdmin, (req, res) => {
  const { targetStaff } = req.query;
  listApplications(targetStaff)
    .then((rows) => res.json(rows))
    .catch(() => res.status(500).json({ error: "db_error" }));
});

app.get("/api/admin/application/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "invalid" });
  getApplicationById(id)
    .then((a) => {
      if (!a) return res.status(404).json({ error: "not_found" });
      res.json(a);
    })
    .catch(() => res.status(500).json({ error: "db_error" }));
});

app.post("/api/admin/application/status", requireAdmin, (req, res) => {
  const { id, status } = req.body || {};
  if (!id || (status !== "accepted" && status !== "rejected" && status !== "pending"))
    return res.status(400).json({ error: "invalid" });

  const appId = Number(id);
  (async () => {
    await updateApplicationStatus(appId, status);
    const a = await getApplicationById(appId);

    if (a && (status === "accepted" || status === "rejected")) {
      const msg = [
        "✅ Rezultat final test staff",
        `👤 User: ${a.user_id} | OOC: ${a.ooc_name} | IC: ${a.ic_name}`,
        `🎯 Test dat cu: ${a.target_staff}`,
        `📊 Scor: ${a.score}/${a.total} (${a.percentage}%)`,
        `📌 Status: ${status.toUpperCase()}`
      ].join("\n");
      await postWebhook(WEBHOOKS.result[a.target_staff], msg);
    }

    res.json({ ok: true });
  })().catch((e) => {
    console.error(e);
    res.status(500).json({ error: "db_error" });
  });
});

function listenWithFallback(startPort, maxTries = 20) {
  let tries = 0;
  const tryListen = (p) => {
    const server = app.listen(p, () => {
      console.log(`RUNNING http://localhost:${p}`);
    });
    server.on("error", (err) => {
      if (err && err.code === "EADDRINUSE" && tries < maxTries) {
        tries++;
        const next = p + 1;
        console.log(`Port ${p} in use, trying ${next}...`);
        setTimeout(() => tryListen(next), 150);
        return;
      }
      throw err;
    });
  };
  tryListen(startPort);
}

listenWithFallback(PORT);
