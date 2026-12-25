// ═══════════════════════════════════════════════════════════════════════
//  كوربس النص الكامل: كل سطر من كل ملف، مفهرس، ومحفوظ بين التشغيلات.
//
//  ليه؟ لأن النص اللي بيتستخرج كان بيتعدّ وبعدين يتشال، فالبحث كان شايف
//  أول 1200 حرف من كل ملف بس. هنا بنحفظ النص كله ونفهره سطر سطر.
//
//  الشكل: "قطعة" (segment) = داتابيز SQLite مستقلة فيها جدول سطور + فهرس
//  FTS5 عليه. القطعة بتتحفظ مشفّرة على GitHub Releases (مش جوّه الريبو،
//  عشان حجم الريبو ما يتضخّمش)، والبوت بينزّلها أول ما يشتغل ويفتحها
//  للقراية. البحث بيسأل كل القطع وبيجمع النتايج.
//
//  الإضافة تدريجية: الملفات الجديدة بتتضاف على آخر قطعة وهي شغالة، وأول
//  ما القطعة تكبر بتتقفل وتتحفظ، واللي بعدها بيفتح قطعة جديدة.
// ═══════════════════════════════════════════════════════════════════════

import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { normalizeAr, searchTokens } from '../src/core/normalize.js';
import { join } from 'node:path';
import { gunzipSync, createGunzip } from 'node:zlib';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createFilter, addText, toBase64, fromBase64, mayContain, saturated, indexable } from '../src/core/fingerprint.mjs';
import { pickPiecesByBytes, PIECE_MAX_BYTES } from './piece-pick.mjs';
import { WI_MIN_COUNT } from './wordindex.mjs';
import { gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';

// ضغط القطعة (70-120 ميجا) كان بيعمل gzipSync على الـ thread الرئيسي: ثواني
// كاملة البوت فيها مش بيرد على أي رسالة. النسخة غير المتزامنة بتفضّي الـ
// event loop، فالردود ما بتستناش الفهرسة.
const gzipAsync = promisify(gzipCb);

const DEFAULT_SEG_MAX = 120 * 1024 * 1024; // 120 ميجا للقطعة قبل ما نقفلها
const MAX_LINE = 4000; // أطول سطر بنحفظه (سطر أطول بيتقص وبيتعلم)
const SEG_FILE = (n) => `seg-${String(n).padStart(4, '0')}.db`;
const SHARD_MIN_BYTES = Number(process.env.SHARD_MIN_BYTES || 20 * 1024 * 1024);
const SEG_ASSET = (n) => `seg-${String(n).padStart(4, '0')}.enc`;

// ⚠️ كاش الصفحات لكل اتصال: 64 ميجا × 282 قطعة = 18 جيجا لو العدّ لمس كل
// قطعة. ده اللي كان بيخلّي التشغيل يتجمّد (الرام بتخلص والجهاز بيقلب على
// الديسك). القطع المقفولة بتتقري بالترتيب، فكاش صغير كفاية؛ القطعة اللي
// بتتبني بس هي اللي بتاخد كاش كبير.
export function openSegment(path, opts = {}) {
  const db = new DatabaseSync(path);
  const kb = Math.max(512, Math.floor(Number(opts.cacheKb) || 2000));
  db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-${kb};`);
  db.exec(`CREATE TABLE IF NOT EXISTS lines(
    id INTEGER PRIMARY KEY,
    uid TEXT NOT NULL,
    lineno INTEGER NOT NULL,
    text TEXT NOT NULL
  );`);
  // ملفات القطعة: عشان كل سطر يطلع معاه اسم ملفه من غير ما نسأل الداتابيز
  db.exec(`CREATE TABLE IF NOT EXISTS files(
    uid TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    ext TEXT NOT NULL DEFAULT '',
    lines INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL DEFAULT 0
  );`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_lines_uid ON lines(uid, lineno);');
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS lines_fts USING fts5(
    text, content='lines', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
  );`);
  // الفهرس مربوط بالجدول بمشغّلات: كل سطر جديد بيدخل الفهرس لوحده
  db.exec(`CREATE TRIGGER IF NOT EXISTS lines_ai AFTER INSERT ON lines BEGIN
    INSERT INTO lines_fts(rowid, text) VALUES (new.id, new.text);
  END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS lines_ad AFTER DELETE ON lines BEGIN
    INSERT INTO lines_fts(lines_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS lines_au AFTER UPDATE ON lines BEGIN
    INSERT INTO lines_fts(lines_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO lines_fts(rowid, text) VALUES (new.id, new.text);
  END;`);
  return db;
}

/**
 * الكوربس: قطع مفتوحة للبحث + قطعة شغالة بتتبني.
 * upload(name, buffer) -> Promise<{ asset, bytes }>
 * download(asset)      -> Promise<Buffer>
 */

// الملفات اللي جوه قطعة: من جدول files جوه القطعة نفسها. الفهرس بيستخدمها
// عشان يجمّع الكلمات على مستوى الملف (دقة أعلى ١٠ مرات من الحزمة، وذاكرة
// أقل ١٠ مرات من التجميع على مستوى القطعة).
function uidsOfDb(db) {
  // ⚠️ جدول files مش دايمًا مليان: قطع قديمة كتير اتبنت قبل ما السطور تتسجّل
  // فيه، فكانت بترجع «مفيش ملفات» — والخريطة تفضل فاضية والبحث ما يقدرش
  // يسمّي أي كتاب. السطور نفسها فيها uid، فبناخده منها كمان.
  try {
    const out = db.prepare('SELECT uid FROM files').all().map((r) => String(r.uid)).filter(Boolean);
    if (out.length) return out;
  } catch { /* الجدول مش موجود */ }
  try {
    return db.prepare('SELECT DISTINCT uid FROM lines').all().map((r) => String(r.uid)).filter(Boolean);
  } catch { return []; }
}

