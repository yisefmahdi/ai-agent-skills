#!/usr/bin/env node
/**
 * يستخرج النص والجداول مباشرة من كل شريحة PowerPoint (.pptx) باستخدام JavaScript (JSZip)،
 * ويستخرج أي صور مضمّنة داخل الشرائح إلى مجلد images/ ليتمكن النموذج البصري من قراءتها
 * عند الحاجة (مثلاً الشرائح التي نصها قليل لأن محتواها صورة أو جدول مصوّر).
 *
 * الاستخدام:
 *   node scripts/extract_pptx_content.mjs <input.pptx> <output_dir>
 *
 * ينتج:
 *   output_dir/slides.txt
 *   output_dir/images/slide001_img1.<ext>
 *
 * يطبع JSON على stdout:
 * {
 *   "slides_total": N,
 *   "slides_with_little_text": [أرقام الشرائح شبه الفارغة من النص, 1-indexed],
 *   "image_paths": [...]
 * }
 */

import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

const MIN_CHARS_PER_SLIDE = 15;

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

function extractTextFromParagraphXml(pXml) {
  const texts = [];
  const tRegex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
  let match;
  while ((match = tRegex.exec(pXml)) !== null) {
    texts.push(decodeXmlEntities(match[1]));
  }
  return texts.join("").trim();
}

function extractSlideText(xml) {
  const lines = [];

  // استخراج الجداول أولاً إن وجدت، مع إزالتها لاحقاً حتى لا يتكرر نصها
  let xmlWithoutTables = xml;
  const tableRegex = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/g;
  const tableLines = [];
  let tblMatch;
  while ((tblMatch = tableRegex.exec(xml)) !== null) {
    const tblXml = tblMatch[1];
    const rowRegex = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(tblXml)) !== null) {
      const cells = [];
      const cellRegex = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g;
      let cellMatch;
      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const cellParas = [];
        const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
        let pMatch;
        while ((pMatch = pRegex.exec(cellMatch[1])) !== null) {
          const t = extractTextFromParagraphXml(pMatch[1]);
          if (t) cellParas.push(t);
        }
        cells.push(cellParas.join(" ").trim());
      }
      if (cells.some((c) => c.length > 0)) {
        tableLines.push(cells.join(" | "));
      }
    }
  }
  xmlWithoutTables = xml.replace(tableRegex, "");

  // استخراج بقية الفقرات النصية خارج الجداول
  const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
  let pMatch;
  while ((pMatch = pRegex.exec(xmlWithoutTables)) !== null) {
    const text = extractTextFromParagraphXml(pMatch[1]);
    if (text) lines.push(text);
  }

  if (tableLines.length > 0) {
    lines.push(...tableLines);
  }

  return lines.join("\n").trim();
}

function extractImageTargetsFromRels(relsXml) {
  const targets = [];
  const relRegex = /<Relationship\b[^>]*>/g;
  let match;
  while ((match = relRegex.exec(relsXml)) !== null) {
    const tag = match[0];
    const typeMatch = tag.match(/Type="([^"]+)"/);
    const targetMatch = tag.match(/Target="([^"]+)"/);
    if (typeMatch && targetMatch && typeMatch[1].endsWith("/image")) {
      targets.push(targetMatch[1]);
    }
  }
  return targets;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error("usage: node scripts/extract_pptx_content.mjs <input.pptx> <output_dir>");
    process.exit(1);
  }

  const inPath = path.resolve(args[0]);
  const outDir = path.resolve(args[1]);
  const imgDir = path.join(outDir, "images");

  if (!fs.existsSync(inPath)) {
    console.error(JSON.stringify({ error: "FILE_NOT_FOUND", message: `الملف غير موجود: ${inPath}` }));
    process.exit(1);
  }

  fs.mkdirSync(imgDir, { recursive: true });

  const data = fs.readFileSync(inPath);
  const zip = await JSZip.loadAsync(data);

  // جمع ملفات الشرائح وترتيبها رقمياً
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = Number(a.match(/slide(\d+)\.xml/i)[1]);
      const numB = Number(b.match(/slide(\d+)\.xml/i)[1]);
      return numA - numB;
    });

  const slidesText = [];
  const littleTextSlides = [];
  const imagePaths = [];

  for (let i = 0; i < slideFiles.length; i++) {
    const slideNum = i + 1;
    const slideFile = slideFiles[i];
    const slideXml = await zip.files[slideFile].async("string");
    const slideText = extractSlideText(slideXml);

    if (slideText.length < MIN_CHARS_PER_SLIDE) {
      littleTextSlides.push(slideNum);
    }

    slidesText.push(`--- شريحة ${slideNum} ---\n${slideText}`);

    // استخراج الصور المرتبطة بهذه الشريحة
    const baseName = path.basename(slideFile);
    const relsPath = `ppt/slides/_rels/${baseName}.rels`;
    if (zip.files[relsPath]) {
      const relsXml = await zip.files[relsPath].async("string");
      const targets = extractImageTargetsFromRels(relsXml);
      let imgCount = 0;

      for (const target of targets) {
        // حل المسار النسبي مثل ../media/image1.png إلى ppt/media/image1.png
        const normalizedTarget = path.posix.normalize(path.posix.join("ppt/slides", target));
        const mediaEntry = zip.files[normalizedTarget];
        if (!mediaEntry) continue;

        imgCount += 1;
        const ext = path.extname(normalizedTarget).replace(/^\./, "") || "png";
        const outImgPath = path.join(
          imgDir,
          `slide${String(slideNum).padStart(3, "0")}_img${imgCount}.${ext}`
        );
        const imgBuf = await mediaEntry.async("nodebuffer");
        fs.writeFileSync(outImgPath, imgBuf);
        imagePaths.push(outImgPath);
      }
    }
  }

  const outTextPath = path.join(outDir, "slides.txt");
  fs.writeFileSync(outTextPath, slidesText.join("\n\n"), "utf-8");

  const report = {
    slides_total: slidesText.length,
    text_file: outTextPath,
    slides_with_little_text: littleTextSlides,
    image_paths: imagePaths,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: "EXTRACT_PPTX_FAILED", message: err.message }));
  process.exit(1);
});
