// ═══════════════════════════════════════════════════════════════════════
//  فتح الأرشيف: zip / rar / 7z / tar.gz … وأرشيف جوه أرشيف.
//
//  القواعد اللي بنمشي عليها:
//    • بنجرّب الباسورد الفاضي الأول، وبعدين قائمة باسورداته بالترتيب.
//    • عمق الأرشيف محدود (MAX_DEPTH) عشان ما نلفّش في دوامة.
//    • كل أرشيف له سقف وقت، وكل ملف جواه بيتسجل: نجح ولا فشل وليه.
//    • مفيش استثناء بيوقف اللوب: أي فشل بيترجع كسجل، مش throw.
//
//  الباسوردات بتمرّر للأداة على سطر الأوامر (7z مش بياخدها من البيئة)،
//  وده مقبول لأن العملية بتشتغل على جهازك أو جوه الـ job بتاعك بس.
// ═══════════════════════════════════════════════════════════════════════

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { extractText } from './extract-text.mjs';
import { transcribeEnabled, transcribePath } from './transcribe.mjs';

export const ARCHIVE_EXT = ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'cbz', 'cbr'];

const MAX_DEPTH = 2; // أرشيف جوه أرشيف جوه أرشيف: لأ

// ── القراية الانتقائية (للمجموعات الضخمة) ──
// مجموعة 40 جيجا لو فكّيناها كلها بنحتاج 40 جيجا زيادة على الديسك.
// فبنسأل 7z عن قايمة الملفات الأول، وبنفكّ بس الملفات النصية الصغيرة.
const TEXTY_ENTRY_EXT = [
  'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'log', 'ini', 'conf', 'sql', 'srt', 'vtt',
  'eml', 'html', 'htm', 'rtf', 'yml', 'yaml', 'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'epub',
];
// ── إيه اللي مش نص ──
// قبل كده كنا بنقرا امتدادات من قايمة بيضا صغيرة (txt, pdf, docx …)، فأي
// امتداد مش فيها (djvu, mobi, azw3, fb2, doc, chm …) كان بيتخطى في صمت.
// ده سبب "1/2826 ملف": مدخل واحد بس كان امتداده في القايمة.
// دلوقتي العكس: بنستثني الصور والفيديو والصوت والبرامج، وأي حاجة تانية بنقراها.
const BINARY_ENTRY_EXT = [
  'jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'heic', 'ico', 'psd', 'svg',
  'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'm2ts',
  'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'opus', 'amr', 'aiff',
  'exe', 'dll', 'so', 'dylib', 'iso', 'apk', 'jar', 'msi', 'deb', 'rpm', 'dmg',
  'ttf', 'otf', 'woff', 'woff2', 'db', 'sqlite', 'sqlite3',
];

