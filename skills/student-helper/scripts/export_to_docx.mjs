#!/usr/bin/env node
/**
 * يحوّل ملف Markdown (.md أو .txt) إلى مستند Word (.docx) منسّق احترافياً باستخدام JavaScript (docx).
 * يدعم العربية (RTL) والإنجليزية (LTR) تلقائياً، مع العناوين، القوائم، الجداول، والتنسيق الغامق/المائل.
 *
 * الاستخدام:
 *   node scripts/export_to_docx.mjs <input.md> <output.docx> [--dir rtl|ltr|auto]
 *
 * يطبع JSON على stdout:
 * {
 *   "output_file": "...",
 *   "direction": "rtl" | "ltr",
 *   "bytes": N
 * }
 */

import fs from "node:fs";
import path from "node:path";
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";

function detectDirection(text, forcedDir) {
  if (forcedDir === "rtl" || forcedDir === "ltr") return forcedDir;
  const arabicChars = (text.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) || []).length;
  const latinChars = (text.match(/[A-Za-z]/g) || []).length;
  return arabicChars >= latinChars ? "rtl" : "ltr";
}

function parseInlineRuns(text, isRtl, baseOptions = {}) {
  const runs = [];
  // يدعم **غامق** و *مائل* و `كود`
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(
        new TextRun({
          text: text.slice(lastIndex, match.index),
          rightToLeft: isRtl,
          font: isRtl ? "Calibri" : "Calibri",
          ...baseOptions,
        })
      );
    }

    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      runs.push(
        new TextRun({
          text: token.slice(2, -2),
          bold: true,
          rightToLeft: isRtl,
          font: "Calibri",
          ...baseOptions,
        })
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      runs.push(
        new TextRun({
          text: token.slice(1, -1),
          italics: true,
          rightToLeft: isRtl,
          font: "Calibri",
          ...baseOptions,
        })
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      runs.push(
        new TextRun({
          text: token.slice(1, -1),
          font: "Consolas",
          shading: { type: ShadingType.CLEAR, color: "auto", fill: "F1F5F9" },
          ...baseOptions,
        })
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    runs.push(
      new TextRun({
        text: text.slice(lastIndex),
        rightToLeft: isRtl,
        font: "Calibri",
        ...baseOptions,
      })
    );
  }

  if (runs.length === 0) {
    runs.push(new TextRun({ text: "", rightToLeft: isRtl, font: "Calibri", ...baseOptions }));
  }

  return runs;
}

function buildTable(tableLines, isRtl) {
  const parsedRows = tableLines
    .map((line) =>
      line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim())
    )
    .filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c)));

  if (parsedRows.length === 0) return null;

  const colCount = Math.max(...parsedRows.map((r) => r.length));
  const rows = parsedRows.map((cells, rowIdx) => {
    const padded = [...cells];
    while (padded.length < colCount) padded.push("");

    return new TableRow({
      tableHeader: rowIdx === 0,
      children: padded.map(
        (cellText) =>
          new TableCell({
            shading:
              rowIdx === 0
                ? { type: ShadingType.CLEAR, color: "auto", fill: "EFF6FF" }
                : undefined,
            margins: { top: 100, bottom: 100, left: 140, right: 140 },
            children: [
              new Paragraph({
                bidirectional: isRtl,
                alignment: isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
                children: parseInlineRuns(cellText, isRtl, {
                  bold: rowIdx === 0,
                  size: 21,
                }),
              }),
            ],
          })
      ),
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    visuallyRightToLeft: isRtl,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
      left: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
      right: { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" },
      insideVertical: { style: BorderStyle.SINGLE, size: 4, color: "E2E8F0" },
    },
    rows,
  });
}

function markdownToDocxChildren(markdown, isRtl) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const children = [];
  const align = isRtl ? AlignmentType.RIGHT : AlignmentType.LEFT;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // فاصل أفقي
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      children.push(
        new Paragraph({
          border: {
            bottom: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1" },
          },
          spacing: { before: 120, after: 120 },
        })
      );
      i++;
      continue;
    }

    // جدول Markdown
    if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      const tbl = buildTable(tableLines, isRtl);
      if (tbl) {
        children.push(tbl);
        children.push(new Paragraph({ spacing: { after: 120 } }));
      }
      continue;
    }

    // العناوين
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const headingMap = {
        1: HeadingLevel.HEADING_1,
        2: HeadingLevel.HEADING_2,
        3: HeadingLevel.HEADING_3,
      };
      const sizeMap = { 1: 34, 2: 28, 3: 24 };
      const colorMap = { 1: "1E3A8A", 2: "1D4ED8", 3: "334155" };

      children.push(
        new Paragraph({
          heading: headingMap[level],
          bidirectional: isRtl,
          alignment: align,
          spacing: { before: level === 1 ? 260 : 200, after: 100 },
          children: parseInlineRuns(hMatch[2].trim(), isRtl, {
            bold: true,
            size: sizeMap[level],
            color: colorMap[level],
          }),
        })
      );
      i++;
      continue;
    }

    // اقتباس / ملاحظة
    if (trimmed.startsWith(">")) {
      const quoteText = trimmed.replace(/^>\s?/, "");
      children.push(
        new Paragraph({
          bidirectional: isRtl,
          alignment: align,
          shading: { type: ShadingType.CLEAR, color: "auto", fill: "EFF6FF" },
          indent: { left: 240, right: 240 },
          spacing: { before: 80, after: 80 },
          children: parseInlineRuns(quoteText, isRtl, { size: 22, color: "1E40AF" }),
        })
      );
      i++;
      continue;
    }

    // قائمة نقطية
    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      children.push(
        new Paragraph({
          bidirectional: isRtl,
          alignment: align,
          bullet: { level: 0 },
          spacing: { before: 40, after: 60 },
          children: parseInlineRuns(bulletMatch[1], isRtl, { size: 22 }),
        })
      );
      i++;
      continue;
    }

    // قائمة مرقّمة
    const numMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
    if (numMatch) {
      children.push(
        new Paragraph({
          bidirectional: isRtl,
          alignment: align,
          indent: { left: 240, right: 240 },
          spacing: { before: 40, after: 60 },
          children: [
            new TextRun({ text: `${numMatch[1]}. `, bold: true, rightToLeft: isRtl, font: "Calibri", size: 22 }),
            ...parseInlineRuns(numMatch[2], isRtl, { size: 22 }),
          ],
        })
      );
      i++;
      continue;
    }

    // فقرة عادية
    children.push(
      new Paragraph({
        bidirectional: isRtl,
        alignment: align,
        spacing: { before: 60, after: 100, line: 340 },
        children: parseInlineRuns(trimmed, isRtl, { size: 22 }),
      })
    );
    i++;
  }

  return children;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error("usage: node scripts/export_to_docx.mjs <input.md> <output.docx> [--dir rtl|ltr|auto]");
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

  const content = fs.readFileSync(inPath, "utf-8");
  const direction = detectDirection(content, forcedDir);
  const isRtl = direction === "rtl";

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        children: markdownToDocxChildren(content, isRtl),
      },
    ],
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(outPath, buffer);

  console.log(
    JSON.stringify(
      {
        output_file: outPath,
        direction,
        bytes: buffer.length,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(JSON.stringify({ error: "EXPORT_DOCX_FAILED", message: err.message }));
  process.exit(1);
});
