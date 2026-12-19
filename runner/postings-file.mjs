// ملف البوستنجز: فهرس الكلمات على الديسك، بحث ثنائي، من غير ذاكرة مقيمة.
//
// ليه: الفهرس الكامل (٣٣٣ مليون مدخل على الكوربس الحالي) = ٢.٦٦ جيجا على
// ٨ بايت للمدخل. في الذاكرة بيتحمل، بس بيتعاد بناؤه كل تشغيل وبياخد ٣٠-٦٠
// ثانية. على الديسك نفس الحجم، والاستعلام بياخد ~٢٨ قراءة صغيرة (تحت مللي)،
// ومفيش ذاكرة مقيمة خالص.
//
// الشكل: ملف واحد مرتّب، سجلات ثابتة ٨ بايت (Float64LE):
//     hash32(الكلمة) × 2^20 + رقم المجموعة
// والمجموعة = الملف (أو حزمة قطع لو الخريطة مش معروفة).
//
// التحديث: الملف الكبير ما بيتعدلش. كل تشغيل بيكتب ملف دلتا صغير مرتّب،
// والاستعلام بيدوّر في الاتنين (LSM). الدمج بيحصل في مهمة ضغط منفصلة.
import { closeSync, openSync, readSync, writeSync, fstatSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const RECORD_BYTES = 8;
const READ_BLOCK = 64 * 1024;

/** بيكتب مصفوفة سجلات مرتّبة في ملف. بيرجّع عدد السجلات. */
export function writePostingsFile(path, values) {
  const arr = values instanceof Float64Array ? values : Float64Array.from(values);
  // الترتيب شرط البحث الثنائي: الملف غير المرتّب = نتائج ناقصة في صمت.
  arr.sort();
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'w');
  try {
    const buf = Buffer.allocUnsafe(arr.length * RECORD_BYTES);
    for (let i = 0; i < arr.length; i += 1) buf.writeDoubleLE(arr[i], i * RECORD_BYTES);
    let off = 0;
    while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
  } finally { closeSync(fd); }
  return arr.length;
}

/**
 * قارئ ملف بوستنجز: بحث ثنائي على الديسك.
 * مفيش تحميل للملف كله — قراءة ٨ بايت في كل خطوة.
 */
export function openPostingsFile(path) {
  if (!existsSync(path)) return null;
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  const count = Math.floor(size / RECORD_BYTES);
  const one = Buffer.alloc(RECORD_BYTES);
  const block = Buffer.allocUnsafe(READ_BLOCK);

  function at(i) {
    if (i < 0 || i >= count) return NaN;
    readSync(fd, one, 0, RECORD_BYTES, i * RECORD_BYTES);
    return one.readDoubleLE(0);
  }

  /** أول موضع قيمته ≥ target. */
  function lowerBound(target) {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at(mid) < target) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /** المجموعات اللي ليها نفس الهاش: [start, end) في الملف. */
  function range(base) {
    const start = lowerBound(base);
    let end = start;
    // القيم المتساوية قريبة، فبنقرا كتلة واحدة ونعدّ جواها.
    const n = Math.min(READ_BLOCK / RECORD_BYTES, count - start);
    if (n <= 0) return { start, end: start };
    readSync(fd, block, 0, n * RECORD_BYTES, start * RECORD_BYTES);
    let i = 0;
    while (i < n && block.readDoubleLE(i * RECORD_BYTES) < base + (1 << 20)) { i += 1; end += 1; }
    // لو الكتلة كلها جوه النطاق (حالة كلمة شائعة جدًا) بنكمّل بالقراءة المباشرة.
    while (end < count && at(end) < base + (1 << 20)) end += 1;
    return { start, end };
  }

  /** مجموعات كلمة واحدة. */
  function lookup(wordHash) {
    const base = wordHash * (1 << 20);
    const { start, end } = range(base);
    const out = [];
    for (let i = start; i < end; i += 1) out.push(at(i) - base);
    return out;
  }

  return {
    count, size, path, lookup, range, at, lowerBound,
    close: () => closeSync(fd),
  };
}

/**
 * دمج ملفات مرتّبة في ملف واحد (الضغط). الملفات الصغيرة بتتحمّل، الكبيرة
 * بتتقري على دفعات — الدمج نفسه خطي.
 */
export function mergePostingsFiles(outPath, paths) {
  const readers = paths.map((p) => openPostingsFile(p)).filter(Boolean);
  const total = readers.reduce((a, r) => a + r.count, 0);
  const out = new Float64Array(total);
  let k = 0;
  for (const r of readers) {
    for (let i = 0; i < r.count; i += 1) out[k++] = r.at(i);
    r.close();
  }
  return writePostingsFile(outPath, out);
}
