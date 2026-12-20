// ═══════════════════════════════════════════════════════════════════════
//  استخراج النص من الملفات — بيشتغل على جهازك، مش جوه الوركر.
//  ملف pure (بياخد Buffer ويرجّع نص) عشان يبقى قابل للاختبار لوحده.
//
//  المدعوم من غير أي مكتبات:
//    txt md csv json html xml log  → نص عادي
//    srt vtt                       → ترجمة/كابتشن
//    docx pptx xlsx odt epub       → فك ZIP وقراءة XML
//  المدعوم بأدوات النظام:
//    pdf  → pdftotext (poppler)
//    mp4 mkv mov webm avi → ffmpeg (بس لو فيه ترجمة مدمجة)
// ═══════════════════════════════════════════════════════════════════════

import { inflateRawSync } from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';
import { extractArchive, extractArchiveAtPath, ARCHIVE_EXT, listArchiveNames } from './archive.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, openSync, readSync, closeSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOcrMode, pdfToTextOcr, OCR_LANGS } from './ocr.mjs';
import { transcribeAudio, transcribePath, transcribeEnabled } from './transcribe.mjs';

const TEXT_EXT = ['txt', 'md', 'csv', 'json', 'rtf', 'html', 'htm', 'log', 'xml', 'tsv'];
const SUB_EXT = ['srt', 'vtt', 'ass', 'ssa'];
const ZIP_EXT = ['docx', 'pptx', 'xlsx', 'odt', 'epub'];
const VIDEO_EXT = ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac', 'aac', 'wma', 'amr'];
const isAudio = (e, m) => AUDIO_EXT.includes(String(e || '').toLowerCase()) || String(m || '').toLowerCase().startsWith('audio/');
const isVideo = (e, m) => VIDEO_EXT.includes(String(e || '').toLowerCase()) || String(m || '').toLowerCase().startsWith('video/');

/**
 * مستند الأسماء: اسم الملف + نوعه وحجمه + قايمة اللي جوّه.
 * ده اللي بيتفهرس في مرحلة الأسماء. السطر الأول اسم الملف نفسه، والسطور
 * اللي بعده مسارات المداخل، فأي بحث باسم مدرب أو مجلد جوّه الأرشيف بيلاقيه.
 */
export function entryListDoc({ title = '', ext = '', size = 0, names = [] }) {
  const head = [
    String(title || '').trim(),
    `${String(ext || '').toLowerCase()} · ${(Number(size || 0) / 1e6).toFixed(1)} ميجا · ${names.length} مدخل`,
  ].filter(Boolean).join('\n');
  return `${head}\n${names.join('\n')}`.trim();
}

/**
 * مرحلة الأسماء: قايمة اللي جوّه الأرشيف بس — من غير فكّ ولا قراية أي مدخل.
 * نفس الشكل اللي extractText بيرجّعه، عشان يمشي في نفس مسار الحفظ.
 */
export function extractEntryList({ buffer, path: filePath, ext = '', passwords = [], title = '', size = 0 }) {
  const e = String(ext || '').toLowerCase();
  if (!ARCHIVE_EXT.includes(e)) {
    return { text: '', method: `list(${e})`, files: [], passwordUsed: null, reason: 'مش أرشيف — مفيش قايمة مداخل' };
  }
  const listed = listArchiveNames({ path: filePath, buffer, ext: e, passwords });
  if (!listed.count) throw new Error(listed.reason || 'قايمة الأرشيف مش مقروءة');
  const text = entryListDoc({ title, ext: e, size, names: listed.names });
  return {
    text,
    chars: text.length,
    method: `list(${e})`,
    files: [{ name: '📇', status: 'listed', count: listed.count, folders: listed.folders }],
    passwordUsed: listed.passwordUsed,
  };
}

