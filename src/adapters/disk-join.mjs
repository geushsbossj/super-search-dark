// ═══════════════════════════════════════════════════════════════════════
//  ضم أجزاء الأرشيف على الديسك بدل الذاكرة.
//
//  الأجزاء بتتنزّل ملف ملف، وكل جزء بيتلزق في آخر الملف الناتج وبعدين
//  بيتشال. فالذروة على الديسك = حجم المجموعة + أكبر جزء واحد، مش ضعفها.
// ═══════════════════════════════════════════════════════════════════════

import { createReadStream, createWriteStream, rmSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

/**
 * بيلزق الملفات بالترتيب في ملف واحد.
 * @param {string[]} paths  الملفات بالترتيب
 * @param {string} dest     الملف الناتج
 * @param {{removeSource?:boolean}} [o]
 * @returns {Promise<number>} عدد البايتات اللي اتكتبت
 */
export async function concatToFile(paths = [], dest, { removeSource = true } = {}) {
  const out = createWriteStream(dest);
  let bytes = 0;
  try {
    for (const p of paths) {
      const size = statSync(p).size;
      await pipeline(createReadStream(p), out, { end: false });
      bytes += size;
      if (removeSource) rmSync(p, { force: true });
    }
  } finally {
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())));
  }
  return bytes;
}
