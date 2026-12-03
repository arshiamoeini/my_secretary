// رابط وب منشی مجازی — RTL فارسی، بدون هیچ وابستگی خارجی.
"use strict";

const $ = (id) => document.getElementById(id);
const chatLog = $("chat-log");
let sessionId = null;

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text ?? "");
  return div.innerHTML;
}

function setBadge(el, text, cls) {
  el.textContent = text;
  el.className = `badge ${cls}`;
}

// ---------- متا و نشان‌ها ----------

async function loadMeta() {
  try {
    const meta = await (await fetch("/api/meta")).json();
    if (meta.mock) {
      setBadge($("badge-brain"), "حالت نمایشی (بدون کلید Aval)", "warn");
    } else {
      setBadge($("badge-brain"), `مغز: ${meta.model}`, "ok");
    }
    setBadge($("badge-phone"), meta.simulate ? "تلفن: شبیه‌ساز" : "تلفن: زنده", meta.simulate ? "ok" : "bad");
  } catch {
    setBadge($("badge-brain"), "سرور در دسترس نیست", "bad");
    setBadge($("badge-phone"), "—", "pending");
  }
}

// ---------- چت ----------

function addUser(text) {
  const el = document.createElement("div");
  el.className = "msg user";
  el.textContent = text;
  chatLog.appendChild(el);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function addBot() {
  const el = document.createElement("div");
  el.className = "msg bot";
  const steps = document.createElement("div");
  steps.className = "steps";
  const body = document.createElement("div");
  body.className = "body";
  el.appendChild(body);
  el.appendChild(steps);
  chatLog.appendChild(el);
  chatLog.scrollTop = chatLog.scrollHeight;
  return { el, body, steps, notes: [] };
}

function noteStep(ui, text) {
  ui.notes.push(text);
  ui.steps.innerHTML = ui.notes.map((n) => escapeHtml(n)).join("<br>");
  chatLog.scrollTop = chatLog.scrollHeight;
}

function addToolDetails(ui, name, result) {
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = `🔧 ${name}`;
  const pre = document.createElement("pre");
  pre.textContent = String(result ?? "").slice(0, 800);
  details.appendChild(summary);
  details.appendChild(pre);
  ui.steps.appendChild(details);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function handleChatEvent(ev, ui) {
  if (ev.type === "model") noteStep(ui, `⏱ گام مدل: ${ev.ms}ms`);
  else if (ev.type === "tool") { noteStep(ui, ""); addToolDetails(ui, ev.name, ev.result); }
  else if (ev.type === "answer") ui.body.textContent = ev.answer || "…";
  else if (ev.type === "error") { ui.body.textContent = `خطا: ${ev.error}`; ui.el.classList.add("err"); }
  else if (ev.type === "done") {
    if (ev.answer) ui.body.textContent = ev.answer;
    else if (!ev.error) ui.body.textContent = "(پاسخی برنگرداند)";
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${ev.steps} گام · ${(ev.durationMs / 1000).toFixed(1)}s · ${ev.usage?.input ?? 0}→${ev.usage?.output ?? 0} توکن${ev.mock ? " · حالت نمایشی" : ""}`;
    ui.el.appendChild(meta);
    sessionId = ev.sessionId || sessionId;
    chatLog.scrollTop = chatLog.scrollHeight;
  }
}

async function sendChat(text) {
  addUser(text);
  $("chat-send").disabled = true;
  const ui = addBot();
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, message: text }),
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 2);
        if (chunk.startsWith("data: ")) {
          try { handleChatEvent(JSON.parse(chunk.slice(6)), ui); } catch { /* رویداد ناقص */ }
        }
      }
    }
  } catch (e) {
    handleChatEvent({ type: "error", error: String(e.message || e) }, ui);
  } finally {
    $("chat-send").disabled = false;
    $("chat-input").focus();
  }
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("chat-input").value.trim();
  if (!text) return;
  $("chat-input").value = "";
  sendChat(text);
});

// ---------- پنل تلفن ----------

function showResult(el, value, isError) {
  el.className = `result-box${isError ? " err" : ""}`;
  el.textContent = JSON.stringify(value, null, 1);
}

async function phonePost(path, body, out) {
  try {
    const res = await fetch(`/api/phone/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const value = await res.json();
    showResult(out, value, !value.ok);
    await refreshStatus();
    return value;
  } catch (e) {
    showResult(out, { error: String(e.message || e) }, true);
    return null;
  }
}

let lastTranscript = "";

async function refreshStatus() {
  try {
    const st = await (await fetch("/api/phone/status")).json();
    $("call-state").textContent = st.state || "—";
    if (st.transcript) lastTranscript = st.transcript;
    $("transcript").textContent = lastTranscript || "—";
  } catch { /* سرور خاموش */ }
  try {
    const lg = await (await fetch("/api/phone/log")).json();
    const records = lg.records || [];
    $("call-log").textContent = records.length
      ? records.map((r) => `${new Date(r.at).toLocaleString("fa-IR")} · ${r.event || "—"} · ${r.to || r.number || "—"} · ${r.ok ? "ok" : r.code || "fail"}`).join("\n")
      : "تماسی ثبت نشده است.";
  } catch { /* سرور خاموش */ }
}

async function refreshReadiness() {
  const box = $("readiness");
  box.textContent = "در حال بررسی…";
  try {
    const rd = await (await fetch("/api/phone/readiness")).json();
    const checks = rd.checks || [];
    const ul = document.createElement("ul");
    for (const c of checks) {
      const li = document.createElement("li");
      li.className = c.skipped ? "skip" : c.ok ? "ok" : "fail";
      li.textContent = `${c.id}: ${c.detail}${c.hint ? ` — ${c.hint}` : ""}`;
      ul.appendChild(li);
    }
    box.textContent = "";
    box.appendChild(ul);
  } catch (e) {
    box.textContent = `بررسی ناموفق: ${e.message}`;
  }
}

$("dial-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const out = $("dial-form").querySelector(".result-box") || (() => {
    const div = document.createElement("div");
    $("dial-form").appendChild(div);
    return div;
  })();
  const to = $("dial-number").value.trim();
  if (!to) { showResult(out, { error: "شماره را وارد کنید" }, true); return; }
  phonePost("call", {
    to,
    greeting: $("dial-greeting").value.trim() || undefined,
    dryRun: $("dial-dryrun").checked,
  }, out);
});

