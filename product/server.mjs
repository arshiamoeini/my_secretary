// سرور منشی مجازی — بدون هیچ وابستگی، مثل خود پل.
// استاتیک: public/   |   چت: POST /api/chat با SSE   |   تلفن: /api/phone/*
//
// نکتهٔ امنیتی: این سرور فقط روی 127.0.0.1 گوش می‌دهد و هیچ دروازه‌ای از پل
// تلفنی را باز نمی‌کند — تماس واقعی همیشه تصمیم اپراتور است (PHONE_ALLOW_DIAL).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadProductConfig, applyPhoneEnv, PRODUCT_ROOT } from "./config.mjs";
import { createContext, reactTurn, isLiveReady, newMessages } from "./agent/loop.mjs";
import { mockTurn } from "./agent/mock.mjs";
import * as phone from "./tools/phone.mjs";

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const CHAT_LOG_DIR = path.join(PRODUCT_ROOT, ".tmp", "chats");
const MAX_BODY = 64 * 1024;
const HISTORY_CAP = 40;
const SESSION_CAP = 50;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// ---------- کمکی‌ها ----------

function sendJson(res, code, value) {
  const body = JSON.stringify(value);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw new Error("invalid JSON body");
  }
}

function serveStatic(res, urlPath) {
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const abs = path.join(PUBLIC_DIR, rel);
  if (!abs.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { ok: false, error: "forbidden" });
  fs.readFile(abs, (err, data) => {
    if (err) return sendJson(res, 404, { ok: false, error: "not found" });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(abs).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  });
}

// ---------- برنامه ----------

export function createOfficeServer({ productCfg, ctx, effective }) {
  // effective: { mock: boolean } — حالت مؤثر چت (mock اجباری یا فقدان کلید)
  const sessions = new Map();

  function sessionFor(id) {
    if (id && sessions.has(id)) return sessions.get(id);
    const fresh = { id: id || randomUUID(), messages: newMessages(ctx), updatedAt: Date.now() };
    sessions.set(fresh.id, fresh);
    if (sessions.size > SESSION_CAP) {
      const oldest = [...sessions.values()].sort((a, b) => a.updatedAt - b.updatedAt)[0];
      sessions.delete(oldest.id);
    }
    return fresh;
  }

  function trim(session) {
    const system = session.messages.slice(0, 2).filter((m) => m.role === "system");
    const rest = session.messages.slice(2);
    if (rest.length > HISTORY_CAP) session.messages = [...system, ...rest.slice(-HISTORY_CAP)];
    session.updatedAt = Date.now();
  }

  function chatLog(session, record) {
    try {
      fs.mkdirSync(CHAT_LOG_DIR, { recursive: true });
      fs.appendFileSync(path.join(CHAT_LOG_DIR, `${session.id}.jsonl`), `${JSON.stringify(record)}\n`, "utf8");
    } catch {
      // لاگ چت حیاتی نیست؛ خرابی آن پاسخ را خراب نمی‌کند.
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");

    try {
      // ---- استاتیک ----
      if (!url.pathname.startsWith("/api/")) return serveStatic(res, url.pathname);

      // ---- متا ----
      if (url.pathname === "/api/meta" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          mock: effective.mock,
          simulate: ctx.phoneCfg.simulate,
          model: effective.mock ? null : ctx.model,
          keyPresent: Boolean(ctx.apiKey),
          officeDir: path.basename(ctx.sandbox),
          maxSteps: ctx.maxSteps,
          timeoutMs: ctx.timeoutMs,
        });
      }

      // ---- چت ----
      if (url.pathname === "/api/chat" && req.method === "POST") {
        const body = await readJsonBody(req);
        const message = String(body.message ?? "").trim();
        if (!message) return sendJson(res, 400, { ok: false, error: "message is required" });

        const session = sessionFor(body.sessionId);
        const historyBefore = session.messages.length;
        session.messages.push({ role: "user", content: message });
        trim(session);
        chatLog(session, { at: Date.now(), role: "user", text: message });

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });
        const emit = (event) => {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
          if (event.type === "tool" || event.type === "answer") chatLog(session, { at: Date.now(), ...event });
        };

        const runner = effective.mock
          ? mockTurn({ ctx, messages: session.messages, onEvent: emit })
          : reactTurn({ ctx, messages: session.messages, onEvent: emit });
        const turn = await runner;

        if (turn.error) {
          session.messages.length = historyBefore; // نوبت خراب در تاریخچه نمی‌ماند
        } else if (turn.answer) {
          session.messages.push({ role: "assistant", content: turn.answer });
        }
        trim(session);

        const done = {
          type: "done",
          ok: !turn.error,
          error: turn.error,
          answer: turn.answer,
          steps: turn.steps,
          durationMs: turn.durationMs,
          usage: turn.usage,
          sessionId: session.id,
          mock: effective.mock,
        };
        emit(done);
        return res.end();
      }

      if (url.pathname === "/api/chat/reset" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (body.sessionId) sessions.delete(String(body.sessionId));
        return sendJson(res, 200, { ok: true });
      }

      // ---- تلفن (عبور مستقیم از روی پل؛ هیچ دروازه‌ای اینجا باز نمی‌شود) ----
      if (url.pathname.startsWith("/api/phone/")) {
        const action = url.pathname.slice("/api/phone/".length);
        if (req.method === "GET" && action === "status") return sendJson(res, 200, { ok: true, ...(await phone.status({ config: ctx.phoneCfg, deps: ctx.phoneDeps })) });
        if (req.method === "GET" && action === "readiness") return sendJson(res, 200, { ok: true, ...(await phone.readiness({ config: ctx.phoneCfg, deps: ctx.phoneDeps })) });
        if (req.method === "GET" && action === "log") return sendJson(res, 200, { ok: true, records: phone.callLog(20, { config: ctx.phoneCfg }) });
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const args =
            action === "call" ? { to: body.to, greeting: body.greeting, dry_run: body.dryRun ?? Boolean(ctx.phoneCfg.dryRun) }
            : action === "say" ? { text: body.text }
            : action === "listen" ? { seconds: body.seconds }
            : {};
          const names = { call: "phone_call", say: "phone_say", listen: "phone_listen", hangup: "phone_hangup", status: "phone_status" };
          const name = names[action];
          if (!name) return sendJson(res, 404, { ok: false, error: "unknown phone endpoint" });
          const result = await phone.phoneAction(name, args, { config: ctx.phoneCfg, deps: ctx.phoneDeps });
          return sendJson(res, result.ok ? 200 : 409, { ok: Boolean(result.ok), ...result });
        }
      }

      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: String(e.message || e) });
    }
  });

  return server;
}

// ---------- شروع مستقیم ----------

export function main() {
  const productCfg = loadProductConfig();
  applyPhoneEnv(productCfg);
  const ctx = createContext({ productCfg });
  const effective = { mock: productCfg.mock || !isLiveReady(ctx) };
  const server = createOfficeServer({ productCfg, ctx, effective });
  server.listen(productCfg.port, productCfg.host, () => {
    const { address, port } = server.address();
    console.log(`منشی مجازی دفتر مدرسه — http://${address}:${port}`);
    console.log(`  مغز: ${effective.mock ? "حالت نمایشی (mock)" : ctx.model}`);
    console.log(`  تلفن: ${ctx.phoneCfg.simulate ? "شبیه‌ساز" : "زنده (دروازه‌های پل فعّال)"}`);
    console.log(`  دفتر: ${ctx.sandbox}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