// ── مداخل الفيديو/الصوت جوه الأرشيف ──
// ⚠️ دي كانت بتتخطى قبل أي استخراج (BINARY_ENTRY_EXT)، فكورس جوه أرشيفه دروس
// mp4 كان بيطلع صفر نص: مش الأسماء، مش الصوت، ولا حاجة. والنتيجة إن المحتوى
// العربي اللي في المكتبة كله جوه الصوت مش بيتقرا أبدًا.
// دلوقتي بتتحول لنص **بس** لما TRANSCRIBE=1، وبسقف حجم للمدخل الواحد وعدد
// مداخل لكل أرشيف، والسقف اليومي بيتحسب جوه transcribe.
const AV_ENTRY_EXT = new Set(['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'm2ts',
  'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'opus', 'amr', 'aiff']);
const avMemberMaxBytes = () => Number(process.env.ARCHIVE_AV_MEMBER_MB || 400) * 1024 * 1024;
const avMembersPerArchive = () => Math.max(0, Number(process.env.ARCHIVE_AV_MEMBERS || 3));

// ── وضع التغطية الكاملة ──
// طارق عايز كل حاجة تتقرا. المرحلة التانية بتشغّل الوضع ده بعد ما الطابور
// العادي يفضى، فمعدّل الفهرسة العادي ما بيتأثرش.
let FULL_MODE = true; // التغطية الكاملة هي الافتراضي: كل مدخل بيتقري
export function setFullArchiveMode(on) { FULL_MODE = Boolean(on); }
export function isFullArchiveMode() { return FULL_MODE; }
// سقف زمني وذاكرة لكل ملف: أرشيف واحد ما ياخدش التشغيل كله. لما السقف
// يوصل، بنحفظ اللي اتقرا وبنمشي — والملف اللي بيكرر الفشل بيتساب بعد 3
// محاولات، فالطابور ما بيقفش على أرشيف واحد.
// ── أول شريحة: التغطية قبل العمق ──
// الأرشيف 2-6 جيجا كان بياخد 15-20 دقيقة لحد ما يبقى قابل للبحث، فالمكتبة
// كلها كانت واقفة. الوضع ده بيقرا أول جزء صغير منه (شريحة) ويفهرسه على طول،
// والملف بيتعلّم "محتاج مرور أعمق" ويرجع للطابور بعدين. كل حاجة تبقى قابلة
// للبحث الأول، وبعدين نعمّق.
let SLICE_MODE = false;
export function setSliceMode(on) { SLICE_MODE = Boolean(on); }
export function isSliceMode() { return SLICE_MODE; }
const SLICE_SELECT_BYTES = Number(process.env.ARCHIVE_SLICE_BYTES || 128 * 1024 * 1024);
const SLICE_FILES = Number(process.env.ARCHIVE_SLICE_FILES || 400);
const cap = () => {
  if (SLICE_MODE) {
    return {
      entry: 64 * 1024 * 1024,
      select: SLICE_SELECT_BYTES,
      files: SLICE_FILES,
      total: SLICE_SELECT_BYTES,
      timeout: Number(process.env.ARCHIVE_SLICE_MS || 4 * 60 * 1000),
    };
  }
  return FULL_MODE
    // المرور العميق لازم يخلّص الملف كله: أرشيف 6 جيجا ما كانش بيقدر يخلص في
    // 20 دقيقة/2 جيجا، فكان بيرجع جزئي كل مرة. السقف اتوسّع لـ 45 دقيقة و4
    // جيجا مداخل، والتزامن الكبير مسقوف عند BIG_PARALLEL عشان الديسك.
    ? { entry: 64 * 1024 * 1024, select: 4 * 1024 ** 3, files: 100000, total: 4 * 1024 ** 3, timeout: 45 * 60 * 1000 }
    : { entry: MAX_ENTRY_BYTES, select: MAX_SELECT_BYTES, files: MAX_FILES, total: MAX_TOTAL_BYTES, timeout: TIMEOUT_MS };
};

const MAX_ENTRY_BYTES = 8 * 1024 * 1024; // أقصى حجم لملف واحد نقراه
const MAX_SELECT_BYTES = 2 * 1024 * 1024 * 1024; // أقصى مجموع نقراه من أرشيف واحد
// 40 كانت قليلة: أرشيف فيه 17 ألف مدخل كان بيتقرا منه 40 ملف بس (1.5 مليون
// حرف من نص أكبر بكتير). قِسنا التكلفة: 200 ملف = 36 مللي ثانية و6 ملايين حرف
// على نفس الأرشيف، مقابل 18 مللي ثانية و1.2 مليون عند 40. فالرفع رخيص.
const MAX_FILES = 5000; // أقصى عدد ملفات نستخرجها من أرشيف واحد — كان ٢٠٠ وده اللي كان بيخلّي الملف يلف للأبد
// نفس سقف الاستخراج بالظبط: لو اختارنا أكتر من كده، اللوج بيقول رقم
// واللي بيتقرا فعلاً رقم تاني — وده بيخلّي الأرشيف يبان مقروء وهو مش مقروء
const MAX_SELECT_FILES = MAX_FILES;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
// سقف الأرشيف الواحد. كان 45 ثانية، ولما رفعنا عدد الملفات المقروءة من 40
// لـ 200 بقى أرشيف 3 جيجا بيعدّي الـ 45 ثانية ويتحسب فشل — فبقى 4 دقايق.
const TIMEOUT_MS = 240_000;

export function isArchive(ext) {
  return ARCHIVE_EXT.includes(String(ext || '').toLowerCase());
}

function which(bin) {
  try {
    const out = execFileSync('sh', ['-c', `command -v ${bin}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    return String(out).trim() || null;
  } catch {
    return null;
  }
}

let sevenZip;
/** اسم الأداة اللي لقيناها فعلاً (7z أو 7zz أو 7za) — مش اسم ثابت */
function sevenZipBin() {
  if (sevenZip === undefined) sevenZip = which('7z') || which('7zz') || which('7za') || null;
  return sevenZip;
}
function has7z() {
  return Boolean(sevenZipBin());
}

function tryExtract(file, outDir, password) {
  // 7z بيرجّع 0 لو نجح، و 255 (أو 2) لو الباسورد غلط أو الملف باظ.
  try {
    const args = ['x', '-y', `-o${outDir}`];
    if (password) args.push(`-p${password}`);
    else args.push('-p');
    args.push(file);
    const out = execFileSync(sevenZipBin() || '7z', args, {
      timeout: TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, out: String(out).slice(-2000) };
  } catch (err) {
    const stderr = String(err?.stderr || '');
    const stdout = String(err?.stdout || '');
    const msg = `${stdout}\n${stderr}`.trim() || String(err?.message || err);
    const wrongPassword = /Wrong password|Can not open encrypted|Data Error in encrypted/i.test(msg);
    const timeout = err?.signal === 'SIGTERM' || /ETIMEDOUT/i.test(String(err?.code || ''));
    return {
      ok: false,
      reason: timeout
        ? 'الأرشيف خد وقت أطول من الحد'
        : wrongPassword
          ? 'باسورد غلط'
          : `فشل الفتح: ${msg.split('\n').filter(Boolean).slice(-6).join(' / ').slice(0, 400)}`,
      wrongPassword,
      timeout,
    };
  }
}

/**
 * قايمة اللي جوه الأرشيف من غير ما نفكّه (7z l -slt).
 * @returns {{name:string, size:number, folder:boolean}[]}
 */
function listEntries(file, password = '') {
  // ⚠️ -sccUTF-8 إجباري: من غيره 7z بيطبع أي اسم عربي كـ"؟" (اتقاس ٢٠
  // ديسمبر: «الفصل الأول - مقدمة.txt» طلع "????? ????? - ?????.txt")، فكل
  // أسماء الملفات العربية كانت بتتفهرس كعلامات استفهام والبحث ما بيلاقيهاش.
  const args = ['l', '-slt', '-sccUTF-8', '-y', password ? `-p${password}` : '-p', file];
  const out = execFileSync(sevenZipBin() || '7z', args, {
    timeout: TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).toString('utf8');
  const items = [];
  let cur = {};
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) {
      if (cur.Path) items.push(cur);
      cur = {};
      continue;
    }
    const i = line.indexOf(' = ');
    if (i > 0) cur[line.slice(0, i)] = line.slice(i + 3);
  }
  if (cur.Path) items.push(cur);
  return items
    .filter((it) => it.Path)
    .map((it) => ({
      name: it.Path,
      size: Number(it.Size || 0) || 0,
      folder: it.Folder === '+',
      // 7z بيحط بلوك فوق لكل المداخل بيوصف الأرشيف نفسه (فيه Type).
      // لازم يتشال وإلا اسم الأرشيف على الديسك بيتحسب مدخل جوّاه.
      type: it.Type || '',
    }));
}

/**
 * قايمة اللي جوه الأرشيف من غير ما نفكّه ولا نقرا محتواه — دي "مرحلة الأسماء".
 * الباسورد بيتجرّب بنفس ترتيب الفتح العادي (الفاضي الأول).
 * بترجّع الأسماء بس؛ مفيش نص مستخرج ومفيش مدخل بيتقرا.
 * @returns {{names:string[], count:number, folders:number, passwordUsed:string|null, reason?:string}}
 */
export function listArchiveNames({ path: filePath, buffer, ext = '', passwords = [] }) {
  let tmpDir = null;
  try {
    let target = filePath;
    if (!target) {
      tmpDir = mkdtempSync(join(tmpdir(), 'reven-list-'));
      target = join(tmpDir, `a.${String(ext || 'bin')}`);
      writeFileSync(target, buffer);
    }
    const tries = [''].concat(passwords.filter((p) => p && p.length));
    let lastReason = '';
    for (const pw of tries) {
      try {
        const items = listEntries(target, pw).filter((it) => !it.type);
        if (!items.length) { lastReason = 'الأرشيف فاضي — مفيش مداخل'; continue; }
        return {
          names: items.map((it) => it.name),
          count: items.length,
          folders: items.filter((it) => it.folder).length,
          passwordUsed: pw || null,
        };
      } catch (err) {
        lastReason = String(err?.message || err || '').slice(0, 200);
      }
    }
    return { names: [], count: 0, folders: 0, passwordUsed: null, reason: lastReason || 'قايمة الأرشيف مش مقروءة' };
  } finally {
    if (tmpDir) { try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* مش قاتل */ } }
  }
}

/** \u0628\u064a\u062e\u062a\u0627\u0631 \u0627\u0644\u0645\u0644\u0641\u0627\u062a \u0627\u0644\u0646\u0635\u064a\u0629 \u0627\u0644\u0635\u063a\u064a\u0631\u0629 \u0627\u0644\u0644\u064a \u062a\u0633\u062a\u0627\u0647\u0644 \u0627\u0644\u0642\u0631\u0627\u064a\u0629
 * from: من أنهي مدخل نبدأ — الأرشيف الضخم بيتقرا على أجزاء، وكل جزء بيكمّل من
 *       اللي قبله. من غير المؤشر ده كل مرور كان بيبدأ من أول الأرشيف، فالملف
 *       اللي أكبر من سقف المرور كان بيتقرا منه نفس الجزء للأبد والباقي ما
 *       يتفهرسش أبدًا.
 * next: أول مدخل ما اتقريش لسه (الجزء اللي بعده يبدأ منه). */
export function pickEntries(items = [], { from = 0, allowAv = false, avMaxBytes = null, avLimit = null } = {}) {
  const picked = [];
  let total = 0;
  let avPicked = 0;
  const avCap = Number(avMaxBytes || avMemberMaxBytes());
  const avMax = Number(avLimit === null ? avMembersPerArchive() : avLimit);
  let next = Math.min(Math.max(0, Number(from) || 0), items.length);
  for (let i = next; i < items.length; i += 1) {
    const it = items[i];
    // كل مدخل بيتعدّى (مجلد/باينري/كبير) لازم يحرّك المؤشر، وإلا الجزء اللي
    // بعده يبدأ من نفس المكان وياخد نفس المداخل تاني.
    next = i + 1;
    if (it.folder) continue;
    const ext = extname(it.name).replace('.', '').toLowerCase();
    if (BINARY_ENTRY_EXT.includes(ext)) {
      // فيديو/صوت: بيتاخد بس لو التحويل الصوتي مفتوح، وبسقف حجم وعدد.
      if (!allowAv || !AV_ENTRY_EXT.has(ext)) continue;
      if (Number(it.size || 0) > avCap || avPicked >= avMax) continue;
      if (picked.length >= cap().files) { next = i; break; }
      avPicked += 1;
      picked.push(it.name);
      total += Number(it.size || 0);
      continue;
    }
    if (it.size > cap().entry) continue;
    if (total + it.size > cap().select) { next = i; break; }
    if (picked.length >= cap().files) { next = i; break; }
    picked.push(it.name);
    total += it.size;
  }
  // عدّاد المداخل الصوتية/المرئية في **كل** القايمة، مش المختار بس: ده الرقم
  // اللي بيقول كام ساعة فيديو في المكتبة من غير ما ننزّل ولا نحوّل حاجة.
  let avSeen = 0;
  let avSeenBytes = 0;
  for (const it of items) {
    if (!it || it.folder) continue;
    const ext = extname(it.name).replace('.', '').toLowerCase();
    if (!AV_ENTRY_EXT.has(ext)) continue;
    avSeen += 1;
    avSeenBytes += Number(it.size || 0);
  }
  return {
    names: picked,
    total,
    count: picked.length,
    of: items.filter((x) => !x.folder).length,
    next,
    entries_total: items.length,
    avSeen,
    avSeenBytes,
  };
}

/** بيفكّ ملفات محددة بس من الأرشيف */
function tryExtractSome(file, outDir, password, names) {
  // أرشيف فيه 12 ألف مدخل: أسماء كتير على سطر الأوامر بتعدّي حد طوله،
  // وكمان 7z واحد على 12 ألف اسم بيقعد ساعات. فبنفكّ على دفعات.
  const CHUNK = 600;
  const batchTimeout = Math.min(cap().timeout, 45 * 60 * 1000);
  let okAny = false;
  let firstErr = null;
  let out = '';
  for (let i = 0; i < names.length; i += CHUNK) {
    const batch = names.slice(i, i + CHUNK);
    const args = ['x', '-y', `-o${outDir}`];
    args.push(password ? `-p${password}` : '-p');
    args.push(file);
    // صيغة -i! صريحة: أسماء الملفات كوسائط عادية بتتفسّر غلط في 7-Zip
    // الجديد (بيقراها listfile ويفشل بـ errno=2 على logstester.txt).
    for (const n of batch) args.push(`-i!${n}`);
    try {
      const o = execFileSync(sevenZipBin() || '7z', args, {
        timeout: batchTimeout,
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 8 * 1024 * 1024,
      });
      out += String(o).slice(-2000);
      okAny = true;
    } catch (err) {
      if (!firstErr) firstErr = err;
    }
  }
  if (okAny) return { ok: true, out: out.slice(-2000) };
  if (!firstErr) return { ok: false, reason: 'مفيش مدخلات تتفتح' };
  const err = firstErr;
  {
    const msg = `${String(err?.stdout || '')}\n${String(err?.stderr || '')}`.trim() || String(err?.message || err);
    const wrongPassword = /Wrong password|Can not open encrypted|Data Error in encrypted/i.test(msg);
    const timeout = err?.signal === 'SIGTERM' || /ETIMEDOUT/i.test(String(err?.code || ''));
    return {
      ok: false,
      reason: timeout
        ? 'الأرشيف خد وقت أطول من الحد'
        : wrongPassword
          ? 'باسورد غلط'
          : `فشل الفتح: ${msg.split('\n').filter(Boolean).slice(-6).join(' / ').slice(0, 400)}`,
      wrongPassword,
      timeout,
    };
  }
}

function walk(dir, base = '') {
  const out = [];
  // مجلد الخروج مش موجود معناه إن 7z ما طلّعش حاجة — مش خطأ في الأرشيف.
  // من غير السطرين دول الخطأ بيطلع ENOENT ويغطّي على السبب الحقيقي.
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(full, rel));
    else out.push({ path: full, rel, size: statSync(full).size });
  }
  return out;
}

/**
 * بيفتح أرشيف ويرجّع النص اللي جواه.
 *
 * @param {object} o
 * @param {Buffer} o.buffer
 * @param {string} o.ext
 * @param {string[]} [o.passwords]  الباسوردات بالترتيب (بعد الفاضي)
 * @param {number} [o.depth]
 * @returns {{text:string, method:string, files:object[], passwordUsed:(string|null), reason?:string}}
 */
export function extractArchive({ buffer, ext, passwords = [], depth = 0, slice = false }) {
  const prevSlice = SLICE_MODE;
  if (slice) SLICE_MODE = true;
  try {
    return extractArchiveInner({ buffer, ext, passwords, depth });
  } finally {
    SLICE_MODE = prevSlice;
  }
}

function extractArchiveInner({ buffer, ext, passwords = [], depth = 0 }) {
  // الطريق القديم: بافر → ملف مؤقت → نفس الفتح. الملف المؤقت بيتشال في الآخر.
  const work = mkdtempSync(join(tmpdir(), 'reven-arc-'));
  const zipPath = join(work, `input.${ext || 'bin'}`);
  try {
    writeFileSync(zipPath, Buffer.from(buffer));
    return extractArchiveAtPath({ path: zipPath, ext, passwords, depth });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * نفس الفتح، بس من ملف على الديسك (المجموعات الكبيرة بتتضم هناك).
 * الملف اللي جاي من برّه ما بيتشالش هنا — صاحبه هو اللي بينضفه.
 */
export function extractArchiveAtPath({ path: zipPath, ext, passwords = [], depth = 0, selective = false, textPath = null, slice = false, fromIndex = 0 }) {
  const prevSlice = SLICE_MODE;
  if (slice) SLICE_MODE = true;
  try {
    return extractArchiveAtPathInner({ path: zipPath, ext, passwords, depth, selective, textPath, fromIndex });
  } finally {
    SLICE_MODE = prevSlice;
  }
}

function extractArchiveAtPathInner({ path: zipPath, ext, passwords = [], depth = 0, selective = false, textPath = null, fromIndex = 0 }) {
  const files = [];
  // عدّاد المداخل الصوتية/المرئية: عدد + بايتات + دقايق محوّلة. بيطلع مع
  // النتيجة عشان السقف اليومي يبقى قابل للقياس من برّه (state/av.txt).
  const av = { members: 0, bytes: 0, transcribed: 0, minutes: 0, seen: 0, seenBytes: 0 };
  const work = mkdtempSync(join(tmpdir(), 'reven-arc-'));
  const outDir = join(work, 'out');
  try {
    if (!has7z()) {
      return { text: '', method: 'archive', files, passwordUsed: null, reason: 'مفيش أداة 7z على الجهاز' };
    }

    // قراية انتقائية: نعرف اللي جوه الأول، ونفكّ النصي الصغير بس
    let pick = null;
    if (selective) {
      try {
        // المداخل الصوتية/المرئية بتدخل الاختيار بس لو التحويل الصوتي مفتوح
        // (transcribeEnabled من غير أي اعتماد هنا: بنستوردها من transcribe).
        pick = pickEntries(listEntries(zipPath), { from: fromIndex, allowAv: transcribeEnabled() });
      } catch {
        pick = null; // مش قادرين نقرا القايمة (باسورد مثلاً) → نرجع للفتح الكامل
      }
      if (pick) { av.seen += Number(pick.avSeen || 0); av.seenBytes += Number(pick.avSeenBytes || 0); }
      if (pick && pick.count === 0) {
        return {
          text: '',
          method: `archive(${ext})`,
          files,
          passwordUsed: null,
          reason: `الأرشيف فيه ${pick.of} ملف، ومفيش فيهم ملف نصي تحت ${Math.round(cap().entry / 1048576)} ميجا`,
        };
      }
    }

    // 1) جرّب الفاضي، وبعدين كل باسورد في القائمة
    const tries = [''].concat(passwords.filter((p) => p && p.length));
    let opened = null;
    let lastReason = '';
    let partial = '';
    let attempts = 0;
    for (const pw of tries) {
      attempts += 1;
      rmSync(outDir, { recursive: true, force: true });
      const r = pick && pick.count
        ? tryExtractSome(zipPath, outDir, pw, pick.names)
        : tryExtract(zipPath, outDir, pw);
      if (r.ok) {
        opened = pw;
        break;
      }
      lastReason = r.reason;
      // 7z بيرجّع خطأ لو ملف واحد جوه الأرشيف باظ (اسم طويل، مسار غريب، لينك)
      // وبيسيب الباقي مستخرج على الديسك. اللي طلع بنستخدمه بدل ما نرمي الأرشيف.
      if (!r.wrongPassword && !r.timeout) {
        let got = 0;
        try { got = walk(outDir).length; } catch { got = 0; }
        if (got > 0) {
          opened = pw;
          partial = r.reason;
          break;
        }
      }
      // الفتح الكامل فشل بسبب ملف واحد جوّه الأرشيف (مسار غريب، لينك، اسم
      // مش قانوني): بنجرّب نقرا الملفات النصية بس، عشان الأرشيف ما يضيعش كله
      // بسبب ملف واحد. ده بيشتغل لوحده من غير ما حد يتدخل.
      if (!r.wrongPassword && !r.timeout && !pick) {
        try {
          const sel = pickEntries(listEntries(zipPath));
          if (sel && sel.count) {
            rmSync(outDir, { recursive: true, force: true });
            const r2 = tryExtractSome(zipPath, outDir, pw, sel.names);
            if (r2.ok) {
              pick = sel;
              opened = pw;
              break;
            }
            // الانتقائي فشل: بنجرّب الفتح الكامل بدل ما نسيب الملف
            rmSync(outDir, { recursive: true, force: true });
            const r3 = tryExtract(zipPath, outDir, pw);
            if (r3.ok) {
              pick = null;
              opened = pw;
              break;
            }
            let got = 0;
            try { got = walk(outDir).length; } catch { got = 0; }
            if (got > 0) {
              pick = null;
              opened = pw;
              partial = r3.reason || r2.reason || '';
              break;
            }
            lastReason = `${lastReason} · انتقائي: ${r2.reason || 'فشل'} · كامل: ${r3.reason || 'فشل'}`.slice(0, 400);
          }
        } catch { /* القايمة نفسها مش مقروءة */ }
      }
      if (!r.wrongPassword) break; // مش مشكلة باسورد → بلاش نجرّب الباقي
    }

    if (opened === null) {
      return { text: '', method: 'archive', files, passwordUsed: null, reason: lastReason || 'مش قادر أفتح الأرشيف', attempts };
    }

    // 2) امشي على اللي طلع: أرشيف جوه أرشيف، أو مستند عادي
    const walked = walk(outDir);
    const entries = walked.slice(0, cap().files);
    // اللي فوق السقف بيتسجل، مش بيتشال في صمت
    if (walked.length > entries.length) {
      files.push({ name: '➕', status: 'skipped', count: walked.length - entries.length, reason: 'تعدّينا سقف عدد الملفات' });
    }
    if (partial) files.push({ name: '⚠️', status: 'partial', reason: String(partial).slice(0, 200) });
    const parts = [];
    let chars = 0;
    // ⚠️ حد أقصى للنص: جافاسكريبت ما بتستحملش سلسلة واحدة أكبر من ~512 مليون
    // حرف. أرشيف 10 جيجا بيطلع نص أكبر من كده، و join بيرمي
    // "Invalid string length" بعد ما التنزيل والفتح يخلصوا كله على الفاضي.
    // بنوقف عند الحد وبنقولها صريحة في اللوج بدل ما الكتاب كله يضيع.
    // ⚠️ السقف ده كان بيتطبّق حتى على مسار الكتابة على الديسك، فكل كتاب كبير
    // كان بيتقص عند 250 مليون حرف (الأرقام كانت بتقف عند 248-250 مليون).
    // مع الكتابة على الديسك مفيش سلسلة واحدة في الرام، فمفيش سقف خالص.
    const MAX_CHARS = textPath ? Infinity : Number(process.env.ARCHIVE_MAX_CHARS || 250000000);
    let capped = false;
    let bytes = 0;
    for (const f of entries) {
      if (bytes > cap().total) {
        files.push({ name: f.rel, status: 'skipped', reason: 'تعدّينا سقف الحجم' });
        continue;
      }
      const fext = extname(f.rel).replace('.', '').toLowerCase();
      if (chars >= MAX_CHARS) {
        if (!capped) {
          capped = true;
          files.push({ name: '✂️', status: 'capped', reason: 'وصلنا لحد النص المسموح — الباقي من المداخل ما اتقراش' });
        }
        continue;
      }
      try {
        if (isArchive(fext)) {
          if (depth + 1 > MAX_DEPTH) {
            files.push({ name: f.rel, status: 'skipped', reason: 'أرشيف جوه أرشيف أعمق من الحد' });
            continue;
          }
          const inner = extractArchive({
            buffer: readFileSync(f.path),
            ext: fext,
            passwords,
            depth: depth + 1,
          });
          if (inner.text) {
            // مع الكتابة على الديسك: نص الأرشيف الداخلي لازم يروح الملف كمان،
            // وإلا بيتعدّ في الحروف وبيضيع (أرشيف جوه أرشيف = نص ضايع)
            if (textPath) {
              const it = inner.text;
              const flatIn = it.includes('\n') ? it : it.replace(/([\s\S]{2000})/g, '$1\n');
              appendFileSync(textPath, flatIn.endsWith('\n') ? `${flatIn}\n` : `${flatIn}\n\n`);
            } else {
              parts.push(inner.text);
            }
            chars += inner.text.length;
          }
          files.push({
            name: f.rel,
            status: inner.text ? 'done' : 'failed',
            reason: inner.reason || '',
            chars: inner.text.length,
            nested: true,
          });
          continue;
        }
        // مدخل فيديو/صوت: بيتحول لنص من المسار مباشرة (مش من بافر: مدخل
        // ٤٠٠ ميجا في الرام = موت التشغيل)، والسقف اليومي جوه transcribe.
        if (AV_ENTRY_EXT.has(fext) && transcribeEnabled()) {
          const tr = transcribePath(f.path, { log: (m) => files.push({ name: '🔉', status: 'note', reason: String(m).slice(0, 120) }) });
          bytes += f.size;
          av.members += 1;
          av.bytes += Number(f.size || 0);
          av.minutes += Number(tr.minutes || 0);
          if (tr.text && tr.text.trim()) {
            av.transcribed += 1;
            if (textPath) appendFileSync(textPath, tr.text.endsWith('\n') ? tr.text : `${tr.text}\n`);
            else parts.push(tr.text);
            chars += tr.text.length;
            files.push({ name: f.rel, status: 'transcribed', chars: tr.text.length, method: tr.method });
          } else {
            files.push({ name: f.rel, status: 'failed', reason: 'الصوت ما طلعش كلام' });
          }
          continue;
        }
        const { text, method } = extractText({ buffer: readFileSync(f.path), ext: fext });
        bytes += f.size;
        if (text && text.trim()) {
          if (textPath) {
            // كتابة على الديسك على طول: مفيش سلسلة واحدة كبيرة، فمفيش حد أقصى
            // نص من غير أي سطر جديد (JSON أو HTML كله سطر واحد) كان بيتحفظ
            // سطر واحد بملايين الحروف، والفهرس ما كانش بيوصله. بنكسره سطور.
            const flat = text.includes('\n') ? text : text.replace(/([\s\S]{2000})/g, '$1\n');
            appendFileSync(textPath, flat.endsWith('\n') ? `${flat}\n` : `${flat}\n\n`);
            chars += text.length;
            files.push({ name: f.rel, status: 'done', chars: text.length, method });
            continue;
          }
          const room = MAX_CHARS - chars;
          const cut = text.length > room ? text.slice(0, Math.max(0, room)) : text;
          parts.push(cut);
          chars += cut.length;
          if (cut.length < text.length) capped = true;
          files.push({ name: f.rel, status: 'done', chars: text.length, method });
        } else {
          files.push({ name: f.rel, status: 'failed', reason: 'مفيش نص مفهوم' });
        }
      } catch (err) {
        files.push({ name: f.rel, status: 'failed', reason: String(err?.message || err).slice(0, 160) });
      }
    }

    const part = pick ? { fromIndex: Number(fromIndex) || 0, nextIndex: pick.next, entriesTotal: pick.entries_total } : {};
    const method = pick && pick.count ? `archive(${ext} · ${pick.count}/${pick.of} ملف${part.fromIndex ? ` · جزء من ${part.fromIndex}` : ''})` : `archive(${ext})`;
    if (textPath) {
      return { text: '', textPath, chars, method, files, av, passwordUsed: opened || null, attempts, ...part };
    }
    return {
      text: parts.join('\n\n'),
      method,
      files,
      av,
      passwordUsed: opened || null,
      attempts,
      ...part,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