$("btn-say").addEventListener("click", () => {
  const text = $("say-text").value.trim();
  const out = $("btn-say").nextElementSibling?.classList?.contains("result-box")
    ? $("btn-say").nextElementSibling
    : (() => {
      const div = document.createElement("div");
      $("btn-say").parentElement.insertAdjacentElement("afterend", div);
      return div;
    })();
  if (!text) { showResult(out, { error: "متنی وارد کنید" }, true); return; }
  phonePost("say", { text }, out);
});

$("btn-listen").addEventListener("click", () => {
  const out = $("btn-listen").nextElementSibling?.classList?.contains("result-box")
    ? $("btn-listen").nextElementSibling
    : (() => {
      const div = document.createElement("div");
      $("btn-listen").parentElement.insertAdjacentElement("afterend", div);
      return div;
    })();
  phonePost("listen", {}, out);
});

$("btn-hangup").addEventListener("click", () => {
  const out = $("btn-hangup").nextElementSibling?.classList?.contains("result-box")
    ? $("btn-hangup").nextElementSibling
    : (() => {
      const div = document.createElement("div");
      $("btn-hangup").parentElement.insertAdjacentElement("afterend", div);
      return div;
    })();
  phonePost("hangup", {}, out);
});

$("btn-status").addEventListener("click", refreshStatus);
$("btn-readiness").addEventListener("click", refreshReadiness);

// ---------- شروع ----------

loadMeta();
refreshStatus();
