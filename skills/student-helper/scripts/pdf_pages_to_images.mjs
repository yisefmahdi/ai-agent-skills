#!/usr/bin/env node
/**
 * يحوّل كل صفحة من ملف PDF إلى صورة PNG منفصلة باستخدام JavaScript (mupdf WASM)،
 * ليقوم النموذج البصري بقراءة كل صفحة كصورة واستخراج النص منها بصرياً (OCR بصري صفحة بصفحة)
 * بدلاً من مكتبات استخراج النص أو أدوات OCR التقليدية.
 *
 * الاستخدام:
 *   node scripts/pdf_pages_to_images.mjs <input.pdf> <output_dir> [dpi]
 *
 * ينتج:
 *   output_dir/page-001.png, output_dir/page-002.png, ...
 * لا يوجد حد أقصى لعدد الصفحات — يعالج الملف كاملاً مهما طال.
 *
 * يطبع JSON على stdout:
 * {
 *   "pages_total": N,
 *   "image_dir": "...",
 *   "images": [".../page-001.png", ...]
 * }
 */

import fs from "node:fs";
import path from "node:path";
import * as mupdf from "mupdf";

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error("usage: node scripts/pdf_pages_to_images.mjs <input.pdf> <output_dir> [dpi]");
    process.exit(1);
  }

  const inPdf = path.resolve(args[0]);
  const outDir = path.resolve(args[1]);
  const dpi = Number(args[2] || 150);

  if (!fs.existsSync(inPdf)) {
    console.error(JSON.stringify({ error: "FILE_NOT_FOUND", message: `الملف غير موجود: ${inPdf}` }));
    process.exit(1);
  }

  if (!Number.isFinite(dpi) || dpi <= 0) {
    console.error(JSON.stringify({ error: "INVALID_DPI", message: `قيمة DPI غير صالحة: ${args[2]}` }));
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const buffer = fs.readFileSync(inPdf);
  let doc;
  try {
    doc = mupdf.Document.openDocument(buffer, "application/pdf");
  } catch (err) {
    console.error(JSON.stringify({ error: "OPEN_FAILED", message: err.message }));
    process.exit(1);
  }

  if (doc.needsPassword()) {
    console.error(
      JSON.stringify({
        error: "PASSWORD_PROTECTED",
        message: "الملف محمي بكلمة سر (مشفّر). يرجى إزالة كلمة السر أولاً قبل المعالجة.",
      })
    );
    process.exit(2);
  }

  const totalPages = doc.countPages();
  const padLength = Math.max(3, String(totalPages).length);
  const scale = dpi / 72;
  const matrix = mupdf.Matrix.scale(scale, scale);
  const images = [];

  for (let i = 0; i < totalPages; i++) {
    const page = doc.loadPage(i);
    const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
    const pngData = pixmap.asPNG();
    const pageNum = String(i + 1).padStart(padLength, "0");
    const outPath = path.join(outDir, `page-${pageNum}.png`);
    fs.writeFileSync(outPath, pngData);
    images.push(outPath);
  }

  const report = {
    pages_total: totalPages,
    dpi,
    image_dir: outDir,
    images,
  };

  console.log(JSON.stringify(report, null, 2));
}

main();
