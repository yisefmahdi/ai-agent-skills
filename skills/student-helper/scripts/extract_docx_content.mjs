#!/usr/bin/env node
/**
 * يستخرج النص والجداول والصور المضمّنة من ملف Word (.docx) باستخدام JavaScript (JSZip).
 *
 * الاستخدام:
 *   node scripts/extract_docx_content.mjs <input.docx> <output_dir>
 *
 * ينتج:
 *   output_dir/document.txt
 *   output_dir/images/<image_name> (إن وجدت صور مضمّنة)
 *
 * يطبع JSON على stdout:
 * {
 *   "paragraphs_count": N,
 *   "text_file": "...",
 *   "image_paths": [...]
 * }
 */

import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractParagraphText(pXml) {
  const parts = [];
  const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*[^>]*\/>/g;
  let match;
  while ((match = tokenRegex.exec(pXml)) !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]));
    } else if (match[0].startsWith("<w:tab")) {
      parts.push("\t");
    } else {
      parts.push("\n");
    }
  }
  return parts.join("").trim();
}

function extractDocxText(xml) {
  const blocks = [];
  // نمط مبسط يحافظ على ترتيب الفقرات والجداول
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;

  const elementRegex = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  let match;
  while ((match = elementRegex.exec(body)) !== null) {
    const chunk = match[0];
    if (chunk.startsWith("<w:tbl")) {
      const rowRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
      let rowMatch;
      while ((rowMatch = rowRegex.exec(chunk)) !== null) {
        const cells = [];
        const cellRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
        let cellMatch;
        while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
          const cellLines = [];
          const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
          let pMatch;
          while ((pMatch = pRegex.exec(cellMatch[1])) !== null) {
            const t = extractParagraphText(pMatch[1]);
            if (t) cellLines.push(t);
          }
          cells.push(cellLines.join(" ").trim());
        }
        if (cells.some((c) => c.length > 0)) {
          blocks.push(cells.join(" | "));
        }
      }
    } else {
      const text = extractParagraphText(chunk);
      if (text) blocks.push(text);
    }
  }

  return blocks;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error("usage: node scripts/extract_docx_content.mjs <input.docx> <output_dir>");
    process.exit(1);
  }

  const inPath = path.resolve(args[0]);
  const outDir = path.resolve(args[1]);
  const imgDir = path.join(outDir, "images");

  if (!fs.existsSync(inPath)) {
    console.error(JSON.stringify({ error: "FILE_NOT_FOUND", message: `الملف غير موجود: ${inPath}` }));
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const data = fs.readFileSync(inPath);
  const zip = await JSZip.loadAsync(data);

  const docEntry = zip.files["word/document.xml"];
  if (!docEntry) {
    console.error(JSON.stringify({ error: "INVALID_DOCX", message: "لم يتم العثور على word/document.xml" }));
    process.exit(1);
  }

  const xml = await docEntry.async("string");
  const blocks = extractDocxText(xml);

  const outTextPath = path.join(outDir, "document.txt");
  fs.writeFileSync(outTextPath, blocks.join("\n\n"), "utf-8");

  // استخراج أي صور مضمّنة داخل word/media/
  const mediaFiles = Object.keys(zip.files).filter((name) => /^word\/media\/.+$/i.test(name));
  const imagePaths = [];
  if (mediaFiles.length > 0) {
    fs.mkdirSync(imgDir, { recursive: true });
    for (const mediaName of mediaFiles) {
      const entry = zip.files[mediaName];
      if (entry.dir) continue;
      const outImgPath = path.join(imgDir, path.basename(mediaName));
      const buf = await entry.async("nodebuffer");
      fs.writeFileSync(outImgPath, buf);
      imagePaths.push(outImgPath);
    }
  }

  const report = {
    paragraphs_count: blocks.length,
    text_file: outTextPath,
    image_paths: imagePaths,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: "EXTRACT_DOCX_FAILED", message: err.message }));
  process.exit(1);
});
