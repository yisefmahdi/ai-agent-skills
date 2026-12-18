#!/usr/bin/env node
/**
 * يحوّل ملف Markdown (.md أو .txt) إلى ملف PDF منسّق احترافياً باستخدام JavaScript (Node.js)
 * مع دعم كامل للخطوط العربية والاتجاه RTL والجداول والعناوين عبر محرك Chromium/Edge المدمج في النظام.
 *
 * الاستخدام:
 *   node scripts/export_to_pdf.mjs <input.md> <output.pdf> [--dir rtl|ltr|auto]
 *
 * يطبع JSON على stdout:
 * {
 *   "output_file": "...",
 *   "direction": "rtl" | "ltr",
 *   "bytes": N
 * }
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

function detectDirection(text, forcedDir) {
  if (forcedDir === "rtl" || forcedDir === "ltr") return forcedDir;
  const arabicChars = (text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) || []).length;
  const latinChars = (text.match(/[A-Za-z]/g) || []).length;
  return arabicChars >= latinChars ? "rtl" : "ltr";
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInline(text) {
  let out = escapeHtml(text);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  return out;
}

function markdownToHtmlBody(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push("<hr />");
      i++;
      continue;
    }

    // جدول
    if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      const rows = tableLines
        .map((l) =>
          l
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim())
        )
        .filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c)));

      if (rows.length > 0) {
        html.push("<table>");
        rows.forEach((row, rIdx) => {
          const tag = rIdx === 0 ? "th" : "td";
          html.push(`<tr>${row.map((c) => `<${tag}>${formatInline(c)}</${tag}>`).join("")}</tr>`);
        });
        html.push("</table>");
      }
      continue;
    }

    // عناوين
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const lvl = hMatch[1].length;
      html.push(`<h${lvl}>${formatInline(hMatch[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // اقتباس
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(formatInline(lines[i].trim().replace(/^>\s?/, "")));
        i++;
      }
      html.push(`<blockquote>${quoteLines.join("<br />")}</blockquote>`);
      continue;
    }

    // قائمة نقطية
    if (/^[-*•]\s+/.test(trimmed)) {
      html.push("<ul>");
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        html.push(`<li>${formatInline(lines[i].trim().replace(/^[-*•]\s+/, ""))}</li>`);
        i++;
      }
      html.push("</ul>");
      continue;
    }

    // قائمة مرقمة
    if (/^\d+[.)]\s+/.test(trimmed)) {
      html.push("<ol>");
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        html.push(`<li>${formatInline(lines[i].trim().replace(/^\d+[.)]\s+/, ""))}</li>`);
        i++;
      }
      html.push("</ol>");
      continue;
    }

    html.push(`<p>${formatInline(trimmed)}</p>`);
    i++;
  }

  return html.join("\n");
}

function findBrowserExecutable() {
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        ]
      : process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];

  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error("usage: node scripts/export_to_pdf.mjs <input.md> <output.pdf> [--dir rtl|ltr|auto]");
    process.exit(1);
  }

  const inPath = path.resolve(args[0]);
  const outPath = path.resolve(args[1]);
  const dirFlagIdx = args.indexOf("--dir");
  const forcedDir = dirFlagIdx !== -1 ? args[dirFlagIdx + 1] : "auto";

  if (!fs.existsSync(inPath)) {
    console.error(JSON.stringify({ error: "FILE_NOT_FOUND", message: `الملف غير موجود: ${inPath}` }));
    process.exit(1);
  }

  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    console.error(
      JSON.stringify({
        error: "BROWSER_NOT_FOUND",
        message: "لم يتم العثور على Edge أو Chrome لتوليد ملف PDF.",
      })
    );
    process.exit(1);
  }

  const content = fs.readFileSync(inPath, "utf-8");
  const direction = detectDirection(content, forcedDir);
  const lang = direction === "rtl" ? "ar" : "en";

  const fullHtml = `<!DOCTYPE html>
<html lang="${lang}" dir="${direction}">
<head>
  <meta charset="UTF-8" />
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    body {
      font-family: "Segoe UI", Tahoma, Arial, sans-serif;
      color: #1e293b;
      line-height: 1.75;
      font-size: 13.5px;
      margin: 0;
    }
    h1 { font-size: 22px; color: #1e3a8a; border-bottom: 2px solid #dbeafe; padding-bottom: 6px; margin-top: 0; }
    h2 { font-size: 17px; color: #1d4ed8; margin-top: 20px; margin-bottom: 8px; }
    h3 { font-size: 14.5px; color: #334155; margin-top: 14px; margin-bottom: 6px; }
    p { margin: 0 0 10px; }
    ul, ol { margin: 6px 0 12px; padding-inline-start: 22px; }
    li { margin-bottom: 5px; }
    blockquote {
      margin: 10px 0;
      padding: 10px 14px;
      background: #eff6ff;
      border-inline-start: 4px solid #3b82f6;
      color: #1e40af;
      border-radius: 6px;
    }
    code {
      font-family: Consolas, monospace;
      background: #f1f5f9;
      padding: 1px 5px;
      border-radius: 4px;
      font-size: 12px;
    }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: start; }
    th { background: #eff6ff; color: #1e3a8a; font-weight: 700; }
    hr { border: none; border-top: 1px solid #cbd5e1; margin: 14px 0; }
  </style>
</head>
<body>
${markdownToHtmlBody(content)}
</body>
</html>`;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpHtml = path.join(os.tmpdir(), `student-helper-${Date.now()}.html`);
  fs.writeFileSync(tmpHtml, fullHtml, "utf-8");

  try {
    const fileUrl = `file:///${tmpHtml.replace(/\\/g, "/")}`;
    execFileSync(
      browserExe,
      [
        "--headless",
        "--disable-gpu",
        "--no-sandbox",
        "--no-pdf-header-footer",
        `--print-to-pdf=${outPath}`,
        fileUrl,
      ],
      { stdio: "pipe" }
    );
  } finally {
    if (fs.existsSync(tmpHtml)) fs.unlinkSync(tmpHtml);
  }

  const stat = fs.statSync(outPath);
  console.log(
    JSON.stringify(
      {
        output_file: outPath,
        direction,
        bytes: stat.size,
      },
      null,
      2
    )
  );
}

main();