export function extractText({ buffer, ext, mime = '', passwords = [], slice = false }) {
  const e = String(ext || '').toLowerCase();
  const m = String(mime || '').toLowerCase();

  if (TEXT_EXT.includes(e) || m.startsWith('text/')) {
    return { text: decodeText(buffer), method: 'plain' };
  }
  if (SUB_EXT.includes(e)) {
    return { text: cleanSubtitles(decodeText(buffer)), method: 'subtitles' };
  }
  if (e === 'pdf' || m === 'application/pdf') {
    const plain = { text: pdfToText(buffer), method: 'pdftotext' };
    // ملف ممسوح: pdftotext بيرجع نص فاضي أو سطور قليلة جداً. في مرحلة الـ OCR
    // بنرسم الصفحات ونقراها بدل ما الكتاب يتحسب "خلص" وفيه 23 حرف.
    if (isOcrMode() && String(plain.text || '').trim().length < 200) {
      try {
        const ocr = pdfToTextOcr(buffer);
        if (String(ocr || '').trim().length > String(plain.text || '').length) {
          return { text: ocr, method: `ocr(${OCR_LANGS})` };
        }
      } catch { /* نرجع لنص pdftotext */ }
    }
    return plain;
  }
  if (ARCHIVE_EXT.includes(e)) {
    // أرشيف حقيقي (مش مستند أوفيس): بنفتحه وندخل جواه
    const arc = extractArchive({ buffer, ext: e, passwords });
    if (!arc.text) throw new Error(arc.reason || 'الأرشيف فاضي');
    return { text: arc.text, method: arc.method, files: arc.files, av: arc.av, passwordUsed: arc.passwordUsed };
  }
  if (ZIP_EXT.includes(e)) {
    return { text: officeToText(buffer, e), method: 'zip+xml' };
  }
  if (isVideo(e, m)) {
    return { text: videoSubtitles(buffer, e), method: 'ffmpeg' };
  }
  // ⚠️ الملفات الصوتية كانت بتقع على "نص خام" أو تتخطى، فالمحاضرات اللي
  // صوت بس ما كانش ليها أي مسار للفهرس. التحويل مقفول افتراضيًا (TRANSCRIBE=1
  // هو اللي بيفتحه)، وبيصرف فلوس، فالسقف اليومي بيتحسب قبل كل مقطع.
  // ⚠️ لو التحويل مقفول بنكمّل على السلوك القديم (نص خام لو شكله نص) —
  // ما بنرميش خطأ: ده كان هيحوّل ملفات صوتية من "متخطى" لـ"فشل" من غير داعي.
  if (isAudio(e, m) && transcribeEnabled()) {
    const r = transcribeAudio(buffer, { ext: e || 'mp3' });
    return { text: r.text, method: r.method, transcribe: { chunks: r.chunks, minutes: r.minutes, truncated: r.truncated } };
  }
  // ⚠️ أي امتداد تاني (أو ملف من غير امتداد خالص): قبل كده كان بيرمي
  // "نوع مش مدعوم" والنص بيتضيع في صمت — ده اللي كان بيخلي أرشيف فيه 2826
  // مدخل يرجع بـ 23 حرف. دلوقتي بنقرا البايتات كنص خام لو شكلها نص فعلاً.
  const raw = decodeText(buffer);
  if (looksLikeText(buffer, raw)) return { text: raw, method: 'raw-text' };
  throw new Error(`نوع مش مدعوم للاستخراج: ${e || m || 'غير معروف'}`);
}

/**
 * البايتات دي نص ولا بايناري؟ بنشترط: مفيش بايت صفر، ونسبة الأحرف
 * الغريبة (تحكّم غير المسموح) صغيرة جدًا، ومفيش بدائل كتير من UTF-8.
 * الملفات المضغوطة والبرامج بتفشل في التلاتة، فالضجيج ما بيدخلش الفهرس.
 */
export function looksLikeText(buffer, decoded) {
  const b = Buffer.from(buffer || []);
  if (!b.length) return false;
  const head = b.subarray(0, Math.min(b.length, 8192));
  for (let i = 0; i < head.length; i += 1) if (head[i] === 0) return false;
  const s = String(decoded || '');
  if (s.length < 8) return false;
  const sample = s.slice(0, 8192);
  let odd = 0;
  let bad = 0;
  for (const ch of sample) {
    const c = ch.codePointAt(0);
    if (c === 0xfffd) bad += 1;
    else if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) odd += 1;
  }
  if (bad / sample.length > 0.01) return false;
  return odd / sample.length <= 0.005;
}

/**
 * نفس الاستخراج، بس من ملف على الديسك: للأرشيفات الكبيرة اللي بتتضم هناك.
 * الأرشيف بيتفتح من المسار على طول (مفيش بافر)، وغير الأرشيف بيتقري عادي.
 */