export function createCorpus({
  dir,
  segMaxBytes = DEFAULT_SEG_MAX,
  upload = null,
  download = null,
  manifest = [],
  onManifest = async () => {},
  fpStore = null,
  wiStore = null,
  // بيتنادى بعد كل قطعة اترفعت بنجاح: { n, asset, bytes, raw_bytes, items, uids }.
  // uids = الملفات اللي جوه القطعة، من جدول files جوه القطعة نفسها. ده اللي
  // بيخلّي أي فقد جاي معروف بدل ما يحتاج تحقيق: المانيڤست بيقول القطعة
  // وحجمها، والخريطة دي بتقول اللي كان جواها.
  onPiece = null,
  // بيتنادى لما قطعة تتفتح للبحث أو للتعبئة (تنزيل بيحصل أصلاً): بنسجّل
  // «قطعة ← ملفاتها» في الحالة، فالخريطة بتكبر من غير أي تنزيل زيادة.
  onPieceOpen = null,
  // بيتنادى قبل أي حاجة بتقرا فهرس الكلمات/البصمات (اختيار القطع والتعبئة).
  // الفهرس بقى بيتحمّل عند أول استعلام مش عند بداية التشغيل، فالمكان ده هو
  // اللي بيوقّف الشغل لحد ما التحميل يخلص.
  beforeIndex = null,
  log = () => {},
} = {}) {
  let beforeIndexHook = beforeIndex;
  const needIndex = async (chatId = 0) => {
    if (!beforeIndexHook) return;
    try { await beforeIndexHook(chatId); } catch (err) { log(`⚠️ تحميل الفهارس: ${String(err?.message || err).slice(0, 100)}`); }
  };
  mkdirSync(dir, { recursive: true });

  /** @type {{n:number, db:any, path:string, items:number, bytes:number}[]} */
  const segments = [];
  let current = null;
  let nextN = (manifest || []).reduce((m, s) => Math.max(m, Number(s.n) || 0), 0) + 1;
  const known = new Map((manifest || []).map((s) => [Number(s.n), s]));

  // عنوان فيه بايت صفر بيكسر spawn و fs. بننضّفه بدل ما الكتاب كله يفشل.
  const cleanText = (v) => String(v ?? '').replace(/\0/g, '');
  const pathOf = (n) => join(dir, SEG_FILE(n));

  async function startBuild() {
    const n = nextN++;
    const path = pathOf(n);
    if (existsSync(path)) rmSync(path, { force: true });
    const db = openSegment(path, { cacheKb: 64000 });
    current = { n, db, path, items: 0, bytes: 0 };
    segments.push(current);
    return current;
  }

  // ── التحميل أول ما نشتغل: القطع المحفوظة بترجع من مكانها ──
  // ── التحميل الانتقائي ──
  // بدل ما كل تشغيل ينزّل الـ٩٦ جيجا كلهم قبل ما يرد على أول رسالة، بنحمّل
  // بصمات القطع (٥٠ ميجا) وبنفتح بس القطع اللي على الديسك. القطعة بتتنزّل
  // أول ما بحث يحتاجها.
  const SELECTIVE = /^(1|true|yes)$/i.test(String(process.env.CORPUS_SELECTIVE || ''));
  const SEL_BUDGET = Number(process.env.CORPUS_SELECTIVE_BYTES || 40 * 1024 ** 3);
  const openedOrder = []; // أقدم قطعة مفتوحة الأول — بتتشال أول لما الديسك يضيق
  let loadDone = false; // التحميل خلص: القطع اللي على الديسك كاملة
  let fpPending = 0; // بصمات لسه ما اتحفظتش
  let wiPending = 0; // فهرس كلمات لسه ما اتحفظش
  let lastWiSaveAt = 0;
  let lastFpSaveAt = 0;
  // ⚠️ عتبة الحفظ القديمة كانت «٢٠ قطعة في نفس التشغيل» — والتشغيل اللي بيعمل
  // ٣ قطع وبيتلغي كان بيضيّعهم كلهم، وده كان معظم التشغيلات. بقى: أول ما يبقى
  // فيه أي قطعة جديدة، وبس مرة كل ٦٠ ثانية، ومرة عند الإغلاق. الحد الزمني
  // محفوظ عشان ما نعملش ملف أصل لكل قطعة ونتخم الريلز (٣٤٥ أصل بالفعل).
  const SAVE_EVERY_MS = Math.max(1000, Number(process.env.CORPUS_SAVE_EVERY_MS || 60000) || 60000);
  async function maybeSaveWi(force = false) {
    if (!wiStore || !wiPending) return 0;
    if (!force && Date.now() - lastWiSaveAt < SAVE_EVERY_MS) return 0;
    const n = wiPending; wiPending = 0; lastWiSaveAt = Date.now();
    try { return await wiStore.save(); } catch (err) { wiPending = n; return 0; }
  }
  async function maybeSaveFp(force = false) {
    if (!fpStore || !fpPending) return 0;
    if (!force && Date.now() - lastFpSaveAt < SAVE_EVERY_MS) return 0;
    const n = fpPending; fpPending = 0; lastFpSaveAt = Date.now();
    try { return await fpStore.save(); } catch (err) { fpPending = n; return 0; }
  }

  async function load() {
    let loaded = 0;
    let failed = 0;
    let dropped = 0;
    // ⚠️ التنزيل كان واحد ورا التاني: قطعة كل ~٣٠ ثانية، فالفهرس الكامل كان
    // بياخد ساعات طويلة. بنجهّز اللي بعده وهو لسه بيكمل اللي قبله، والفتح
    // بيفضل بالترتيب زي ما هو.
    // التنزيل المتوازي طلّع أخطاء حدّ طلبات من جيت هَب (قطع موجودة رفضت تنزيل)،
    // والقطعة اللي ما بتنزّلش أسوأ من بناء بطيء. فالتنزيل واحد ورا التاني.
    const LOAD_POOL = Math.max(1, Math.min(8, Number(process.env.CORPUS_LOAD_POOL || 1)));
    const list = (manifest || []).map((m) => ({ meta: m, n: Number(m.n) }));
    const inflight = new Map();
    const kick = (from) => {
      for (let k = from; k < Math.min(list.length, from + LOAD_POOL); k += 1) {
        const it = list[k];
        if (!it || !it.meta?.asset || inflight.has(it.n) || existsSync(pathOf(it.n))) continue;
        inflight.set(it.n, download(it.meta.asset, SEG_ASSET(it.n)).then(
          (buf) => ({ ok: true, buf }),
          (err) => ({ ok: false, err }),
        ));
      }
    };
    for (let idx = 0; idx < list.length; idx += 1) {
      const { meta, n } = list[idx];
      const path = pathOf(n);
      if (!existsSync(path) && SELECTIVE) continue; // هتتنزّل وقت الحاجة
      if (!existsSync(path)) {
        if (!download || !meta.asset) { failed += 1; continue; }
        kick(idx);
        const res = inflight.has(n) ? await inflight.get(n) : { ok: false, err: new Error('مفيش تنزيل') };
        inflight.delete(n);
        if (!res.ok) {
          failed += 1;
          const err = res.err;
          if (err?.notFound) {
            dropped += 1;
            known.delete(n);
            log(`❌ قطعة ${n} مش موجودة في أي ريلز — اتشالت من المانيڤست: ${String(err?.message || err).slice(0, 120)}`);
          } else {
            log(`⚠️ قطعة ${n} موجودة بس التنزيل فشل دلوقتي — هتفضل في المانيڤست: ${String(err?.message || err).slice(0, 120)}`);
          }
          continue;
        }
        try {
          writeFileSync(path, gunzipSync(res.buf));
        } catch (err) {
          failed += 1;
          continue;
        }
        loaded += 1;
        try {
          // ⚠️ كاش صغير لكل قطعة: ١٥٠٠ قطعة مفتوحة × ٢ ميجا = ٣ جيجا كاش لوحده،
          // والتشغيل كان بيموت من الذاكرة. ٢٥٦ كيلو كفاية للبحث السطر بسطر.
          const db = openSegment(path, { cacheKb: 256 });
          segments.push({ n, db, path, items: Number(meta.items) || 0, bytes: Number(meta.bytes) || 0 });
          openedOrder.push(n);
        } catch (err) {
          failed += 1;
          dropped += 1;
          known.delete(n);
          log(`⚠️ قطعة ${n} مش اتفتحت — اتشالت من المانيڤست: ${String(err?.message || err).slice(0, 100)}`);
        }
        continue;
      }
      try {
        const db = openSegment(path, { cacheKb: 256 });
        segments.push({ n, db, path, items: Number(meta.items) || 0, bytes: Number(meta.bytes) || 0 });
        openedOrder.push(n);
        loaded += 1;
      } catch (err) {
        failed += 1;
        dropped += 1;
        known.delete(n);
        log(`⚠️ قطعة ${n} مش اتفتحت — اتشالت من المانيڤست: ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    if (dropped) {
      // قطعة اتشالت: الأرقام المحفوظة بقت غلط، فلازم عدّ كامل المرة الجاية
      countsTrusted = false;
      try { await onManifest([...known.values()].sort((a, b) => a.n - b.n)); } catch { /* الحفظ الجاي هياخده */ }
    }
    segments.sort((a, b) => a.n - b.n);
    missingPieces = failed;
    loadDone = true;
    return { loaded, failed };
  }

  // ── إضافة نص ملف كامل ──
  // قفل بسيط بالدور: المعاملة الواحدة بتتقفل، وبين الدفعات البوت بيرجع يرد
  let writeChain = Promise.resolve();
  function lockWrite() {
    let release;
    const mine = new Promise((r) => { release = r; });
    const wait = writeChain;
    writeChain = writeChain.then(() => mine);
    return wait.then(() => release);
  }

  // ── إضافة نص ملف كامل ──
  async function add(rawUid, text, rawMeta = {}) {
    const beforeSegs = segments.slice();
    const uid = cleanText(rawUid);
    const meta = { ...rawMeta, title: cleanText(rawMeta?.title), ext: cleanText(rawMeta?.ext) };
    const body = String(text || '');
    if (!body.trim()) return { added: false, lines: 0 };
    if (!current) await startBuild();
    let seg = current;
    let ins = null;
    let insFile = null;
    // بنمشي على النص سطر سطر من غير ما نعمل مصفوفة بكل السطور: ملف واحد
    // ممكن يطلع 5 مليون سطر، والمصفوفة دي لوحدها بتاكل الرام كلها
    const total = body.length;
    const BATCH = 5000; // كام سطر في المعاملة قبل ما نسيب النَفَس للردود على البحث
    let n = 0;
    // حروف الملف بتتعدّ هنا وهي بتتكتب: القطعة بتتقفل وتتشال من segments قبل
    // ما bumpUidChars بيتنادى، فالسؤال بعد كده بيرجع صفر والعدّاد ما بيتحركش.
    let charsAdded = 0;
    let lineno = 0;
    let i = 0;
    let pending = 0;
    let release = await lockWrite();
    const rebind = async () => {
      // القطعة اتقفلت (حفظ الحالة بيقفلها): بنكمل على قطعة جديدة
      if (seg && current === seg && ins) return;
      if (seg && current !== seg) {
        // بنسجّل صف الملف في القطعة القديمة قبل ما نسيبها، عشان تتقفل كاملة
        try {
          const cnt = Number(seg.db.prepare('SELECT COUNT(*) AS n FROM lines WHERE uid = ?').get(String(uid))?.n) || 0;
          if (cnt) {
            seg.db.prepare('INSERT OR REPLACE INTO files(uid, title, ext, lines, added_at) VALUES (?, ?, ?, ?, ?)')
              .run(String(uid), String(meta.title || meta.clean_title || ''), String(meta.ext || ''), cnt, Math.floor(Date.now() / 1000));
          }
        } catch { /* القطعة اتقفلت خلاص — السطور بتتحفظ بفضل فحص السطور في close */ }
      }
      if (!current || current !== seg) {
        await startBuild();
        seg = current;
      }
      ins = seg.db.prepare('INSERT INTO lines(uid, lineno, text) VALUES (?, ?, ?)');
      insFile = seg.db.prepare('INSERT OR REPLACE INTO files(uid, title, ext, lines, added_at) VALUES (?, ?, ?, ?, ?)');
    };
    try {
      await rebind();
      seg.db.exec('BEGIN');
      while (i <= total) {
        let j = body.indexOf('\n', i);
        if (j < 0) j = total;
        lineno += 1;
        const line = body.slice(i, j);
        if (line.trim()) {
          const kept = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
          ins.run(String(uid), lineno, kept);
          charsAdded += kept.length;
          n += 1;
          pending += 1;
        }
        if (j >= total) break;
        i = j + 1;
        if (pending >= BATCH) {
          pending = 0;
          seg.db.exec('COMMIT');
          release();
          // بنسلّم النَفَس: البوت بيرد على البحث والملفات التانية بتتضاف
          await new Promise((r) => setImmediate(r));
          release = await lockWrite();
          // القطعة ممكن تكون اتقفلت واحنا بين الدفعات (حفظ الحالة بيقفلها):
          // بنكمّل على قطعة جديدة بدل ما الإضافة كلها تضيع بـ database is not open
          await rebind();
          seg.db.exec('BEGIN');
        }
      }
      insFile.run(
        String(uid),
        String(meta.title || meta.clean_title || ''),
        String(meta.ext || ''),
        Number(meta.lines || lineno) || lineno,
        Math.floor(Date.now() / 1000),
      );
      seg.db.exec('COMMIT');
    } catch (err) {
      try { seg.db.exec('ROLLBACK'); } catch { /* مفيش معاملة مفتوحة */ }
      throw err;
    } finally {
      release();
    }
    seg.items += 1;
    seg.bytes = statSync(seg.path).size;
    if (current === seg && seg.bytes >= segMaxBytes) await close();
    // الكاش بيتحدّث بالفرق: القطع اللي اتكتبت في الإضافة دي بس
    bumpUidChars(uid, segments.filter((x) => !beforeSegs.includes(x)), charsAdded);
    return { added: true, lines: n };
  }

  // ── ملف كبير: كل نواة تبني قطعتها لوحدها، والكل بيدخل نفس المانيڤست ──
  // مفيش دمج: البحث أصلاً بيدوّر في كل القطع وبيجمع النتايج.
  async function addSharded(rawUid, text, rawMeta = {}, workers = 0) {
    // ⚠️ `tSlot` معرّفة في addShardedFromPath بس، وسطر اللوج في آخر الدالة
    // هنا بيستخدمها — فكل ملف نصه أقل من ٣٢ ميجا كان بيترمي بـ
    // ReferenceError بعد ما القطع اتعملت واتقفلت وقبل ما الدالة ترجّع
    // `added`، فالملف ما بيتعلّمش إنه في الكوربس، بيرجع الطابور، ويتقرا
    // تاني — نفس القراية كل مرة والعدّاد واقف والطابور بيكبر.
    // هنا مفيش انتظار لدور البناء (مفيش withBuildSlot)، فالرقم صفر.
    let tSlot = Date.now();
    const beforeSegs = segments.slice();
    const uid = cleanText(rawUid);
    const meta = { ...rawMeta, title: cleanText(rawMeta?.title), ext: cleanText(rawMeta?.ext) };
    const body = String(text || '');
    const size = Buffer.byteLength(body);
    const cores = Number(workers) || Math.max(1, Math.min(4, cpus().length));
    if (!body.trim() || cores <= 1 || size < SHARD_MIN_BYTES) return add(uid, body, meta);
    const tmp = join(dir, `shards-${String(uid).replace(/[^\w-]/g, '_')}`);
    mkdirSync(tmp, { recursive: true });
    const bounds = [0];
    for (let k = 1; k < cores; k += 1) {
      const nl = body.indexOf('\n', Math.floor((size * k) / cores));
      bounds.push(nl < 0 ? size : nl + 1);
    }
    bounds.push(size);
    const parts = [];
    for (let k = 0; k < cores; k += 1) {
      const from = bounds[k];
      const to = bounds[k + 1];
      if (to <= from) continue;
      const file = join(tmp, `part-${k + 1}.txt`);
      writeFileSync(file, body.slice(from, to));
      parts.push({ file, out: join(tmp, `seg-${k + 1}.db`) });
    }
    const t0 = Date.now();
    const results = await Promise.all(
      parts.map((p) => new Promise((res, rej) => {
        const child = spawn(process.execPath, [
          fileURLToPath(new URL('./index-chunk.mjs', import.meta.url)),
          p.file, '0', String(statSync(p.file).size), p.out,
          String(uid), String(meta.title || meta.clean_title || ''), String(meta.ext || ''),
        ], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        // 'close' مش 'exit': الـ exit بيطلع قبل ما الـ stdout يخلص قراية،
        // فكان بيرجع فاضي ومسار القطعة يبقى undefined.
        // ومسار الخروج معروف عندنا أصلاً (p.out) فمش محتاجينه من الابن.
        child.on('close', (code) => {
          if (code !== 0) return rej(new Error(`عامل ${p.out} وقف بـ ${code}`));
          let parsed = {};
          try { parsed = JSON.parse(out.trim() || '{}'); } catch { parsed = {}; }
          return res({ ...parsed, out: p.out });
        });
      })),
    );
    let total = 0;
    let charTotal = 0;
    const made = [];
    for (const r of results) {
      const n = nextN++;
      const db = openSegment(r.out);
      const seg = { n, db, path: r.out, items: 1, bytes: 0, fp: r.fp ? Buffer.from(String(r.fp), 'base64') : null };
      segments.push(seg);
      // الحروف بتتقاس والقطعة لسه مفتوحة: sealSegment بيقفلها ويمسحها ويشيلها
      // من segments، وبعد كده أي سؤال عنها بيرجع صفر.
      try { charTotal += Number(db.prepare('SELECT COALESCE(SUM(length(text)), 0) AS c FROM lines WHERE uid = ?').get(String(uid))?.c) || 0; } catch { /* مش قاتل */ }
      const sealed = await sealSegment(seg);
      made.push(sealed);
      total += Number(r.lines) || 0;
    }
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* مش قاتل */ }
    bumpUidChars(uid, segments.filter((x) => !beforeSegs.includes(x)), charTotal);
    const tSeal = Date.now();
    log(`🧩 ${uid}: ${total} سطر على ${made.length} قطعة في ${((tSeal - t0) / 1000).toFixed(1)} ث · استنى الدور ${((tSlot - t0) / 1000).toFixed(0)} ث`);
    return { added: true, lines: total, segments: made.length };
  }

  // ── قفل قطعة ورفعها ──
  async function sealSegment(seg, { mustUpload = false } = {}) {
    try {
      seg.db.exec("INSERT INTO lines_fts(lines_fts) VALUES('optimize')");
      seg.db.exec('ANALYZE');
    } catch { /* التحسين مش أساسي */ }
    const raw = readFileSync(seg.path);
    let asset = null;
    let bytes = raw.length;
    if (upload) {
      const gz = await gzipAsync(raw, { level: 6 });
      // رقم القطعة ممكن يتكرر بعد إعادة تشغيل: المانيفست بيرجع من آخر حفظ،
      // والريل ممكن يكون فيه أسماء اترفعت من تشغيل اتقفل قبل ما يحفظ.
      // 422 معناها الاسم موجود — بناخد رقم جديد بدل ما نضيّع الكتابة.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          const res = await upload(SEG_ASSET(seg.n), gz);
          asset = res?.asset || SEG_ASSET(seg.n);
          bytes = res?.bytes || gz.length;
          break;
        } catch (err) {
          const msg = String(err?.message || err);
          const dup = /422|already_exists|already exists/i.test(msg);
          if (dup && attempt < 4) {
            log(`↻ اسم القطعة ${seg.n} موجود بالفعل — بجرب ${seg.n + 1}`);
            seg.n = nextN++;
            continue;
          }
          // خطأ عابر (408/5xx/اتصال قطع/مهلة) مش سبب نضيّع بيه الكتابة:
          // بنعيد المحاولة باتصال جديد. قبل كده كانت محاولة واحدة بس، وأي
          // 408 من GitHub كان بيسقّط نص الملف كله ويرجّعه للطابور.
          const transient = /408|429|\b5\d\d\b|fetch failed|ETIMEDOUT|ECONNRESET|ECONNREFUSED|socket hang up|aborted|timeout|EAI_AGAIN/i.test(msg);
          if (transient && attempt < 4) {
            const wait = Math.min(8000, 500 * (2 ** attempt));
            log(`↻ رفع القطعة ${seg.n}: ${msg.slice(0, 80)} — محاولة ${attempt + 2}/5 بعد ${wait} مللي`);
            await new Promise((r) => setTimeout(r, wait));
            continue;
          }
          log(`⚠️ رفع القطعة ${seg.n} فشل: ${msg.slice(0, 120)}`);
          break;
        }
      }
    }
    // الكتاب ما يتعلّمش "محفوظ" لو القطعة ما وصلتش الريلز: العلامة من غير
    // القطعة معناها نص ضايع في البحث للأبد. الشرط ده كان على مسار الشتات
    // بس، فمسار البافر كان بيسجل قطعة من غير أصل ويفضل نصها مش موجود في
    // البحث وهو محسوب مفهرس. دلوقتي الاتنين زي بعض.
    if (upload && !asset) {
      throw new Error(`القطعة ${seg.n} ما اترفعتش`);
    }
    const meta = { n: seg.n, asset, items: seg.items, bytes, raw_bytes: raw.length };
    // ملفات القطعة: من جدول files جوه القطعة نفسها (مش من عدّاد في الذاكرة)،
    // فلو القطعة ضاعت بعد كده تبقى معروفة بالاسم.
    let uids = [];
    try {
      uids = seg.db.prepare('SELECT uid FROM files').all().map((r) => String(r.uid)).filter(Boolean);
    } catch { /* قطعة مش مقروءة — بنسجّل من غير ملفات */ }
    known.set(seg.n, meta);
    if (typeof onPiece === 'function') {
      try { await onPiece({ ...meta, uids }); } catch { /* الخريطة مش قاتلة */ }
    }
    seg.bytes = bytes;
    // بصمة القطعة: لو العامل حسبها وقت البناء بناخدها زي ما هي، وإلا بنحسبها
    // من السطور اللي على الديسك (مرة واحدة، وقت القفل).
    if (fpStore && !fpStore.has(seg.n)) {
      try {
        const fp = seg.fp || fpFromDb(seg.db);
        // بصمة مليانة = بتقول "موجودة" لكل كلمة، مش بنخزّنها.
        if (saturated(fp)) log(`⚠️ بصمة القطعة ${seg.n} مليانة — مش هتتخزن`);
        else fpStore.set(seg.n, fp);
      } catch (err) {
        log(`⚠️ بصمة القطعة ${seg.n} مش اتقاست: ${String(err?.message || err).slice(0, 100)}`);
      }
      // الحفظ كل ٢٠ بصمة: كل حفظ بيعمل ملف جديد على الريلز، والحفظ بعد كل
      // قطعة كان بيعمل ملف لكل قطعة.
      fpPending += 1;
      await maybeSaveFp();
    }
    // فهرس الكلمات: الكلمات اللي بتتكرر جوه القطعة بس.
    if (wiStore && !wiStore.has(seg.n)) {
      try {
        wiStore.addPiece(seg.n, await wordsFromDb(seg.db), uidsOfDb(seg.db));
        wiPending += 1;
        await maybeSaveWi();
      } catch (err) {
        log(`⚠️ فهرس كلمات القطعة ${seg.n} مش اتقاس: ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    try { await onManifest([...known.values()].sort((a, b) => a.n - b.n)); } catch { /* الحفظ مش قاتل */ }
    // القطعة بقت على الريلز، ونسختها المحلية مش محتاجة بعد كده. من غير
    // المسح ده القطع بتتراكم على الديسك (كل واحدة بحجم نص كتبها) لحد ما
    // الديسك يخلص والتشغيل يموت — حصل بعد ٨٠ دقيقة من ١١٨ جيجا فاضي.
    if (upload && asset) {
      try { seg.db.close(); } catch { /* مقفولة */ }
      try { rmSync(seg.path, { force: true }); } catch { /* مش مشكلة */ }
      const si = segments.indexOf(seg);
      if (si >= 0) segments.splice(si, 1);
    }
    return meta;
  }

  // ── تعبئة بصمات القطع القديمة ──
  // القطع اللي اتعملت قبل البصمات مالهاش بصمة. بننزّل القطعة، نحسبها، نمسح
  // النسخة المحلية على طول، ونحفظ. بتكمل من حيث وقفت في التشغيل اللي بعده.
  // فك ضغط القطعة على الديسك من غير ما نحمل النسخة المفكوكة في الذاكرة.
  // ⚠️ `writeFileSync(path, gunzipSync(enc))` كان بيحمل الـ٢ جيجا المفكوكة
  // كاملة في الرام لكل قطعة، و`fpBackfill` بيشتغل ٣ قطعة مع بعض — يعني لحد
  // ٦ جيجا لحظية فوق بافر التنزيل. التشغيل كان بيوصل ١٣.٤ جيجا والرام الفاضي
  // ١.٤ جيجا وبعدها بيتقفل بإشارة إيقاف (exit 143) في نص الشغل.
  async function writeGunzipped(enc, destPath) {
    await pipeline(Readable.from(enc), createGunzip(), createWriteStream(destPath));
    return destPath;
  }

  async function fpBackfill({ limit = 40, parallel = 1, noDownload = false, openOnly = false } = {}) {
    if (!fpStore) return { done: 0, left: 0, total: 0 };
    // ⚠️ قبل ما نحسب «القطع الناقصة»: على فهرس غير محمّل كل القطع بتبان
    // ناقصة، والتعبئة بتحسب البصمات من الأول وتحفظ فوق الفهرس الحقيقي.
    await needIndex();
    // ⚠️ القطعة بتتنزّل في ملف مؤقت باسم مختلف عن ملف القطعة الحقيقي. لو
    // بصمناها في مسارها وهي بتتنزّل (التحميل بيكتب نفس الملف)، بنقرا نص
    // ناقص، والبصمة الناقصة بتقول "الكلمة مش هنا" وهي موجودة.
    // في وضع البناء بنشتغل على القطع اللي التحميل فتحها بس — مفيش تنزيل،
    // فمفيش زحمة على خط البحث. القطعة اللي لسه مقفولة بتتساب للفة الجاية.
    // البصمة اللي بتبقى مليانة مش بتتخزن، فالقطعة كانت بتتحسب "ناقصة" كل لفة
    // وتتعاد من الأول. بنسجّلها هنا عشان ما تتكررش.
    const fpSaturated = new Set();
    const todo = openOnly
      ? segments
        .filter((seg) => seg !== current && ((!fpStore.has(Number(seg.n)) && !fpSaturated.has(Number(seg.n))) || (wiStore && !wiStore.has(Number(seg.n)))))
        .map((seg) => ({ n: seg.n, asset: null }))
      : (manifest || []).filter((m) => !fpStore.has(Number(m.n)) || (wiStore && !wiStore.has(Number(m.n))));
    // ⚠️ سقف حجم للقطعة الواحدة في البصم: القطعة بتنزّل كاملة كـBuffer قبل
    // فكّها، و٤٠٠ ميجا × ٣ عمال = ١.٢ جيجا فوق الباقي. القطع الضخمة دي بنديها
    // للفة تانية (أو تتساب) بدل ما توقّع التشغيل كله.
    const MAX_FP_BYTES = Math.max(10, Number(process.env.CORPUS_FP_MAX_BYTES || 0) || 250 * 1024 * 1024);
    const total = todo.length;
    const batch = todo.slice(0, Math.max(0, Number(limit) || 0));
    let done = 0;
    let cursor = 0;
    let saveLock = Promise.resolve();
    const save = () => { saveLock = saveLock.then(() => fpStore.save()).catch(() => {}); return saveLock; };
    const worker = async (w) => {
      const tmpPath = join(dir, `fpwork-${w}.db`);
      while (cursor < batch.length) {
        const meta = batch[cursor];
        cursor += 1;
        const n = Number(meta.n);
        const openSeg = segments.find((seg) => Number(seg.n) === n && seg !== current);
        try {
          if (openSeg) {
            const fp = fpFromDb(openSeg.db);
            if (saturated(fp)) { fpSaturated.add(n); log(`⚠️ بصمة قطعة ${n} مليانة — مش هتتخزن`); }
            else fpStore.set(n, fp);
            if (wiStore && !wiStore.has(n)) {
              // فشل الكلمات ما يوقعش البصمة: الاتنين كانوا في نفس المحاولة،
              // ولما الخريطة وصلت سقفها القطعة كانت بتتحسب فاشلة وبصمتها تضيع.
              try {
                wiStore.addPiece(n, await wordsFromDb(openSeg.db), uidsOfDb(openSeg.db));
                wiPending += 1;
                if (wiPending) { await save(); await maybeSaveWi(); }
              } catch (err) {
                log(`⚠️ فهرس كلمات القطعة ${n} مش اتقاس: ${String(err?.message || err).slice(0, 100)}`);
              }
            }
          } else if (!noDownload && download && meta.asset) {
            if (Number(meta.bytes) > MAX_FP_BYTES) {
              log(`⏭️ بصمة قطعة ${n} اتخطّت: ${Math.round(Number(meta.bytes) / 1048576)} ميجا أكبر من سقف الذاكرة (${Math.round(MAX_FP_BYTES / 1048576)})`);
              continue;
            }
            const enc = await download(meta.asset, SEG_ASSET(n));
            rmSync(tmpPath, { force: true });
            await writeGunzipped(enc, tmpPath);
            const db = openSegment(tmpPath);
            const fp = fpFromDb(db);
            if (saturated(fp)) { fpSaturated.add(n); log(`⚠️ بصمة قطعة ${n} مليانة — مش هتتخزن`); }
            else fpStore.set(n, fp);
            if (wiStore && !wiStore.has(n)) {
              try { wiStore.addPiece(n, await wordsFromDb(db), uidsOfDb(db)); wiPending += 1; } catch (err) {
                log(`⚠️ فهرس كلمات القطعة ${n} مش اتقاس: ${String(err?.message || err).slice(0, 100)}`);
              }
            }
            try { db.close(); } catch { /* مقفولة */ }
            rmSync(tmpPath, { force: true });
          } else {
            // وضع البناء: القطعة مش مفتوحة — بنسيبها للفة الجاية بدل ما نخرج.
            if (openOnly || noDownload) continue;
            return;
          }
          done += 1;
          if (done % 20 === 0) await save();
        } catch (err) {
          log(`⚠️ بصمة قطعة ${n} فشلت: ${String(err?.message || err).slice(0, 100)}`);
          try { rmSync(tmpPath, { force: true }); } catch { /* مش مشكلة */ }
        }
      }
    };
    const n = Math.max(1, Math.min(4, Number(parallel) || 1));
    if (openOnly) {
      // وضع البناء بالعاملين: كل قطعة بتتحسب في كور لوحده.
      const buildWorkers = async () => {
        let cursor2 = 0;
        const runOne = () => new Promise((resolve) => {
          const w = new Worker(new URL('./index-worker.mjs', import.meta.url));
          const next = () => {
            if (cursor2 >= batch.length) { w.terminate(); resolve(); return; }
            const meta = batch[cursor2];
            cursor2 += 1;
            const seg = segments.find((sg) => Number(sg.n) === Number(meta.n));
            if (!seg || !seg.path) { setImmediate(next); return; }
            w.once('message', (msg) => {
              void (async () => {
                try {
                  if (msg?.ok) {
                    if (msg.fp) fpStore.set(Number(msg.n), msg.fp);
                    else { fpSaturated.add(Number(msg.n)); log(`⚠️ بصمة قطعة ${msg.n} مليانة — مش هتتخزن`); }
                    if (wiStore && !wiStore.has(Number(msg.n))) {
                      try { wiStore.addPiece(Number(msg.n), msg.words, msg.uids || null); wiPending += 1; } catch (err) {
                        log(`⚠️ فهرس كلمات القطعة ${msg.n} مش اتقاس: ${String(err?.message || err).slice(0, 100)}`);
                      }
                    }
                    done += 1;
                    if (wiPending) { await save(); await maybeSaveWi(); }
                  } else {
                    log(`⚠️ بصمة قطعة ${msg?.n} فشلت: ${String(msg?.error || '').slice(0, 100)}`);
                  }
                } catch { /* القطعة الجاية */ }
                next();
              })();
            });
            w.postMessage({ n: Number(meta.n), path: seg.path });
          };
          next();
        });
        await Promise.all(Array.from({ length: n }, runOne));
      };
      await buildWorkers();
    } else {
      await Promise.all(Array.from({ length: n }, (_, i) => worker(i)));
    }
    await save();
    if (wiPending) { const n = wiPending; await maybeSaveWi(true); log(`💾 فهرس كلمات: حفظ ${n} قطعة عند نهاية التعبئة`); }
    const left = openOnly
      ? (manifest || []).filter((m) => !fpStore.has(Number(m.n)) || (wiStore && !wiStore.has(Number(m.n)))).length
      : total - done;
    return { done, left, total: openOnly ? left + done : total };
  }

  // كلمات القطعة اللي بتتكرر جوه القطعة (WI_MIN_COUNT مرة على الأقل).
  // ⚠️ الدالة async وبتسيب الساحة كل ٢٠ ألف سطر: القطعة الكبيرة بتاخد ثواني،
  // ومن غير كده البحث بيستنى في الطابور ورا الفهرس.
  async function wordsFromDb(db) {
    const counts = new Map();
    let n = 0;
    for (const r of db.prepare('SELECT text FROM lines').iterate()) {
      for (const tok of String(r.text || '').split(/[^\p{L}\p{N}_]+/u)) {
        if (!tok || !indexable(tok)) continue;
        counts.set(tok, (counts.get(tok) || 0) + 1);
      }
      n += 1;
      if (n % 20000 === 0) await new Promise((res) => setImmediate(res));
    }
    const out = [];
    for (const [w, c] of counts) if (c >= WI_MIN_COUNT) out.push(w);
    return out;
  }

  function fpFromDb(db) {
    const f = createFilter();
    const rows = db.prepare('SELECT text FROM lines').all();
    for (const r of rows) addText(f, r.text);
    return Buffer.from(f.buffer, f.byteOffset, f.length);
  }

  async function close() {
    if (!current) return null;
    const seg = current;
    current = null;
    // قطعة فاضية ما تترفعش: كانت بتعمل ملف 0 ميجا على الريلز كل دورة
    let items = 0;
    try { items = Number(seg.db.prepare('SELECT COUNT(*) AS n FROM files').get()?.n) || 0; } catch { items = 0; }
    // قطعة فيها سطور بس مفيهاش صف files (الإضافة كانت لسه بتبدأ وقت القفل)
    // ما تتشالش: السطور دي نص حقيقي
    let lineRows = 0;
    try { lineRows = Number(seg.db.prepare('SELECT COUNT(*) AS n FROM lines').get()?.n) || 0; } catch { lineRows = 0; }
    if (!items && !lineRows) {
      try { seg.db.close(); } catch { /* مقفولة */ }
      try { rmSync(seg.path, { force: true }); } catch { /* مش مشكلة */ }
      const i = segments.indexOf(seg);
      if (i >= 0) segments.splice(i, 1);
      return null;
    }
    const sealed = await sealSegment(seg);
    // قفل القطعة = نهاية دفعة: بنحفظ البصمات المعلّقة بدل ما تستنى.
    if (fpPending) await maybeSaveFp(true);
    if (wiPending) { const n = wiPending; await maybeSaveWi(true); log(`💾 فهرس كلمات: حفظ ${n} قطعة عند قفل القطعة`); }
    return sealed;
  }

  // ── البحث: كل القطع، وكل نتيجة بترجع السطر اللي فيه الكلمة واللي حواليه ──
  // سطور مش محتوى: روابط لوحدها، قوايم لوجين (URL/يوزر/باسورد)، إيميل+باسورد،
  // base64/هاش، JSON خام. السطور دي بتطابق أي كلمة تقريبًا وبتملأ النتايج
  // بضجيج مالوش علاقة باللي المستخدم كتبه.
  function isJunkLine(text) {
    const s = String(text || '').trim();
    if (s.length < 4) return true;
    if (/^https?:\/\/\S+$/i.test(s)) return true;
    if (/^https?:\/\/\S+[\t|,;]\s*\S+[\t|,;]\s*\S+/i.test(s)) return true;
    if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}\s*[:\t|,;]\s*\S{4,}$/i.test(s)) return true;
    if (/^[A-Za-z0-9+/=_-]{40,}$/.test(s)) return true;
    if (/^[{\[]/.test(s) && /[:"]/.test(s) && s.length > 40) return true;
    const parts = s.split(/\t|\s{2,}|\s*[|;,]\s*/).filter(Boolean);
    if (parts.length >= 3 && parts.every((p2) => p2.length <= 40) && /\d/.test(s) && /[A-Za-z]/.test(s) && parts.length >= 3 && s.includes('@') === false) {
      // تلات أعمدة قصيرة فيهم أرقام وحروف = شكل قايمة بيانات، مش جملة
      if (/^(https?:|[\w.+-]+@)/i.test(parts[0])) return true;
    }
    return false;
  }

  // ── تنزيل القطع اللي البحث محتاجها بس ──
  // البصمة بتقول القطعة فيها الكلمة أو لأ من غير ما نفتحها. القطع اللي فيها
  // كل كلمات البحث بتتنزّل الأول، وبعدين اللي فيها أكتر عدد منها، لحد ما
  // نوصل لحد الديسك المسموح.
  // ⚠️ سقف عدد القطع لكل استعلام: `makeRoom` بتفضي مساحة وبتكمل، يعني من غير
  // سقف الاستعلام كان بينزّل كل القطع اللي فيها الكلمة — كلمة شايعة = ١١٦٤
  // قطعة = ٣٩ جيجا تنزيل لرد واحد في الشات. السقف بيحدد القراية، لكن
  // الاختيار نفسه بيسأل فهرس الكلمات عن كل القطع، فمفيش "شريحة" بتتساب
  // من غير ما تتسأل.

  const MAX_PIECES = Math.max(1, Number(process.env.CORPUS_SEARCH_PIECES || 60) || 60);
  // ⚠️ السقف اللي بيتحكم في الوقت هو البايتات، مش عدد القطع: ٦٠ قطعة بقوا
  // ٦-١٢ جيجا بعد ما الفهرس كبر (٥٠٠٦ قطعة · ٢٠٥ جيجا · ٣٥٢ فوق ١٠٠ ميجا).
  // ٥٠٠ ميجا على ~٣٥ ميجا/ثانية = ~١٥ ثانية.
  const MAX_BYTES = PIECE_MAX_BYTES;
  // \u26a0\ufe0f التنزيل المتوازي للقطع: القطعة ~٢٢ ميجا، وسرعة الطلب الواحد من الريلز
  // ~١.٨ ميجا/ثانية (مقاس في التشغيل: ٢١ قطعة · ٤٧٢ ميجا · ١٩١ ثانية). التنزيل
  // ورا بعضه هو اللي بياكل الوقت كله، مش البحث (المسح ٥٩ مللي). ٤ طلبات مع
  // بعض بتقسّم الوقت على ٤، والفتح والكتابة على الديسك بيفضلوا بالترتيب.
  const PIECE_POOL = Math.max(1, Math.min(8, Number(process.env.CORPUS_PIECE_POOL || 4) || 4));
  const inflightPieces = new Map();
  const sleepMs = (ms) => new Promise((r) => { const t = setTimeout(r, Math.max(0, ms)); if (t.unref) t.unref(); });
  // قطع خلصت تنزيل بعد ما المهلة عدّت: بنحفظ البايتات بدل ما ننزّلها تاني في
  // الطلب اللي بعده (٤ قطع = ~٨٨ ميجا، وبيكمّلوا للبحث الجاي).
  const lateBufs = new Map();
  const LATE_KEEP = 4;
  async function grabPiece(n, meta, deadline) {
    const left = deadline ? deadline - Date.now() : Infinity;
    if (left <= 0) return { late: true };
    if (lateBufs.has(n)) {
      const buf = lateBufs.get(n);
      lateBufs.delete(n);
      return { ok: true, buf };
    }
    let p = inflightPieces.get(n);
    if (!p) {
      p = download(meta.asset, SEG_ASSET(n)).then(
        (buf) => ({ ok: true, buf }),
        (err) => ({ ok: false, err }),
      );
      inflightPieces.set(n, p);
      p.then(() => inflightPieces.delete(n), () => inflightPieces.delete(n));
    }
    if (!Number.isFinite(left)) return p;
    const raced = await Promise.race([p, sleepMs(left).then(() => ({ late: true }))]);
    if (raced && raced.late) {
      // التنزيل مكمّل في الخلفية: بنحفظ اللي يوصل عشان ما يتنزّلش مرتين.
      p.then((r) => {
        if (!r || !r.ok || !r.buf) return;
        lateBufs.set(n, r.buf);
        while (lateBufs.size > LATE_KEEP) lateBufs.delete(lateBufs.keys().next().value);
      }, () => {});
    }
    return raced;
  }
  // بتفتح قايمة قطع مختارة: تنزيل متوازي، وبعدين كتابة وفتح بالترتيب.
  // deadline: آخر لحظة مسموح نستنى فيها (الباقي بيكمّل في الخلفية للبحث اللي بعده).
  async function openPicked(picked = [], metaByN = new Map(), { deadline = 0, budget = SEL_BUDGET, noWait = false } = {}) {
    const openNow = new Set(segments.map((s) => s.n));
    const need = [];
    let reused = 0;
    for (const n of picked) {
      const num = Number(n);
      const meta = metaByN.get(num);
      if (!meta) continue;
      if (openNow.has(num)) { reused += 1; continue; }
      need.push({ n: num, meta });
    }
    if (!need.length) return { opened: 0, reused, downloaded: 0, late: 0 };
    // ⚠️ noWait: الرد ما بينزّلش حاجة أصلاً — بيستخدم اللي مفتوح دلوقتي بس،
    // والتنزيل بيكمّل في الخلفية للبحث اللي بعده. ده اللي بيخلّي البحث يرد
    // في أقل من ثانية بدل ١٠-٢٥ ثانية تنزيل.
    if (noWait) return { opened: 0, reused, downloaded: 0, late: need.length };
    const reserve = need.reduce((a, x) => a + (Number(x.meta.bytes) || 0), 0);
    try { await makeRoom(reserve, budget); } catch { /* مش قاتل */ }
    const got = new Map();
    const queue = need.slice();
    const workers = Array.from({ length: Math.max(1, Math.min(PIECE_POOL, queue.length)) }, async () => {
      while (queue.length) {
        const it = queue.shift();
        got.set(it.n, await grabPiece(it.n, it.meta, deadline));
      }
    });
    await Promise.all(workers);
    let opened = 0;
    let downloaded = 0;
    let late = 0;
    for (const it of need) {
      const r = got.get(it.n);
      if (!r) continue;
      if (r.late) { late += 1; continue; }
      if (!r.ok) {
        log(`⚠️ قطعة ${it.n} محتاجة للبحث بس تنزيلها فشل: ${String(r.err?.message || r.err).slice(0, 100)}`);
        continue;
      }
      try {
        const path = pathOf(it.n);
        writeFileSync(path, gunzipSync(r.buf));
        const db = openSegment(path, { cacheKb: 256 });
        segments.push({ n: it.n, db, path, items: Number(it.meta.items) || 0, bytes: Number(it.meta.bytes) || 0 });
        openedOrder.push(it.n);
        opened += 1;
        if (typeof onPieceOpen === 'function') {
          try {
            const uids = uidsOfDb(db);
            if (uids.length) await onPieceOpen({ n: it.n, uids });
          } catch { /* الخريطة مش قاتلة */ }
        }
        downloaded += Number(it.meta.bytes) || 0;
      } catch (err) {
        log(`⚠️ قطعة ${it.n} مش اتفتحت: ${String(err?.message || err).slice(0, 100)}`);
      }
    }
    segments.sort((a, b) => a.n - b.n);
    return { opened, reused, downloaded, late };
  }

  async function ensurePiecesFor(tokens = [], { budget = SEL_BUDGET, maxPieces = MAX_PIECES, maxBytes = MAX_BYTES, deadlineMs = 0, noWait = false } = {}) {
    // الفهرس لازم يكون محمّل قبل الاختيار: على فهرس فاضي كل قطعة بتبان
    // «مش فيها الكلمة»، والنتيجة صفر كدّاب.
    await needIndex();
    const deadline = Number(deadlineMs) > 0 ? Date.now() + Number(deadlineMs) : 0;
    if (!SELECTIVE || (!fpStore && !wiStore) || !download) return { opened: 0, candidates: 0, bytes: 0 };
    // كلمات البحث اللي البصمة تعرف تجاوب عليها. اللي مش موجود في البصمة
    // (هاش أو معرّف طويل) مش بنستخدمه في الاختيار، لكنه مش بيمنع البحث.
    const clean = tokens
      .filter(Boolean)
      .map((t) => String(t).replace(/["*()]/g, ' ').trim())
      .filter((t) => t && indexable(t));
    if (!clean.length) return { opened: 0, candidates: 0, none: true };
    const alt = (t) => (t.startsWith('\u0627\u0644') && t.length > 4 ? [t, t.slice(2)] : [t, `\u0627\u0644${t}`]);
    const open = new Set(segments.map((s) => s.n));
    // ١) فهرس الكلمات: لو كل كلمة في البحث معروفة عنده، القطع معروفة بالظبط
    // ومفيش أي تنزيل زيادة.
    if (wiStore) {
      const unitLists = [];
      // ⚠️ القرار بقى لكل كلمة، مش للاستعلام كله. قبل كده كلمة واحدة مش في
      // الفهرس كانت بترمي الإجابة الدقيقة للاستعلام كله وترجع للبصمة
      // (تقريبية)، فالاختيار يبقى ٤٩ قطعة من ٤٨٥٠ مرشح كاذب — يعني ١٪
      // والبحث يرجع صفر. والفهرس بيقف عند سقفه (٤٣٧.٥ مليون كلمة)، فالكلمات
      // الناقصة كتير مش استثناء.
      const unknown = [];
      for (const t of clean) {
        let units = null;
        for (const v of alt(t)) {
          const u = wiStore.unitsFor ? wiStore.unitsFor(v) : null;
          if (u && u.length) { units = u; break; }
        }
        if (units) unitLists.push(units);
        else unknown.push(t);
      }
      const exact = unknown.length === 0;
      // بعض الكلمات معروفة وبعضها لأ: القطع الدقيقة للكلمات المعروفة هي
      // الأساس، والبصمة تضيّق على الكلمات المجهولة بس.
      if (!exact && unitLists.length) {
        const byN2 = new Map((manifest || []).map((m) => [Number(m.n), m]));
        const bytesOf = (n) => Number(byN2.get(n)?.bytes) || 0;
        // قطعة → كام كلمة معروفة بتضربها
        const hitsByPiece = new Map();
        for (const units of unitLists) {
          const seen = new Set();
          for (const u of units) {
            for (const n of u.pieces) {
              if (seen.has(n)) continue;
              seen.add(n);
              hitsByPiece.set(n, (hitsByPiece.get(n) || 0) + 1);
            }
          }
        }
        let droppedByFp = 0;
        let pieces = [...hitsByPiece.keys()];
        if (fpStore) {
          pieces = pieces.filter((n) => {
            const f = fpStore.get(n);
            if (!f) return true;
            return unknown.some((t) => alt(t).some((v) => mayContain(f, v)));
          });
          droppedByFp = hitsByPiece.size - pieces.length;
        }
        const total = pieces.length;
        // الترتيب: أكتر كلمات معروفة الأول (دليل أقوى)، وبعده الأصغر.
        // السقف بيقص من الآخر — يعني اللي بيتشال هو أضعف دليل، وده بيتبلّغ
        // عنه في capped.
        const order = pieces.sort((a, b) => (hitsByPiece.get(b) || 0) - (hitsByPiece.get(a) || 0)
          || bytesOf(a) - bytesOf(b) || a - b);
        const picked = [];
        let pickedBytes = 0;
        for (const n of order) {
          if (picked.length >= maxPieces) break;
          const want = bytesOf(n);
          if (picked.length && pickedBytes + want > maxBytes) continue;
          picked.push(n);
          pickedBytes += want;
        }
        const gotP = await openPicked(picked, byN2, { deadline, budget, noWait });
        return {
          opened: gotP.opened, reused: gotP.reused, candidates: total, units: 0,
          droppedByFp, exact: false, partialWi: true, capped: total > picked.length,
          bytes: pickedBytes, downloaded: gotP.downloaded, late: gotP.late,
        };
      }
      if (exact && unitLists.length) {
        // ⚠️ بنختار من كل المرشحين، مش من «اللي مش مفتوح»: الترشيح قبل
        // الاختيار كان بيخلّي كل استعلام ياخد ٥٠٠ ميجا جديدة من القطع
        // (الاستعلام التاني على نفس الكلمة نزّل ٤٨٨ ميجا تانية ودفع ١٨٣
        // ثانية)، بدل ما يستخدم اللي مفتوح أصلًا. الاختيار دلوقتي ثابت
        // لنفس الكلمة، والتنزيل بس بيتخطى المفتوح.
        // (أ) الاختيار بالوحدة مش بالقطعة: المجموعة اللي فيها الكلمة بتتفتح
        // كلها، فالكلمة جوه المفتوح بحكم البناء مش بالحظ.
        const byKey = new Map();
        for (const units of unitLists) {
          for (const u of units) {
            let e = byKey.get(u.g);
            if (!e) { e = { g: u.g, pieces: u.pieces.slice(), hits: 0 }; byKey.set(u.g, e); }
            e.hits += 1;
          }
        }
        const byN2 = new Map((manifest || []).map((m) => [Number(m.n), m]));
        const bytesOf = (n) => Number(byN2.get(n)?.bytes) || 0;
        // (ب) فلتر البصمة: أي قطعة البصمة بتقول إن الكلمة مش فيها بتتشال قبل
        // الترتيب — معظم المرشحين الكاذبين بيروحوا هنا ببلاش.
        let droppedByFp = 0;
        const units = [...byKey.values()].map((e) => {
          let pieces = e.pieces;
          if (fpStore) {
            const kept = pieces.filter((n) => {
              const f = fpStore.get(n);
              if (!f) return true;
              return clean.some((t) => alt(t).some((v) => mayContain(f, v)));
            });
            droppedByFp += pieces.length - kept.length;
            pieces = kept;
          }
          return { g: e.g, hits: e.hits, pieces, bytes: pieces.reduce((a, n) => a + bytesOf(n), 0) };
        }).filter((e) => e.pieces.length);
        // (ج) الترتيب بالدليل الأول (كام كلمة بتضرب نفس الوحدة)، وبعده الحجم.
        units.sort((a, b) => b.hits - a.hits || a.bytes - b.bytes || a.g - b.g);
        const picked = [];
        let pickedBytes = 0;
        let openedUnits = 0;
        for (const u of units) {
          if (picked.length >= maxPieces) break;
          if (picked.length && pickedBytes + u.bytes > maxBytes) continue;
          picked.push(...u.pieces.slice(0, maxPieces - picked.length));
          pickedBytes += u.bytes;
          openedUnits += 1;
        }
        const total = units.reduce((a, u) => a + u.pieces.length, 0);
        const gotA = await openPicked(picked, byN2, { deadline, budget, noWait });
        return { opened: gotA.opened, reused: gotA.reused, candidates: total, units: units.length, openedUnits, droppedByFp, exact: true, capped: total > picked.length, bytes: pickedBytes, downloaded: gotA.downloaded, late: gotA.late };
      }
    }
    if (!fpStore) return { opened: 0, candidates: 0 };
    const score = new Map();
    for (const meta of manifest || []) {
      const n = Number(meta.n);
      // المفتوح مش بيتشال من الترشيح: لو هو الأقرب للكلمة، لازم يتحسب في
      // السقف ويترجع «مستخدم» بدل ما يتحسب ناقص (نفس سبب تعديل مسار فهرس
      // الكلمات: الترشيح قبل الاختيار كان بيخلّي كل استعلام ينزّل من جديد).
      const f = fpStore.get(n);
      if (!f) continue;
      let c = 0;
      for (const t of clean) if (alt(t).some((v) => mayContain(f, v))) c += 1;
      if (c) score.set(n, c === clean.length ? c + 1 : c);
    }
    const byN = new Map((manifest || []).map((m) => [Number(m.n), m]));
    // نفس القاعدة هنا: الأقوى مطابقة الأول، وبين المتساويين الأصغر الأول
    // (البصمة تقريبية، فالتساوي شائع).
    const order = [...score.entries()]
      .sort((a, b) => b[1] - a[1]
        || (Number(byN.get(a[0])?.bytes) || 0) - (Number(byN.get(b[0])?.bytes) || 0)
        || a[0] - b[0])
      .map(([n]) => n);
    if (!order.length) return { opened: 0, candidates: 0, bytes: 0 };
    const pick = [];
    let reused = 0;
    let bytes = 0;
    for (const n of order) {
      if (pick.length + reused >= maxPieces) break;
      const meta = byN.get(n) || {};
      const want = Number(meta.bytes) || 0;
      // السقف بالبايتات: بنوقف قبل ما نعدّيه (القطعة الأولى دايمًا بتاخد مكانها).
      if ((pick.length + reused) && bytes + want > maxBytes) break;
      // مفتوحة أصلًا: بتتحسب في السقف (البايتات محمّلة فعلًا) بس مش بتتنزّل.
      if (open.has(n)) { reused += 1; bytes += want; continue; }
      pick.push(n);
      bytes += want;
    }
    const gotB = await openPicked(pick, byN, { deadline, budget, noWait });
    return { opened: gotB.opened, reused, candidates: order.length, capped: order.length > gotB.opened + reused, bytes, downloaded: gotB.downloaded, late: gotB.late };
  }

  // ── إجابة من الخريطة من غير تنزيل ──
  // البحث كان بينزّل ٥٠٠ ميجا قبل ما يقول أي حاجة، وبسقف البايتات ده بيفتح
  // ~١٦ قطعة من ١٥٧ مرشح — فالملف الصح غالبًا مش بينهم والرد بيطلع «مفيش
  // نتيجة» والكلمة موجودة جوه عشرات الكتب. الخريطة عارفة الكلمة → الملف
  // بالظبط، فالإجابة بتيجي منها ببلاش، والتنزيل يبقى للسطور بس ولما
  // المرشحين قليلين.
  // ⚠️ السقف ٥٠٠ مش ٢٠٠: القياس (٢٤ ديسمبر) طلع وسيط ١٧٤ مجموعة وأقصى
  // ٤١٠، فالـ٢٠٠ كانت بتقص استعلامات كاملة قبل ما الأسماء تتشال منها أصلاً.
  // ⚠️ السقف ٢٠٠٠: بعد ما الأسماء اتحمّلت (٧٦٨٦ قطعة)، لسه الهدف مش بيظهر
  // لأن التقاطع بيعدّي ٥٠٠ مجموعة والقصّ كان عشوائي — بنجيب كل اللي في
  // التقاطع ونسيب الترتيب للرد.
  async function mapMatches(tokens = [], { maxGroups = 2000, resolveUids = null } = {}) {
    const empty = { groups: 0, pieces: [], uids: [], complete: false, known: 0, total: 0, big: false, noUids: false };
    if (!wiStore || !wiStore.unitsFor) return empty;
    await needIndex();
    const clean = tokens
      .filter(Boolean)
      .map((t) => String(t).replace(/["*()]/g, ' ').trim())
      .filter((t) => t && indexable(t));
    if (!clean.length) return empty;
    const alt = (t) => (t.startsWith('\u0627\u0644') && t.length > 4 ? [t, t.slice(2)] : [t, `\u0627\u0644${t}`]);
    const perWord = [];
    let known = 0;
    for (const t of clean) {
      let units = null;
      for (const v of alt(t)) {
        const u = wiStore.unitsFor(v);
        if (u && u.length) { units = u; break; }
      }
      if (units) { known += 1; perWord.push(units); } else perWord.push(null);
    }
    if (!known) return { ...empty, total: clean.length };
    const knownUnits = perWord.filter(Boolean);
    const piecesByG = new Map();
    for (const units of knownUnits) {
      for (const u of units) if (!piecesByG.has(u.g)) piecesByG.set(u.g, u.pieces || []);
    }
    // تقاطع على مستوى المجموعة (المجموعة = الملف لما الخريطة عارفة القطعة→الملف)
    let inter = null;
    for (const units of knownUnits) {
      const gs = new Set(units.map((u) => u.g));
      inter = inter ? new Set([...inter].filter((g) => gs.has(g))) : gs;
    }
    let picked = inter && inter.size ? [...inter] : [];
    // مفيش تقاطع: بنرجع للمجموعات اللي فيها أكتر كلمات — الاسترجاع قبل الدقة
    let anyWord = false;
    if (!picked.length) {
      anyWord = true;
      const hits = new Map();
      for (const units of knownUnits) for (const u of units) hits.set(u.g, (hits.get(u.g) || 0) + 1);
      picked = [...hits.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, maxGroups)
        .map(([g]) => g);
    } else if (picked.length > maxGroups) {
      picked = picked.slice(0, maxGroups);
    }
    const pieces = new Set();
    const uids = new Set();
    // كام قطعة مطابقة بتشاور على كل ملف: ده أقوى دليل ترتيب عندنا من غير
    // تنزيل. ملف عنده ٤٠ قطعة فيها الكلمات أقوى من ملف عنده قطعة واحدة،
    // والاسم لوحده مش كفاية لأن عشرين ملف ممكن يكون اسمهم فيه نفس الكلمات.
    const counts = new Map();
    for (const g of picked) {
      const ps = piecesByG.get(g) || (wiStore.piecesOfGroup ? wiStore.piecesOfGroup(g) : []);
      for (const p of ps) {
        pieces.add(p);
        if (wiStore.uidsFor) for (const u of wiStore.uidsFor(p)) {
          const k = String(u);
          uids.add(k);
          counts.set(k, (counts.get(k) || 0) + 1);
        }
      }
    }
    // أسماء الملفات: الفهرس بيحملها للقطع الجديدة بس. اللي ناقص بيتجاب من
    // خريطة «قطعة ← ملفات» المحفوظة في الحالة، من غير أي تنزيل.
    if (!uids.size && resolveUids && pieces.size) {
      try {
        const got = await resolveUids([...pieces].slice(0, 2000));
        for (const u of got || []) if (u) uids.add(String(u));
      } catch { /* من غير أسماء: النداء اللي فوق بيقرر ينزّل ولا لأ */ }
    }
    return {
      groups: picked.length,
      pieces: [...pieces],
      uids: [...uids],
      counts,
      complete: known === clean.length && !anyWord,
      known,
      total: clean.length,
      big: pieces.size > 50,
      // قطع اتلقيت بس الخريطة مش عارفة أسماء ملفاتها (بلوكات قديمة):
      // ساعتها الأسماء لازم تيجي من التنزيل، فالنداء اللي فوق بيقرر.
      noUids: uids.size === 0 && pieces.size > 0,
    };
  }

  // ── تعبئة خريطة «قطعة ← ملفات» ──
  // الخريطة دي بتخلّي البحث يسمّي الكتب من غير تنزيل، وناقصة عند معظم القطع
  // القديمة (اتبنَت قبل ما الجدول يتسجّل). التعبئة بتفتح قطعة واحدة كل مرة
  // وبتسجّل اللي جواها — مفيش أي حاجة تانية بتتغير، والقطع نفسها ما بتتمسحش.
  // ── عدّاد القطع اللي البحث بيصطدم بيها ──
  // التعبئة كانت بتمشي على الأصغر الأول، والقياس (٢٤ ديسمبر) قال إن اللي
  // بيتسمّى مش هو اللي الاستعلامات بتوصله: ٥٠٠ مجموعة متطابقة وفيها ١٧ اسم
  // بس. فالقطع اللي البحث بيلمسها بتتعدّ هنا، والتعبئة بتبدأ بيها.
  const pieceHits = new Map();
  function notePieces(list = []) {
    for (const n of list) {
      const num = Number(n);
      if (Number.isFinite(num)) pieceHits.set(num, (pieceHits.get(num) || 0) + 1);
    }
  }

  async function fillPieceNames({ hasName = () => false, priority = [], maxPieces = 400, maxBytes = 2 * 1024 * 1024 * 1024, parallel = 2, deadline = 0 } = {}) {
    if (!download || typeof onPieceOpen !== 'function') return { filled: 0, bytes: 0, left: 0 };
    const byN = new Map((manifest || []).map((m) => [Number(m.n), m]));
    // ⚠️ الأصغر الأول، مش الأكبر. القياس (٢٣ ديسمبر، أول تشغيل للتعبئة):
    // الأكبر الأول صرف الـ٤٠ جيجا اليومية على ٦٠ قطعة بس — ٧٠٠ ميجا للقطعة
    // الواحدة في المتوسط، لأن أكبر الكتب هي اللي بتتقصّ الأول. والاسم اللي
    // بيدخل الخريطة قيمته في إن البحث يلاقي كتاب، مش في حجم الكتاب. الأصغر
    // الأول بيدي ~١٦٠٠ اسم في نفس ال٤٠ جيجا (متوسط القطعة ٢٥ ميجا)،
    // فالتغطية بتوصل لكل القطع في أيام مش شهور.
    // الأولوية: القطع اللي البحث وصّلها (بالترتيب اللي جاي من برّه)، وبعدها
    // الأصغر — لأن الصغير بيدي أسماء أكتر في نفس الجيجابايت.
    const prio = new Map();
    (priority || []).forEach((n, i) => { if (!prio.has(Number(n))) prio.set(Number(n), i); });
    const todo = [...byN.keys()]
      .filter((n) => !hasName(n))
      .sort((a, b) => {
        const pa = prio.has(a) ? 0 : 1;
        const pb = prio.has(b) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        if (pa === 0) return prio.get(a) - prio.get(b);
        return (Number(byN.get(a)?.bytes) || 0) - (Number(byN.get(b)?.bytes) || 0);
      });
    if (!todo.length) return { filled: 0, bytes: 0, left: 0 };
    let filled = 0;
    let bytes = 0;
    const queue = todo.slice();
    const workers = Array.from({ length: Math.max(1, Math.min(parallel, queue.length)) }, async (_, w) => {
      const tmpPath = join(dir, `namework-${w}.db`);
      while (queue.length) {
        if (filled >= maxPieces || bytes >= maxBytes) break;
        if (deadline && Date.now() > deadline) break;
        const n = queue.shift();
        const meta = byN.get(n);
        const want = Number(meta?.bytes) || 0;
        // قطعة أكبر من الباقي من ميزانية اليوم: بنسيبها لبكرة بدل ما نعدّي
        // السقف بضربة واحدة (حصل: ١٣ جيجا في قطعة واحدة).
        if (want > maxBytes - bytes) continue;
        try {
          const enc = await download(meta.asset, SEG_ASSET(n));
          rmSync(tmpPath, { force: true });
          await writeGunzipped(enc, tmpPath);
          const db = openSegment(tmpPath);
          const uids = uidsOfDb(db);
          try { db.close(); } catch { /* مقفولة */ }
          rmSync(tmpPath, { force: true });
          if (uids.length) {
            await onPieceOpen({ n, uids });
            filled += 1;
            bytes += want;
          }
        } catch (err) {
          log(`⚠️ تعبئة الأسماء: قطعة ${n} مش اتفتحت — ${String(err?.message || err).slice(0, 100)}`);
        }
      }
    });
    await Promise.all(workers);
    return { filled, bytes, left: todo.length - filled };
  }

  // بيفضّي مساحة على الديسك بشيل أقدم قطعة مفتوحة (النسخة الأصلية على الريلز).
  async function makeRoom(want, budget) {
    let used = 0;
    for (const seg of segments) { try { used += statSync(seg.path).size; } catch { /* اتشالت */ } }
    while (used + want > budget && openedOrder.length > 1) {
      const oldN = openedOrder.shift();
      const i = segments.findIndex((s) => s.n === oldN);
      if (i < 0) continue;
      const seg = segments[i];
      let sz = 0;
      try { sz = statSync(seg.path).size; } catch { /* خلاص */ }
      try { seg.db.close(); } catch { /* مقفولة */ }
      try { rmSync(seg.path, { force: true }); } catch { /* مش مشكلة */ }
      segments.splice(i, 1);
      used -= sz;
    }
    return used;
  }

  function search(tokens = [], { limit = 8, perSegment = 5, weights = null } = {}) {
    const clean = tokens
      .filter(Boolean)
      .map((t) => String(t).replace(/["*()]/g, ' ').trim())
      .filter(Boolean);
    if (!clean.length) return [];
    // الكلمة العامة (موجودة في نص القناة) مش شرط للنتيجة: لو اشترطناها،
    // أي سطر فيه "كورس" أو "دبلومة" بيبقى مطابقة. بنشترط الكلمات المميزة
    // بس (اللي وزنها عالي)، والعامة بتدخل الترتيب من غير ما تبقى شرط.
    const w = weights && typeof weights.get === 'function' ? weights : null;
    const weightOf = (t) => (w ? (w.get(t) ?? 1) : 1);
    const required = w ? clean.filter((t) => weightOf(t) >= 0.55) : clean;
    const gate = required.length ? required : clean;
    // الأول: العبارة كاملة زي ما المستخدم كتبها (أدق بكتير لاسم مادة أو دكتور).
    // لو مفيش ولا نتيجة، بنرجع لـ AND على الكلمات المميزة.
    const exprs = [];
    if (clean.length > 1) exprs.push(`"${clean.join(' ')}"`);
    // كلمات البحث بتوصل مطبَّعة (من غير "ال")، والسطر مخزّن زي ما هو. فبنحاول
    // الشكلين لكل كلمة: "برمجه" و"البرمجه". من غير كده البحث بالعربي كان
    // بيضيّع كل سطر فيه الكلمة بـ"ال" — ودي أغلب السطور.
    const alt = (t) => (t.startsWith('\u0627\u0644') && t.length > 4 ? [t, t.slice(2)] : [t, `\u0627\u0644${t}`]);
    const tokenExpr = (t) => `(${alt(t).map((v) => `"${v}"*`).join(' OR ')})`;
    exprs.push(gate.map(tokenExpr).join(' AND '));
    const hits = [];
    for (const expr of exprs) {
      for (const seg of segments) {
        let rows = [];
        try {
          rows = seg.db
            .prepare(`SELECT l.uid, l.lineno, l.text, COALESCE(fi.title, '') AS title, COALESCE(fi.ext, '') AS ext,
                             COALESCE(fi.added_at, 0) AS added_at,
                             bm25(lines_fts) AS rank
                        FROM lines_fts
                        JOIN lines l ON l.id = lines_fts.rowid
                   LEFT JOIN files fi ON fi.uid = l.uid
                       WHERE lines_fts MATCH ? ORDER BY rank LIMIT ?`)
            .all(expr, perSegment);
        } catch { continue; }
        for (const r of rows) {
          if (isJunkLine(r.text)) continue;
          hits.push({
            uid: r.uid,
            title: r.title || '',
            ext: r.ext || '',
            lineno: r.lineno,
            line: r.text,
            segment: seg.n,
            added_at: Number(r.added_at || 0),
            score: -Number(r.rank || 0),
          });
        }
      }
      if (hits.length) break; // العبارة الكاملة لقت حاجة: مش محتاجين الأوسع
    }
    if (!hits.length) return [];
    // الترتيب عالمي على كل القطع: قبل كده كان بيتراكم بالترتيب اللي القطع
    // اتقريت بيه، فأحسن مطابقة ممكن تتشال وأي مطابقة تانية تتعرض.
    hits.sort((a, b) => b.score - a.score);
    const best = hits[0].score || 0;
    // العتبة النسبية بتتطبق على طول: السطر اللي مطابقته نص مطابقة أحسن سطر
    // مش نتيجة، ولو كانت واحدة بس. قبل كده العتبة كانت بتشتغل لما النتايج
    // تزيد عن ٢٠ بس، فسطر واحد ضعيف كان بيظهر كأنه أحسن نتيجة.
    const floor = best > 0 ? best * 0.5 : 0;
    // ── وزن الاسم والحداثة ──
    // bm25 لوحده بيقيس السطر: ملف اسمه زي اللي المستخدم كتبه كان بيتغلب عليه
    // ملف تاني فيه الكلمة عابرة في سطر. هنا بنحوّل درجة السطر لمقياس ٠..١٠٠
    // وبعدين بنضيف وزن الاسم (العبارة كاملة / كل الكلمات / الاسم نفسه) ووزن
    // الحداثة، فالمطابقة الحقيقية تطلع فوق.
    const phrase = normalizeAr(clean.join(' '));
    const qTokens = searchTokens(clean.join(' '));
    const nowSec = Math.floor(Date.now() / 1000);
    for (const h of hits) {
      const t = normalizeAr(h.title || '');
      let bonus = 0;
      let cov = 0;
      if (t && qTokens.length) {
        cov = qTokens.filter((q) => t.includes(q)).length / qTokens.length;
        bonus += cov * 70;
        if (cov === 1) bonus += 40;
        if (phrase && t.includes(phrase)) bonus += 200;
        if (t === phrase) bonus += 100;
      }
      const ageDays = h.added_at ? (nowSec - h.added_at) / 86400 : 999;
      if (ageDays >= 0 && ageDays < 30) bonus += ((30 - ageDays) / 30) * 50;
      const lineNorm = normalizeAr(h.line || '');
      h.line_score = best > 0 ? Math.round((h.score / best) * 100) : 0;
      h.score = h.line_score + Math.round(bonus);
      // سطر الإثبات اللي بيتعرض تحت كل نتيجة: ليه النتيجة دي طلعت
      const bits = [];
      if (t && phrase && t === phrase) bits.push('اسم الملف نفسه');
      else if (t && phrase && t.includes(phrase)) bits.push('العبارة كاملة في الاسم');
      else if (cov === 1) bits.push('كل الكلمات في الاسم');
      else if (cov > 0) bits.push('بعض الكلمات في الاسم');
      if (phrase && lineNorm.includes(phrase)) bits.push('العبارة كاملة في السطر');
      else if (qTokens.length && qTokens.every((q) => lineNorm.includes(q))) bits.push('كل الكلمات في السطر');
      if (ageDays >= 0 && ageDays < 7) bits.push('ملف جديد');
      h.why = bits.join(' · ');
    }
    const byUid = new Map();
    for (const h of hits) {
      if (floor && h.line_score < 35) continue;
      const k = String(h.uid);
      const prev = byUid.get(k);
      if (!prev || h.score > prev.score) byUid.set(k, h);
    }
    const out = [...byUid.values()].sort((a, b) => b.score - a.score).slice(0, limit);
    // السياق: السطر اللي قبله واللي بعده من نفس القطعة
    for (const h of out) {
      try {
        const seg = segments.find((x) => Number(x.n) === Number(h.segment));
        if (!seg) continue;
        const around = seg.db.prepare('SELECT lineno, text FROM lines WHERE uid = ? AND lineno BETWEEN ? AND ? ORDER BY lineno').all(h.uid, h.lineno - 1, h.lineno + 1);
        const before = around.find((x) => x.lineno === h.lineno - 1);
        const after = around.find((x) => x.lineno === h.lineno + 1);
        h.before = before ? before.text : null;
        h.after = after ? after.text : null;
      } catch { h.before = null; h.after = null; }
    }
    return out;
  }

  // الحقيقة من جوّه القطع نفسها: كام كتاب وكام حرف متسجّلين فعلاً في الفهرس.
  // stats().items بيعتمد على مانيڤست، والمانيڤست ممكن يكون ناقص — فالعدّ ده
  // هو الرقم اللي يتقال عنه "باحِث".
  // ⚠️ العدّ ده بيمشي على كل القطع (278 قطعة · 175 مليون سطر = حوالي 10
  // دقايق). لو عملناه في سطر واحد العملية كلها بتتجمّد: مفيش نبضة، مفيش رد
  // على رسالة، والحارس الداخلي نفسه بيقف (المؤقتات بتتنفّس مع الـ event
  // loop). فبنستنى لحظة كل كام قطعة عشان البوت يفضل حي وهو بيعدّ.
  const breathe = () => new Promise((r) => setImmediate(r));
  const YIELD_EVERY = 6;

  // الأرقام بتتحفظ مع بصمة القطع، فالتشغيل الجاي بيستعملها على طول بدل ما
  // يعدّ 175 مليون سطر من الأول كل مرة (ده اللي كان بيوقّف البوت).
  let totalsCache = null;
  let countsTrusted = true;
  // ⚠️ عدّ ناقص: قطع في المانيڤست ما اتقريتش (تنزيل فشل). مجموعها أقل من
  // الحقيقة، ولو حفظناه الرقم اللي بيتقال للمالك بينزل من غير ما حاجة تضيع.
  // فبنحتفظ بآخر رقم كامل، والعدّ الناقص بيتعرض بس وما بيتحفظش.
  let missingPieces = 0;
  let lastGoodTotals = null;
  let partialTotals = null;

  // بصمة القطع: أرقام القطع نفسها. أي إضافة، أي إعادة بناء، أي قطعة بتتشال
  // بتغيّرها — فالأرقام المحفوظة ما بتفضلش شغالة على فهرس اتغيّر.
  function fingerprint() {
    return segments.map((s) => Number(s.n)).sort((a, b) => a - b).join(',');
  }

  function counts() {
    if (!uidCharsCache || !totalsCache) return null;
    return {
      pieces: segments.length,
      fingerprint: fingerprint(),
      trusted: countsTrusted,
      at: Date.now(),
      totals: { books: totalsCache.books, lines: totalsCache.lines, chars: totalsCache.chars },
      uidChars: Object.fromEntries(uidCharsCache),
    };
  }

  // إجمالي الحروف المفهرسة من غير ما نعمل خريطة الكتب كلها: counts() بيرجّع
  // uidChars كمان، وده كتير على سطر بيتطبع مع كل ملف. null = لسه ما اتحسبش.
  function charsTotal() {
    return totalsCache ? Number(totalsCache.chars) || 0 : null;
  }

  // بترجّع true لو الأرقام المحفوظة بتنطبق على القطع اللي محمّلة دلوقتي بالظبط
  function hydrateCounts(saved) {
    if (!saved) return false;
    {
      const t0 = saved.totals || {};
      if (Number(t0.lines) > 0 || Number(t0.books) > 0) {
        lastGoodTotals = { books: Number(t0.books) || 0, lines: Number(t0.lines) || 0, chars: Number(t0.chars) || 0 };
      }
    }
    if (saved.trusted === false) return false;
    // ⚠️ الوضع الانتقائي: القطع مش محمّلة عند البداية (بتتنزّل وقت الحاجة)،
    // فمقارنة العدد باللي محمّل كانت بتفشل في كل تشغيل، والأرقام المحفوظة
    // كانت بتترمي. النتيجة كانت أغلى من رقم غلط: `uidCharsCache` يفضل فاضي،
    // فخطوة المقارنة في runner/gha.mjs تشوف كل علامة كوربس في الداتابيز
    // «نصها مش في القطع» وتشيلها — يعني الفهرس بيبدأ من صفر كل تشغيل،
    // والملفات بتتنزّل وتتقرا من الأول. المرجع هنا هو المانيڤست مش الديسك.
    // الشرط الباقي: كل قطعة كانت البصمة المحفوظة بتعتمد عليها لازم تكون
    // لسه في المانيڤست؛ لو قطعة ضاعت فعلاً، الأرقام مش موثوقة.
    if (SELECTIVE) {
      const have = new Set((manifest || []).map((x) => Number(x.n)));
      const need = String(saved.fingerprint ?? '').split(',').map((x) => Number(x)).filter((x) => x > 0);
      if (need.some((n) => !have.has(n))) return false;
    } else {
      if (Number(saved.pieces) !== segments.length) return false;
      if (String(saved.fingerprint ?? '') !== fingerprint()) return false;
    }
    const m = new Map();
    for (const [k, v] of Object.entries(saved.uidChars || {})) m.set(String(k), Number(v) || 0);
    const t = saved.totals || {};
    uidCharsCache = m;
    totalsCache = { books: Number(t.books) || m.size, lines: Number(t.lines) || 0, chars: Number(t.chars) || 0 };
    return true;
  }

  async function totals() {
    if (totalsCache) return { ...totalsCache };
    if (partialTotals) return { ...(lastGoodTotals || partialTotals), partial: true, missingPieces };
    const books = new Set();
    let lines = 0;
    let chars = 0;
    let i = 0;
    for (const seg of segments) {
      try {
        const r = seg.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(length(text)), 0) AS c FROM lines').get();
        lines += Number(r?.n) || 0;
        chars += Number(r?.c) || 0;
        for (const u of seg.db.prepare('SELECT DISTINCT uid FROM lines').all()) books.add(String(u.uid));
      } catch { /* قطعة مش مقروءة */ }
      i += 1;
      if (i % YIELD_EVERY === 0) await breathe();
    }
    const sum = { books: books.size, lines, chars };
    if (missingPieces > 0) {
      // في قطع ما اتقريتش: المجموع ده أقل من الحقيقة. بنرجّع آخر رقم كامل
      // (أو الناقص لو مفيش رقم كامل قبل كده)، وبنعلّم إنه ناقص، وما بنحفظوش
      // مكان الأرقام السليمة.
      partialTotals = sum;
      countsTrusted = false;
      return { ...(lastGoodTotals || sum), partial: true, missingPieces };
    }
    lastGoodTotals = sum;
    totalsCache = sum;
    return { ...sum };
  }

  // كام حرف مفهرس لكل كتاب، من جوّه القطع: بيتجمّع مرة واحدة، وبعد كده
  // بيتحدّث بالملف اللي بيتضاف بس — مش بيتشال كله كل ملف زي الأول.
  let uidCharsCache = null;
  async function uidChars() {
    if (uidCharsCache) return uidCharsCache;
    const m = new Map();
    let i = 0;
    for (const seg of segments) {
      try {
        for (const r of seg.db.prepare('SELECT uid, COALESCE(SUM(length(text)), 0) AS c FROM lines GROUP BY uid').all()) {
          const k = String(r.uid);
          m.set(k, (m.get(k) || 0) + Number(r.c));
        }
      } catch { /* قطعة مش مقروءة */ }
      i += 1;
      if (i % YIELD_EVERY === 0) await breathe();
    }
    uidCharsCache = m;
    return m;
  }

  // مجموع الحروف اللي دخلت القطع دي لكتاب واحد — بنحدّث بيه الكاش بالفرق
  // بدل ما نعيد العدّ كله.
  function charsOfUid(segs, rawUid) {
    let c = 0;
    for (const seg of segs) {
      try {
        const r = seg.db.prepare('SELECT COALESCE(SUM(length(text)), 0) AS c FROM lines WHERE uid = ?').get(String(rawUid));
        c += Number(r?.c) || 0;
      } catch { /* مش قاتل */ }
    }
    return c;
  }

  // بعد إضافة كتاب: زوّد عدده في الكاش بدل ما نصفّره. لو الكاش لسه ما اتعملش
  // بنسيبه فاضي، وأول uidChars() بيعدّ كل حاجة صح من الأول.
  function sizeOfUid(segs, rawUid) {
    let n = 0;
    let c = 0;
    for (const seg of segs) {
      try {
        const r = seg.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(length(text)), 0) AS c FROM lines WHERE uid = ?').get(String(rawUid));
        n += Number(r?.n) || 0;
        c += Number(r?.c) || 0;
      } catch { /* مش قاتل */ }
    }
    return { lines: n, chars: c };
  }

  // charsOverride: اللي بيقيس الحروف وقت البناء بيمرّرها هنا. القطعة اللي
  // بترفع بتتقفل وتتشال من segments قبل النداء، فسؤالها بعد كده بيرجع صفر —
  // وده اللي كان بيخلّي عدّاد الحروف واقف والملفات بتتضاف (مليار حرف الملف
  // كان بيتسجل «+0»).
  function bumpUidChars(rawUid, segs, charsOverride = null) {
    if (!uidCharsCache) return;
    const k = String(rawUid);
    const had = uidCharsCache.has(k);
    const sz = sizeOfUid(segs, rawUid);
    const chars = charsOverride === null || charsOverride === undefined ? sz.chars : (Number(charsOverride) || 0);
    uidCharsCache.set(k, Number(uidCharsCache.get(k) || 0) + chars);
    // الإجماليات بتتحدّث بنفس الفرق، مش بتتعاد من الأول
    if (totalsCache) {
      totalsCache.chars += chars;
      totalsCache.lines += sz.lines;
      if (!had) totalsCache.books += 1;
    }
  }

  // كل الكتب اللي نصها موجود فعلاً في القطع المحمّلة. ده اللي بيتقارن بيه
  // اللي البوت فاكره إنه محفوظ.
  async function knownUids() {
    if (uidCharsCache) return new Set(uidCharsCache.keys());
    const out = new Set();
    let i = 0;
    for (const seg of segments) {
      try {
        for (const u of seg.db.prepare('SELECT DISTINCT uid FROM lines').all()) out.add(String(u.uid));
      } catch { /* قطعة مش مقروءة */ }
      i += 1;
      if (i % YIELD_EVERY === 0) await breathe();
    }
    return out;
  }

  // الملف ده نصه موجود في الكوربس فعلاً؟ (بيمنع إعادة تنزيل ملف اتحفظ
  // بس العلامة بتاعته ما اتكتبتش في الداتابيز)
  function has(uid) {
    const key = String(uid);
    if (uidCharsCache) return uidCharsCache.has(key);
    for (const seg of segments) {
      try {
        if (seg.db.prepare('SELECT 1 FROM lines WHERE uid = ? LIMIT 1').get(key)) return true;
      } catch { /* قطعة مش مقروءة */ }
    }
    return false;
  }

  // قفل القطعة الحالية لو كبرت عن حد معيّن (عشان النص يتثبت على الريسورس
  // بدل ما يستنى آخر التشغيل — تشغيل 5.7 ساعة معناه نص كتير معلّق).
  async function flush(minBytes = 0) {
    if (!current) return null;
    let size = 0;
    try { size = statSync(current.path).size; } catch { size = 0; }
    if (size < minBytes) return null;
    return close();
  }

  function stats() {
    return {
      segments: segments.length,
      items: segments.reduce((s, x) => s + (x.items || 0), 0),
      bytes: segments.reduce((s, x) => s + (x.bytes || 0), 0),
      current: current ? current.n : null,
    };
  }

  function files() {
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  // ── كتاب كبير على الديسك: بنقسّمه بالبايت على حدود السطور ──
  // كل جزء بيبني قطعته لوحده، وكلهم بنفس الـ uid — فكتاب واحد بيبقى كذا قطعة
  // تحت نفس المعرّف، والبحث بيجمعهم. مفيش سلسلة واحدة كبيرة في الذاكرة، فمفيش
  // سقف 500 مليون حرف ولا نص بيتقص.
  // ⚠️ بناء القطع بيشغّل عمليات node تقيلة (تقسيم نص 200 ميجا لقطع). على
  // رانر بـ4 أنوية، لو أكتر من ملفين بيتبنوا في نفس الوقت البوت بيبقى مشغول
  // بالكامل والردود بتستنى: اتقاس رد استنى 27 ثانية والملف بيتبني في نفس
  // اللحظة. فبنحدد عدد البنائين المتزامنين، وبنشغّل العمليات بـ nice عشان
  // الردود والسحب ياخدوا الأولوية على الفهرسة.
  // جرّبنا 3 بنائين في نفس الوقت (طلب صاحب البوت سرعة أكبر): أول ساعة طلعت
  // حوالي 9 ملفات في الساعة بدل 7، لكن البناء الواحد بقى ياخد 15 دقيقة بدل 6،
  // وبعد شوية التشغيل اتعلّق خالص ومحدش عرف يقرا منه لوج. رجعنا لـ2 لحد ما
  // نعرف سبب التعليق. القياس: ملفين = حوالي 7 ملفات في الساعة، وكل ملف بياخد
  // 17 دقيقة (6 تنزيل وفك + 6 بناء + استنى فتحة).
  const BUILD_SLOTS = Math.max(1, Number(process.env.CORPUS_BUILD_SLOTS || 2));
  let buildsRunning = 0;
  const buildWaiters = [];
  async function withBuildSlot(fn) {
    if (buildsRunning >= BUILD_SLOTS) await new Promise((r) => buildWaiters.push(r));
    buildsRunning += 1;
    try { return await fn(); } finally {
      buildsRunning -= 1;
      const next = buildWaiters.shift();
      if (next) next();
    }
  }
  const NICE = ['/usr/bin/nice', '/bin/nice'].find((p2) => { try { return existsSync(p2); } catch { return false; } }) || '';

  async function addShardedFromPath(rawUid, filePath, rawMeta = {}, workers = 0) {
    const beforeSegs = segments.slice();
    const uid = cleanText(rawUid);
    const meta = { ...rawMeta, title: cleanText(rawMeta?.title), ext: cleanText(rawMeta?.ext) };
    const size = statSync(filePath).size;
    if (!size) return { added: false, lines: 0, segments: 0 };
    const cores = Number(workers) || Math.max(1, Math.min(4, cpus().length));
    // عدد القطع على قدر حجم النص: الكتاب الصغير قطعة واحدة. من غير كده كل كتاب
    // كان بيعمل 4 قطع، والريلز ليها حد 1000 ملف — كنا هنقف في نص الطريق.
    const MIN_PART = 48 * 1024 * 1024;
    const want = Math.max(1, Math.min(cores, Math.ceil(size / MIN_PART)));
    const bounds = [0];
    for (let k = 1; k < want; k += 1) {
      let pos = Math.floor((size * k) / cores);
      let found = -1;
      while (pos < size && found < 0) {
        const len = Math.min(65536, size - pos);
        const win = Buffer.alloc(len);
        const fd = openSync(filePath, 'r');
        try { readSync(fd, win, 0, len, pos); } finally { closeSync(fd); }
        const i = win.indexOf(10);
        if (i >= 0) found = pos + i + 1;
        else pos += len;
      }
      if (found > bounds[bounds.length - 1] && found < size) bounds.push(found);
    }
    bounds.push(size);
    const tmp = join(dir, `byfile-${String(uid).replace(/[^\w-]/g, '_')}`);
    mkdirSync(tmp, { recursive: true });
    const parts = [];
    for (let k = 0; k < bounds.length - 1; k += 1) {
      const from = bounds[k];
      const to = bounds[k + 1];
      if (to <= from) continue;
      parts.push({ from, to, out: join(tmp, `seg-${k + 1}.db`) });
    }
    const t0 = Date.now();
    let tSlot = 0;
    // الرفع بيبدأ أول ما أول جزء يخلص بناء، مش بعد ما كل الأجزاء تخلص: كل
    // قطعة بتاخد نص دقيقة ترفع، وكان الوقت ده بيتجمع كله في الآخر بعد البناء.
    let sealing = Promise.resolve();
    const made = [];
    const lineSum = { n: 0 };
    const charSum = { n: 0 };
    let done = 0;
    const results = await withBuildSlot(() => { tSlot = Date.now(); return Promise.all(parts.map((p2) => new Promise((res, rej) => {
      const script = fileURLToPath(new URL('./index-chunk.mjs', import.meta.url));
      const args = [script, filePath, String(p2.from), String(p2.to), p2.out,
        String(uid), String(meta.title || meta.clean_title || ''), String(meta.ext || '')];
      const child = NICE
        ? spawn(NICE, ['-n', '10', process.execPath, ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
        : spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.on('close', (code) => {
        if (code !== 0) return rej(new Error(`عامل ${p2.out} وقف بـ ${code}`));
        let parsed = {};
        try { parsed = JSON.parse(out.trim() || '{}'); } catch { parsed = {}; }
        sealing = sealing.then(async () => {
          const n = nextN++;
          const db = openSegment(p2.out);
          const seg = { n, db, path: p2.out, items: 1, bytes: 0 };
          segments.push(seg);
          // قبل القفل: بعده القطعة بتتقفل وتتشال من segments والعدّاد بيشوف صفر.
          try { charSum.n += Number(db.prepare('SELECT COALESCE(SUM(length(text)), 0) AS c FROM lines WHERE uid = ?').get(String(uid))?.c) || 0; } catch { /* مش قاتل */ }
          const sealed = await sealSegment(seg, { mustUpload: true });
          made.push(sealed);
          lineSum.n += Number(parsed.lines) || 0;
          done += 1;
          log(`🧱 ${uid}: جزء ${done}/${parts.length} اترفع (${Number(parsed.lines) || 0} سطر)`);
        });
        return res({ ...parsed, out: p2.out });
      });
    }))); });
    // السجل كان بيطلع كله في الآخر: بناء ورفع ملف 3 جيجا بيقعد ربع ساعة من
    // غير أي سطر، فأي مراقب (أو الواتش دوج) يفتكره واقف ويقوم مبوّظ الشغل.
    // بنطبع سطر قبل ما نبدأ وسطر بعد كل جزء بيترفع.
    log(`⏳ ${uid}: بناء ${results.length} جزء من ملف ${size} بايت`);
    const total = lineSum.n;
    // المجلد المؤقت بيتشال مهما حصل: لو الرفع فشل، الأجزاء الخام كانت بتفضل
    // على الديسك ومحدش بيمسحها.
    try {
      await sealing;
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* مش قاتل */ }
    } catch (err) {
      try { rmSync(tmp, { recursive: true, force: true }); } catch { /* مش قاتل */ }
      throw err;
    }
    bumpUidChars(uid, segments.filter((x) => !beforeSegs.includes(x)), charSum.n);
    log(`📐 ${uid}: ملف ${size} بايت · حدود ${bounds.length - 1} · سطور كل جزء ${results.map((r) => r.lines).join('/')}`);
    log(`🧩 ${uid}: ${total} سطر على ${made.length} قطعة في ${((Date.now() - t0) / 1000).toFixed(1)} ث`);
    return { added: true, lines: total, segments: made.length };
  }

  return { load, add, addSharded, addShardedFromPath, close, flush, search, ensurePiecesFor, mapMatches, fillPieceNames, notePieces, pieceHits: () => pieceHits, fpBackfill,
    pendingSave: () => ({ wi: wiPending, fp: fpPending }),
    flushIndexes: async () => { await maybeSaveFp(true); await maybeSaveWi(true); },
    beforeIndex: needIndex,
    setBeforeIndex: (fn) => { beforeIndexHook = fn; }, loadState: () => ({ done: loadDone, segments: segments.length }), stats, totals, charsTotal, knownUids, uidChars, bumpUidChars, counts, hydrateCounts, files, has, _segments: segments, _dir: dir };
}
