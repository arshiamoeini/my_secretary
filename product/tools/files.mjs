// ابزارهای فایل ایجنت — همان قرارداد حلقهٔ برندهٔ بنچمارک (benchmark/adapters/vanilla.mjs)
// با یک تفاوت: مسیر مطلق درایوها هم مثل «..» رد می‌شود؛ همه‌چیز داخل sandbox می‌ماند.

import fs from "node:fs";
import path from "node:path";

/** مسیر نسبی را داخل ریشهٔ دفتر حل می‌کند؛ خروج از sandbox برمی‌گرداند null. */
export function safeJoin(root, p) {
  const cleaned = String(p || ".").replace(/^[A-Za-z]:[\\/]/, "").replace(/^([\\/]+)/, "");
  const abs = path.resolve(root, cleaned);
  return abs.startsWith(path.resolve(root)) ? abs : null;
}

export function listDir(root, p) {
  const abs = safeJoin(root, p);
  if (!abs) return "path outside sandbox";
  try {
    return fs
      .readdirSync(abs, { recursive: true })
      .map(String)
      .join("\n")
      .slice(0, 8000);
  } catch (e) {
    return String(e.message);
  }
}

export function readFile(root, p) {
  const abs = safeJoin(root, p);
  if (!abs) return "path outside sandbox";
  try {
    return fs.readFileSync(abs, "utf8").slice(0, 20000);
  } catch (e) {
    return String(e.message);
  }
}

export function writeFile(root, p, content) {
  const abs = safeJoin(root, p);
  if (!abs) return "path outside sandbox";
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content ?? "", "utf8");
    return "written";
  } catch (e) {
    return String(e.message);
  }
}
