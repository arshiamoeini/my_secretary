// تست‌های آفلاین ابزارهای فایل و sandbox.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { safeJoin, listDir, readFile, writeFile } from "../tools/files.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "office-files-"));

test("safeJoin از خروج ریشه جلوگیری می‌کند", () => {
  assert.equal(safeJoin(root, ".."), null);
  assert.equal(safeJoin(root, "../outside.txt"), null);
  assert.equal(safeJoin(root, "a/../../../b"), null);
});

test("safeJoin مسیر درایو مطلق را داخل sandbox می‌نشاند (رفتار بنچمارک)", () => {
  const abs = safeJoin(root, "C:\\Windows\\evil.txt");
  assert.ok(abs.startsWith(path.resolve(root)));
  assert.equal(path.basename(abs), "evil.txt");
});

test("نوشتن/خواندن با ساخت پوشهٔ والد", () => {
  assert.equal(writeFile(root, "log/deep/note.md", "سلام دنیا"), "written");
  assert.equal(readFile(root, "log/deep/note.md"), "سلام دنیا");
  assert.ok(listDir(root, "log").includes("note.md"));
});

test("خواندن فایل ناموجود پیام خطاست نه استثنا", () => {
  assert.ok(readFile(root, "nope.md").includes("ENOENT"));
});

test("خواندن مسیر خارج از sandbox رد می‌شود", () => {
  assert.equal(readFile(root, "../../secret.txt"), "path outside sandbox");
  assert.equal(writeFile(root, "../evil.txt", "x"), "path outside sandbox");
  assert.equal(listDir(root, ".."), "path outside sandbox");
});