// بايتات أول الملف بتقول نوعه الحقيقي. المجموعات اللي بتتضم من أجزاء بتاخد
// الامتداد من اسم الجزء الأول، وساعات الاسم بيبقى .zip والجوه rar — و7z بيرفض
// يفتحه لو قُلناله zip. بنقرا أول بايتات ونصدّقها بدل الاسم.
export function sniffArchiveExt(path) {
  let head;
  try {
    const fd = openSync(path, 'r');
    try {
      head = Buffer.alloc(512);
      head = head.subarray(0, readSync(fd, head, 0, 512, 0));
    } finally { closeSync(fd); }
  } catch { return ''; }
  const at = (sig, off = 0) => head.length >= off + sig.length && sig.every((b, i) => head[off + i] === b);
  if (at([0x50, 0x4b, 0x03, 0x04]) || at([0x50, 0x4b, 0x05, 0x06]) || at([0x50, 0x4b, 0x07, 0x08])) return 'zip';
  if (at([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return 'rar';
  if (at([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z';
  if (at([0x1f, 0x8b])) return 'gz';
  if (at([0x42, 0x5a, 0x68])) return 'bz2';
  if (at([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return 'xz';
  if (head.length >= 262 && head.subarray(257, 262).toString('latin1') === 'ustar') return 'tar';
  return '';
}


// نص عادي كبير: بنقراه قطعة قطعة ونكتبه على الديسك.
// V8 بيرفض أي سلسلة أكبر من نص جيجا (0x1fffffe8 حرف)، وده اللي كان بيقتل
// كل ملف فوق حوالي نص جيجا. القراءة قطعة قطعة بتقرا الملف كله زي ما هو.
function decodeTextFileToPath(src, dst) {
  const CHUNK = 8 * 1024 * 1024;
  const fd = openSync(src, 'r');
  let chars = 0;
  let enc = 'utf8';
  let skip = 0;
  try {
    const head = Buffer.alloc(2);
    const hn = readSync(fd, head, 0, 2, 0);
    if (hn === 2 && head[0] === 0xff && head[1] === 0xfe) { enc = 'utf16le'; skip = 2; }
    else if (hn === 2 && head[0] === 0xfe && head[1] === 0xff) return 0; // UTF-16 BE: نسيب المسار القديم
    writeFileSync(dst, '');
    const dec = new StringDecoder(enc);
    const buf = Buffer.alloc(CHUNK);
    let pos = skip;
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (!n) break;
      pos += n;
      let out = dec.write(n === CHUNK ? buf : buf.subarray(0, n));
      if (!out) continue;
      if (chars === 0 && out.charCodeAt(0) === 0xfeff) out = out.slice(1);
      appendFileSync(dst, out);
      chars += out.length;
    }
    const tail = dec.end();
    if (tail) { appendFileSync(dst, tail); chars += tail.length; }
  } finally { closeSync(fd); }
  return chars;
}

export function extractTextFromPath({ path, ext, mime = '', passwords = [], selective = false, textPath = null, slice = false, fromIndex = 0 }) {
  const named = String(ext || '').toLowerCase();
  // النوع الحقيقي من البايتات بيكسب لما الاتنين أرشيفات مختلفة (اسم .zip وجوه rar)
  const sniffed = sniffArchiveExt(path);
  const e = ARCHIVE_EXT.includes(named) && sniffed && sniffed !== named ? sniffed : named;
  if (ARCHIVE_EXT.includes(e)) {
    const arc = extractArchiveAtPath({ path, ext: e, passwords, selective, textPath, slice, fromIndex });
    // مؤشر الجزء لازم يطلع مع النتيجة: الرانر بيحفظه عشان
    // الجزء اللي بعده يكمّل من بعد المداخل اللي اتقرت.
    const part = { fromIndex: arc.fromIndex, nextIndex: arc.nextIndex, entriesTotal: arc.entriesTotal };
    // وضع الملف: النص اتكتب على الديسك على طول (مفيش سلسلة واحدة كبيرة)
    if (textPath) {
      if (!arc.chars) throw new Error(arc.reason || 'الأرشيف فاضي');
      return { text: '', textPath, chars: arc.chars, method: arc.method, files: arc.files, av: arc.av, passwordUsed: arc.passwordUsed, ...part };
    }
    if (!arc.text) throw new Error(arc.reason || 'الأرشيف فاضي');
    return { text: arc.text, method: arc.method, files: arc.files, av: arc.av, passwordUsed: arc.passwordUsed, ...part };
  }
  // فيديو/صوت من مسار: الملف ممكن يبقى جيجا، فما ينفعش يتحمّل في الرام عشان
  // التحويل الصوتي. ffmpeg بياخد المسار على طول.
  if (isVideo(e, mime) || isAudio(e, mime)) {
    if (transcribeEnabled()) {
      const r = transcribePath(path, {});
      return { text: r.text, method: r.method, transcribe: { chunks: r.chunks, minutes: r.minutes, truncated: r.truncated } };
    }
    if (isVideo(e, mime)) {
      // الترجمة المدمجة لسه ممكنة من المسار، لكن الاستخراج هنا بيقرا البايتات.
      // (سلوك قديم: الفيديو الكبير بيمشي على مسار البافر.)
    }
  }
  if (textPath && (TEXT_EXT.includes(e) || String(mime).toLowerCase().startsWith('text/'))) {
    const chars = decodeTextFileToPath(path, textPath);
    if (chars) return { text: '', textPath, chars, method: 'plain' };
  }
  return extractText({ buffer: readFileSync(path), ext: e, mime, passwords });
}

export function decodeText(buffer) {
  const b = Buffer.from(buffer);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.slice(2).toString('utf16le');
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.from(b.slice(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const s = b.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function cleanSubtitles(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (/^WEBVTT/i.test(t)) continue;
    if (/^\d+$/.test(t)) continue; // رقم الكيو
    if (t.includes('-->')) continue; // التوقيت
    if (/^NOTE\b/.test(t)) continue;
    const clean = t.replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
    if (!clean) continue;
    if (out.length && out[out.length - 1] === clean) continue; // مكرر
    out.push(clean);
  }
  return out.join(' ');
}

function pdfToText(buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'reven-pdf-'));
  const file = join(dir, 'in.pdf');
  try {
    writeFileSync(file, buffer);
    return execFileSync('pdftotext', ['-enc', 'UTF-8', '-q', file, '-'], {
      maxBuffer: 128 * 1024 * 1024,
      timeout: 120_000,
    }).toString('utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error('pdftotext مش موجود. سطّب poppler (فيه نسخة ويندوز) أو استخدم PDF.js');
    }
    throw new Error(`pdftotext فشل: ${String(err?.message || err).slice(0, 120)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function videoSubtitles(buffer, ext, { allowTranscribe = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reven-vid-'));
  const file = join(dir, `in.${ext || 'mp4'}`);
  try {
    writeFileSync(file, buffer);
    const out = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', file, '-map', '0:s:0', '-f', 'srt', '-'],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    ).toString('utf8');
    const text = cleanSubtitles(out);
    if (!text) throw new Error('مفيش ترجمة مدمجة في الفيديو');
    return text;
  } catch (err) {
    // مفيش ترجمة مدمجة؟ ده مش فشل نهائي لو التحويل الصوتي مفتوح: المحتوى
    // العربي في المكتبة جوه الصوت، مش في ترجمة مدمجة.
    if (allowTranscribe && transcribeEnabled() && err?.code !== 'ENOENT') {
      try {
        const r = transcribeAudio(buffer, { ext: ext || 'mp4' });
        return r.text;
      } catch (terr) {
        throw new Error(`مفيش ترجمة مدمجة، والتحويل الصوتي فشل: ${String(terr?.message || terr).slice(0, 120)}`);
      }
    }
    if (err?.code === 'ENOENT') throw new Error('ffmpeg مش موجود، فمش قادر أطلع الترجمة');
    throw new Error(`مفيش ترجمة مدمجة: ${String(err?.message || err).slice(0, 100)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── ZIP بسيط من غير مكتبات ──
export function unzipEntries(buffer) {
  const buf = Buffer.from(buffer);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('الملف مش ZIP صالح');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();

  for (let i = 0; i < count; i += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');

    if (localOff + 30 <= buf.length) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.slice(start, start + compSize);
      try {
        out.set(name, method === 0 ? data : inflateRawSync(data));
      } catch {
        // مدخل تالف — بنكمل الباقي
      }
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function officeToText(buffer, ext) {
  const entries = unzipEntries(buffer);
  let parts = [];

  const pick = (re) => {
    for (const [name, data] of entries) if (re.test(name)) parts.push(data.toString('utf8'));
  };

  if (ext === 'docx') {
    pick(/^word\/document\.xml$/);
    pick(/^word\/footnotes\.xml$/);
  } else if (ext === 'pptx') {
    for (const [name, data] of [...entries].sort()) {
      if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) parts.push(data.toString('utf8'));
    }
  } else if (ext === 'xlsx') {
    pick(/^xl\/sharedStrings\.xml$/);
    for (const [name, data] of [...entries].sort()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) parts.push(data.toString('utf8'));
    }
  } else if (ext === 'odt') {
    pick(/^content\.xml$/);
  } else if (ext === 'epub') {
    for (const [name, data] of [...entries].sort()) {
      if (/\.x?html?$/i.test(name)) parts.push(data.toString('utf8'));
    }
  }

  if (!parts.length) throw new Error('مفيش محتوى نصي جوه الملف');
  return parts.map(xmlToText).join('\n').trim();
}

export function xmlToText(xml) {
  return String(xml || '')
    .replace(/<\/(w:p|a:p|text:p|p|div|br|tr|si)>/gi, '\n')
    .replace(/<w:tab\/>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
