// ═══════════════════════════════════════════════════════════════════════
//  الـ runtime المشترك: نفس الكود بيشتغل على جهازك وعلى GitHub Actions.
//  الفرق الوحيد إن اللي بيشغّله هو اللي بيحدد امتى يقف (deadline).
//
//  كل حاجة هنا فوق طبقة التخزين (store) والمراسلة (messenger):
//  لو حبيت تنقل لـ D1 أو أي حاجة تانية، بتغيّر adapter واحد بس.
// ═══════════════════════════════════════════════════════════════════════

import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, openSync, readSync, closeSync, statSync, readdirSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir, freemem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { downloadFile as downloadFileCore, freeDiskBytes, downloadFileToPath, withRetry, redactToken, dropCachedCopy, probeFile, probeCachedSize } from '../src/adapters/tg-download.mjs';
import { concatToFile } from '../src/adapters/disk-join.mjs';
import { guessPasswords, variants, sourceOf } from '../src/core/password-guess.mjs';
import { installCommands as coreInstallCommands } from '../src/core/commands.js';
import { readConfig } from '../src/core/ports.js';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { createTelegramMessenger } from '../src/adapters/telegram-api.js';
import { extractInWorker } from './extract-pool.mjs';
import { sizeOfFile, sumDirBytes, watchBytes as watchBytesRaw } from './progress-watch.mjs';
import { hostPathFor } from '../src/adapters/tg-download.mjs';
import { extractText } from '../extractor/extract-text.mjs';
import { partOf, setStatus, setReason } from '../src/core/partsets.js';
import { joinParts, canJoin, planDiskJoin, needsMemoryBuffer } from '../src/core/join.js';
import { applyExtractedText } from '../src/core/extract.js';
import { setFullArchiveMode, isArchive, ARCHIVE_EXT } from '../extractor/archive.mjs';
import { setOcrMode, takeOcrPages } from '../extractor/ocr.mjs';
import { shouldKeepServerCopy } from '../src/core/cache-policy.mjs';
import { createRetainedCopies } from './retained.mjs';
import { createSpaceGuard } from './space-guard.mjs';
import { shouldSweepCorpusDir } from './corpus-sweep.mjs';

// اللوج بيمشي على stdout بتاع GitHub Actions والريبو عام، فأي حد بيقرا
// الـ Actions بيشوفه. بنطبع نوع المشكلة بس مش نصها: رسالة 7-Zip مثلًا فيها
// أسامي الملفات اللي جوّه أرشيفه. النص الكامل بيتخزن في الداتابيز المشفّرة.
export function errorTag(msg) {
  const m = String(msg || '');
  if (/wrong file_id|temporarily unavailable|مش متاح/i.test(m)) return 'تيليجرام: الملف مش متاح';
  if (/fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|UND_ERR|aborted/i.test(m)) return 'الشبكة قطعت';
  if (/too many requests|retry after|\b429\b/i.test(m)) return '429';
  if (/file is too big/i.test(m)) return 'أكبر من الحد';
  if (/errno=2|listfile/i.test(m)) return '7-Zip listfile';
  if (/7-?zip|\b7z\b/i.test(m)) return '7-Zip';
  if (/ENOSPC|مساحة/i.test(m)) return 'مساحة';
  if (/باسورد|password/i.test(m)) return 'باسورد';
  return 'سبب تاني — التفاصيل في الداتابيز';
}

/** آيدي الشات بيتقصر على آخر 4 أرقام: اللوج عام، مش لازم حد يعرف القناة */
/** استنى قبل المحاولة الجاية: 15، 30، 60، 120، وبعدها 240 دقيقة كسقف */
export function backoffMinutes(tries) {
  const n = Math.max(1, Number(tries) || 1);
  return Math.min(240, 15 * 2 ** Math.min(4, n - 1));
}

export function shortChat(chatId) {
  const s = String(chatId || '');
  return s.length > 4 ? `…${s.slice(-4)}` : s;
}

// فوق الحجم ده بنفكّ في worker لوحده (القياس في bench/extract-throughput.mjs)
const WORKER_MIN_BYTES = Number(process.env.EXTRACT_WORKER_MIN_BYTES || 1048576);
// سقف ضم المجموعات على الديسك (افتراضي 24 جيجا، ويتظبط من DISK_JOIN_MAX_BYTES)
// فوق الحجم ده بننزّل الملف على الديسك ونفكّه من المسار بدل ما نحطه في الذاكرة
// كان 256 ميجا، فأي أرشيف 100-250 ميجا كان بيتفك في الرام: سلسلة نص واحدة
// وسقف 250 مليون حرف. من 64 ميجا وطالع بيتنزّل على الديسك والنص بيتكتب هناك،
// فمفيش سلسلة واحدة ومفيش سقف.
const DISK_SINGLE_MIN = Number(process.env.DISK_SINGLE_MIN_BYTES || 67108864); // 64 ميجا
// ذاكرة الرام: ملف واحد كبير + السيرفر المحلي وصّلوا التشغيل لـ١٣ جيجا من
// ١٦. القاعدة: اللي في الإيد يخلص، ومبنبدأش ملف جديد والرام ضيقة.
const MIN_FREE_MB = Number(process.env.MIN_FREE_MB || 2500);
let activeExtractions = 0;
const DISK_JOIN_OPTS = Number(process.env.DISK_JOIN_MAX_BYTES || 0) > 0
  ? { max: Number(process.env.DISK_JOIN_MAX_BYTES) }
  : {};

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ── قراءة الإعدادات: من البيئة، وبتكمّل من .env لو موجود ──
export function loadEnv() {
  const env = { ...process.env };
  // data/.env هو المكان الافتراضي للأسرار (data/ مستثنى من git)
  for (const file of [join(ROOT, 'data', '.env'), join(ROOT, '.env'), join(ROOT, 'runner', '.env')]) {
    try {
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const eq = t.indexOf('=');
        if (eq === -1) continue;
        const k = t.slice(0, eq).trim();
        const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (!(k in env)) env[k] = v;
      }
    } catch {
      // مفيش ملف، ماشي
    }
  }
  return env;
}

// نبضة من مسار الاستخراج نفسه: الشغل الثقيل بيسدّ حلقة الأحداث، فالمؤقت
// بتاع النبضة بيوصل متأخر والحارس بيعتبر التشغيل ميت وهو شغال. الهوك ده
// بيتنادى بعد كل ملف يخلص، فالتشغيل المشغول بيفضل «حي» فعلاً.
let progressTick = null;
export function setProgressTick(fn) { progressTick = typeof fn === 'function' ? fn : null; }
function tickProgress() { try { if (progressTick) progressTick(); } catch { /* مش قاتل */ } }

// عدّاد مداخل الصوت/الفيديو عبر التشغيل كله. السطر في اللوج مش كفاية: اللوج
// مقفول ومش بيتقرا غير بعد ما التشغيل يموت. الرقم ده بيتكتب على فرع الحالة
// (state/av.txt) عشان يبقى مقروء في أي لحظة، وهو اللي بيحدد سقف التحويل.
const avRunning = { archives: 0, members: 0, bytes: 0, transcribed: 0, minutes: 0 };

export function avTotals() { return { ...avRunning }; }

export function createRuntime(envIn) {
  const env = envIn || loadEnv();
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error('ناقص TELEGRAM_BOT_TOKEN. حطه في .env في جذر المشروع.');
  }

  const DB_PATH = env.DB_PATH || join(ROOT, 'data', 'reven.db');
  mkdirSync(dirname(DB_PATH), { recursive: true });

  const store = createSqliteStore(DB_PATH, { searchMode: env.SEARCH_MODE });
  // كوربس النص الكامل: بيتحط من بره (gha.mjs) بعد ما الداتابيز تفتح، لأن
  // المانيفست بتاعه محفوظ جوه الداتابيز نفسها. البحث بيقراه من store.corpus.
  const corpusRef = { value: null };
  Object.defineProperty(store, 'corpus', { get: () => corpusRef.value, configurable: true, enumerable: false });
  // في النسخة الملف الواحد (bundle) الـ schema بيتحط جوه الكود وقت البناء
  const schemaSql =
    typeof __REVEN_SCHEMA__ === 'string'
      ? __REVEN_SCHEMA__
      : readFileSync(join(ROOT, 'schema.sql'), 'utf8');
  ensureSchema(store._db, schemaSql);

  const config = readConfig(env);
  const rawMessenger = createTelegramMessenger(env);
  // بنسجّل كل رد بيتبعت، عشان اللوج يثبت مين اتكلم وإمتى
  const messenger = {
    ...rawMessenger,
    // اللوج متاح للمنطق اللي جوه core من غير ما يعرف حاجة عن الكونسول
    log: (...a) => log(...a),
    async sendText(chatId, text) {
      const r = await rawMessenger.sendText(chatId, text);
      log(`رد → ${shortChat(chatId)} (${String(text || '').length} حرف)`);
      return r;
    },
    async sendDocument(chatId, doc) {
      const r = await rawMessenger.sendDocument(chatId, doc);
      log(`ملف → ${shortChat(chatId)}: ${r?.ok ? 'تم' : `فشل — ${r?.description || 'من غير سبب'}`}`);
      return r;
    },
    async sendItem(chatId, item) {
      const r = await rawMessenger.sendItem(chatId, item);
      log(`ملف الفهرسة → ${shortChat(chatId)}: ${item?.uid || ''} ${r?.ok ? 'تم' : `فشل — ${r?.description || 'من غير سبب'}`}`);
      return r;
    },
  };
  const app = createApp({ store, messenger, config });

  // باسوردات الأرشيف: من البيئة أو من data/archive-passwords.txt (مش في الريبو).
  // ما بتتطبعش ولا تتسجل في اللوج أبداً.
  function loadPasswords() {
    const fromEnv = String(env.ARCHIVE_PASSWORDS || '');
    const raw = fromEnv || (() => {
      try {
        return readFileSync(join(ROOT, 'data', 'archive-passwords.txt'), 'utf8');
      } catch {
        return '';
      }
    })();
    return String(raw)
      .split(/[\n,]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }
  const passwords = loadPasswords();

  // كل سطر لوج بيعدي من هنا، والتوكن بيتشال منه بالبناء مش بالنسيان.
  const log = (...a) => console.log(
    `[${new Date().toISOString()}]`,
    ...a.map((x) => (typeof x === 'string' ? redactToken(x) : x)),
  );

  // منيو الأوامر في تيليجرام — بتتظبط في كل تشغيل
  const installCommands = () => coreInstallCommands(messenger, log);
  const now = () => Math.floor(Date.now() / 1000);

  // ── تنزيل ملف من تيليجرام ──
  // مع السيرفر المحلي (--local) الملف بيبقى على الديسك ومفيش حد 20 ميجا.
  const apiBase = String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  const downloadFile = (fileId) =>
    withRetry(() => downloadFileCore({ api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId }));

  // ── مرجع الملف بوظ؟ نقرا الرسالة الأصلية تاني ──
  // تيليجرام بيحط جوه الـ file_id مرجع (file_reference) بيبوظ مع الوقت. الملف
  // نفسه موجود في القناة، بس المرجع القديم بيترفض فورًا ("الملف مش متاح" في
  // ثواني). الحل زي الاسترجاع: بنحوّل الرسالة لنفس القناة، بناخد المرجع
  // الجديد من النسخة، وبنمسح النسخة على طول. مفيش أي حاجة بتتساب في القناة.
  // عدد السطور في ملف كبير من غير ما نقراه كله في الذاكرة
  const countFileLines = (file) => {
    try {
      const fd = openSync(file, 'r');
      const buf = Buffer.alloc(1 << 20);
      let lines = 0;
      let n;
      try {
        while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
          for (let i = 0; i < n; i += 1) if (buf[i] === 10) lines += 1;
        }
      } finally { closeSync(fd); }
      return lines;
    } catch { return 0; }
  };

  const refreshFileId = async (chatId, messageId) => {
    // ⚠️ ممنوع نلمس قناة صاحب البوت: الطريق ده بيعمل نسخة من الرسالة جوه
    // القناة وبيمسحها عشان يجيب مرجع ملف جديد. مقفول افتراضيًا.
    if (String(env.CHANNEL_REFORWARD || '0') !== '1') return null;
    if (!chatId || !messageId) return null;
    const base = `${apiBase}/bot${env.TELEGRAM_BOT_TOKEN}`;
    const post = async (method, body) => {
      const res = await fetch(`${base}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
      return res.json().catch(() => null);
    };
    const fw = await post('forwardMessage', { chat_id: chatId, from_chat_id: chatId, message_id: Number(messageId) });
    if (!fw?.ok) return null;
    const m = fw.result || {};
    try { await post('deleteMessage', { chat_id: chatId, message_id: m.message_id }); } catch { /* مش قاتل */ }
    const doc = m.document || m.video || m.audio || m.voice || null;
    return doc?.file_id || null;
  };

  // مرجع جديد لملف واحد: بيرجّع الـ file_id الجديد أو null
  const refreshJob = async (job, label) => {
    const fresh = await refreshFileId(job.chat_id, job.message_id);
    if (!fresh || fresh === job.file_id) return null;
    await store.setFileId(job.uid, fresh);
    job.file_id = fresh;
    log(`  ♻️ ${label} — مرجع الملف اتجدد من الرسالة الأصلية`);
    return fresh;
  };

  // ── استخراج النص: في نفس العملية، مفيش حد 10 مللي ثانية ──
  // استخراج بمجموعة عمّال: كذا ملف في نفس الوقت، والطابور بيتفضّى باستمرار.
  // كل ملف بيتحفظ لوحده أول ما يخلص، فإعادة التشغيل بتكمّل من مكانها.
  const watchBytes = (label, getters, opts) => watchBytesRaw(log, label, getters, opts);
  // حجز مساحة مشترك: 20 تنزيل بيشوفوا نفس الرقم = الديسك بيخلص والتشغيل بيموت
  // في نص سطر من غير خطأ (115.9 جيجا → 2.5 جيجا في 33 دقيقة).
  // نسخ السيرفر المحلي اللي بتفضل على الديسك: سجل واحد بيتفك وقت الحاجة.
  // من غير السجل ده الأرضية ما كانتش بتتحفظ في التشغيل الطويل، لأن النسخ
  // بتتراكم (الملفات اللي بتفشل أو تتخطى بتسيب نسختها) ومحدش بيمسحها غير
  // عند خلاص نفس الملف.
  const retained = createRetainedCopies({ drop: (p) => dropCachedCopy(p) });
  // مسح ديسك السيرفر المحلي نفسه: الملف المصدر ملوش لازمة بعد ما القطعة
  // تترفع — لو احتجناه تاني بينزل من تيليجرام تاني. من غير المسح ده الكاش
  // بياكل الديسك كله في التشغيل الطويل (وصلنا ٩ جيجا فاضي من ١١٨).
  const sweepCacheDir = (needBytes, olderThanMs = 5 * 60 * 1000) => {
    const dir = String(process.env.TBA_HOST_DIR || '').trim();
    if (!dir) return { freed: 0, n: 0 };
    let entries = [];
    const walk = (d, depth) => {
      if (depth > 3) return;
      let names = [];
      try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of names) {
        const full = join(d, e.name);
        if (e.isDirectory()) { walk(full, depth + 1); continue; }
        let st = null;
        try { st = statSync(full); } catch { continue; }
        // ملف اتكتب في آخر ٥ دقايق = تنزيل شغال، ما نلمسوش
        if (Date.now() - st.mtimeMs < olderThanMs) continue;
        entries.push({ full, size: st.size, at: st.mtimeMs });
      }
    };
    walk(dir, 0);
    entries.sort((a, b) => a.at - b.at);
    let freed = 0;
    let n = 0;
    for (const f of entries) {
      if (freed >= needBytes) break;
      try { unlinkSync(f.full); freed += f.size; n += 1; } catch { /* مش مشكلة */ }
    }
    return { freed, n };
  };
  // مسح دوري مستقل عن ضيق المساحة: الكاش بيكبر مع الوقت، ولو استنينا
  // الأرضية يبقى بنوصلها كل مرة. كل ٥ دقايق بنشيل أي نسخة سيرفر أقدم من
  // ١٠ دقايق — الملف اللي بيتنزّل دلوقتي عمره أقل من كده، فما بيتلمسش.
  let lastSweepSkipLog = 0;
  try {
    setInterval(() => {
      try {
        const r = sweepCacheDir(Number.MAX_SAFE_INTEGER, 10 * 60 * 1000);
        if (r.n) log(`  🧹 كاش السيرفر المحلي (دوري): ${r.n} ملف · ${Math.round(r.freed / 1048576)} ميجا`);
      } catch { /* التنضيف مش قاتل */ }
      // مجلد الفهرس نفسه: الدفعة بعد ما تترفع مالهاش لازمة على الديسك،
      // وبيانات الشغل بتثبت إنه بياكل ١٥ جيجا في ١٠ دقايق. بنمسح ملفات
      // أقدم من ٢٠ دقيقة وبنسجل الحجم قبل وبعد.
      // ⚠️ بس لما المساحة تبقى قليلة: القطع دي كاش البحث. المسح بالعمر بس
      // كان بيمسح الكاش وهو شغال (استعلام دافي خد ١٦ دقيقة بدل ثواني،
      // والديسك فيه ١١٦ جيجا فاضي). تحت الحد بننضّف زي الأول.
      try {
        const dir = String(process.env.CORPUS_DIR || '/tmp/reven-corpus');
        const freeNow = freeDiskBytes('/tmp');
        if (!shouldSweepCorpusDir({ freeBytes: freeNow })) {
          if (Date.now() - lastSweepSkipLog > 30 * 60 * 1000) {
            lastSweepSkipLog = Date.now();
            log(`🧊 مجلد الفهرس: ${Math.round(Number(freeNow) / 1048576)} ميجا فاضي — القطع بتفضل كاش للبحث`);
          }
        } else {
          const before = dirBytes(dir);
          let n = 0;
          const walk = (d, depth) => {
            if (depth > 2) return;
            let ns = [];
            try { ns = readdirSync(d, { withFileTypes: true }); } catch { return; }
            for (const x of ns) {
              const f2 = join(d, x.name);
              if (x.isDirectory()) { walk(f2, depth + 1); continue; }
              let st = null;
              try { st = statSync(f2); } catch { continue; }
              if (Date.now() - st.mtimeMs < 20 * 60 * 1000) continue;
              try { unlinkSync(f2); n += 1; } catch { /* مش مشكلة */ }
            }
          };
          walk(dir, 0);
          const after = dirBytes(dir);
          if (n) log(`  🧹 مجلد الفهرس: ${n} ملف · ${Math.round(before / 1048576)} → ${Math.round(after / 1048576)} ميجا`);
        }
      } catch { /* التنضيف مش قاتل */ }
    }, 5 * 60 * 1000).unref?.();
  } catch { /* مش قاتل */ }
  const reapFor = async (needBytes) => {
    const r = await retained.reap(needBytes);
    if (r.n) log(`  🧹 نسخ محفوظة اتشالت عشان المساحة: ${r.n} نسخة · ${Math.round(r.freed / 1048576)} ميجا`);
    let freed = Number(r.freed) || 0;
    let n = Number(r.n) || 0;
    if (freed < needBytes) {
      const extra = sweepCacheDir(Number(needBytes) - freed);
      if (extra.n) log(`  🧹 كاش السيرفر المحلي: ${extra.n} ملف · ${Math.round(extra.freed / 1048576)} ميجا`);
      freed += extra.freed;
      n += extra.n;
    }
    return { freed, n };
  };
  // مسارات نسخ السيرفر المحلي جوّه الكونتينر، فحجمها ما بيتقاسش من الجهاز
  // على طول. بنقيس نسخة الهوست لو موجودة، وإلا بناخد حجم الملف اللي نعرفه.
  const copyBytes = (p, fallback = 0) => {
    try {
      const h = hostPathFor(p);
      const b = h ? sizeOfFile(h) : 0;
      return b > 0 ? b : Math.max(0, Number(fallback) || 0);
    } catch { return Math.max(0, Number(fallback) || 0); }
  };
  const dirBytes = (d) => {
    let sum = 0;
    const walk = (x, depth) => {
      if (depth > 2) return;
      let ns = [];
      try { ns = readdirSync(x, { withFileTypes: true }); } catch { return; }
      for (const e of ns) {
        const f2 = join(x, e.name);
        if (e.isDirectory()) { walk(f2, depth + 1); continue; }
        try { sum += statSync(f2).size; } catch { /* مش مشكلة */ }
      }
    };
    walk(d, 0);
    return sum;
  };
  // مساحة الديسك بالمجلد كل ١٠ دقايق: سطر واحد بيقول مين بياكل الديسك.
  try {
    setInterval(() => {
      try {
        const parts = [];
        const roots = [process.env.TBA_HOST_DIR || '', '/tmp'].filter(Boolean);
        for (const root of roots) {
          let names = [];
          try { names = readdirSync(root, { withFileTypes: true }); } catch { continue; }
          for (const e of names) {
            if (!e.isDirectory()) continue;
            const full = join(root, e.name);
            let sum = 0;
            const walk = (d, depth) => {
              if (depth > 2) return;
              let ns = [];
              try { ns = readdirSync(d, { withFileTypes: true }); } catch { return; }
              for (const x of ns) {
                const f2 = join(d, x.name);
                if (x.isDirectory()) { walk(f2, depth + 1); continue; }
                try { sum += statSync(f2).size; } catch { /* مش مشكلة */ }
              }
            };
            walk(full, 0);
            if (sum > 200 * 1048576) parts.push(`${e.name}=${Math.round(sum / 1048576)}`);
          }
        }
        parts.sort();
        if (parts.length) log(`💽 ديسك بالمجلد (ميجا): ${parts.slice(0, 8).join(' · ')}`);
      } catch { /* السطر مش قاتل */ }
    }, 10 * 60 * 1000).unref?.();
  } catch { /* مش قاتل */ }
  const spaceGuard = createSpaceGuard({ freeBytes: () => freeDiskBytes('/tmp'), reap: reapFor });
  // تنضيف بدري: الأرضية (٢٥ جيجا) بتحمي التشغيل من الموت، بس وقتها الشغل
  // بيقف. بنفكّ النسخ المحفوظة أول ما الفاضي ينزل ٧٠ جيجا عشان ما نوصلش لها.
  const EARLY_REAP_BYTES = Number(process.env.EARLY_REAP_BYTES || 70 * 1024 * 1024 * 1024);
  let reaping = false;
  setInterval(async () => {
    if (reaping) return;
    try {
      const free = freeDiskBytes('/tmp');
      if (!Number.isFinite(free) || free >= EARLY_REAP_BYTES) return;
      reaping = true;
      await reapFor(EARLY_REAP_BYTES - free);
    } catch { /* التنضيف مش قاتل */ } finally { reaping = false; }
  }, 120 * 1000);

  // deadline: آخر لحظة مسموح نبدأ فيها ملف جديد. من غيرها الاستخراج بيسحب
  // لحد 300 ملف في النداء الواحد، فالتشغيل ما بيقدرش يقف في وقته ويتقتل على
  // سقف الـ 350 دقيقة وهو في نص ملف — وده اللي خلّى تشغيل كامل (47 دقيقة)
  // يخلص صفر ملفات.
  async function extractionPass(limit = 5, concurrency = Number(env.EXTRACT_CONCURRENCY || 1), opts = {}) {
    // مرحلة الأرشيف الكامل بتتعلّم في الإعدادات، والاستخراج بيمشي على وضعها
    // التغطية الكاملة دايمًا: كل مدخل في الأرشيف بيتقري، مش عينة. الإعداد
    // القديم (full_archive) بقى مش مؤثر — ده كان بيسيب 200 مدخل بس.
    try { setFullArchiveMode(true); } catch { /* مش قاتل */ }
    try { setOcrMode(String((await store.getSetting('ocr_mode')) || '') === '1'); } catch { /* مش قاتل */ }
    // تيليجرام بيرد 429 مع "retry after N" لما نطلب كتير. بنحترمه ونستنى بدل ما نحرق الملفات.
    const floodUntil = Number(await store.getSetting('flood_until')) || 0;
    if (floodUntil > Math.floor(Date.now() / 1000)) {
      log(`استخراج: واقف لحد ${new Date(floodUntil * 1000).toISOString()} (تيليجرام طلب استنى)`);
      return 0;
    }
    // نطاق الفهرس: ملفات القناة المتثبتة بس (لو فيه نطاق)
    let scope = String((await store.getSetting('scope_chat')) || '').trim();
    if (!scope) {
      // نفس احتياطي gha: القناة المتثبتة ممكن تكون محفوظة في الريبو
      try {
        const fb = JSON.parse(readFileSync(new URL('./scope.json', import.meta.url), 'utf8'));
        const id = String(fb?.chat_id || '').trim();
        if (id) { scope = id; await store.setSetting('scope_chat', id); }
      } catch { /* مفيش */ }
    }
    // من غير نطاق مفيش استخراج: ما نلمسش قنوات تانية بالغلط
    if (!scope) return 0;
    // ── مرحلة الأسماء (pass one) قبل أي قراية محتوى ──
    // الرخيص اللي بيتسجل: اسم الملف ومساره وحجمه ونوعه (مفهرسين بالفعل من
    // لحظة التصنيف)، والأرشيف كمان قايمة اللي جوّه من غير ما يتفكّ ولا يتقرا
    // أي مدخل. الملف بيتعلّم 'listed' مش 'done'، فالمرور الكامل بيرجع له
    // بعدين ويقرا محتواه — مفيش ملف بيتشال ومفيش سقف.
    // الترتيب مقصود: البحث يبقى مفيد بالأسماء والقوايم الأول، والقراية
    // العميقة تكمّل بعده بمعدل الماكينة.
    const INDEX_PASS = String(env.INDEX_PASS || '').trim().toLowerCase();
    try {
      const n = await store.markListedNonArchives(ARCHIVE_EXT, scope);
      if (n) log(`📇 مرحلة الأسماء: ${n} ملف (مش أرشيف) اتسجل بالاسم — محتواه لسه ما اتقراش`);
    } catch { /* مش قاتل */ }
    let listingMode = INDEX_PASS === 'meta';
    if (!listingMode && INDEX_PASS !== 'full') {
      try { listingMode = Number((await store.archivePending(ARCHIVE_EXT, scope)).n || 0) > 0; } catch { listingMode = false; }
    }
    // نوع الشغل: 'ocr' بياخد الممسوح بس، 'normal' بيستثنيه. الاتنين بيتقسّموا
    // شرائح بنفس الهاش، فمفيش ملف بيتعمل مرتين.
    const KIND = String(env.WORK_KIND || '').trim();
    let kindSet = null;
    if (KIND === 'ocr' || KIND === 'normal') {
      try { kindSet = new Set(await store.ocrPending(5000, scope)); } catch { kindSet = new Set(); }
      setOcrMode(KIND === 'ocr');
    }
    // شريحة الشغل: كل شريحة بتاخد ملفات مختلفة بالهاش على الـ uid.
    // بنسحب سلة أكبر ونفلتر، عشان الشريحة ما تفضلش فاضية وهي ليها ملفات.
    let jobs;
    {
      const SLICE = (() => {
        const m = String(env.SLICE || '').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        if (!m) return null;
        const k = Number(m[1]);
        const n = Number(m[2]);
        if (!(n > 1) || !(k >= 1) || k > n) return null;
        return { k, n };
      })();
      // تقسيم ثابت: تلت السعة للملفات اللي ما اتقرتش (والجديد فيها الأول)،
      // والباقي للملفات اللي لسه بتكمّل. مفيش قسم بيقدر يجوّع التاني.
      const cap = limit * (SLICE ? SLICE.n : 1);
      const wideFresh = await store.takeJobs(Math.min(2, cap), scope, 'fresh');
      const unreadShare = Math.max(1, Math.round(cap / 3));
      const wideUnread = await store.takeJobs(unreadShare, scope, 'unread');
      const wideRest = await store.takeJobs(cap, scope, 'partial');
      // من غير تكرار: نفس الملف ممكن يطلع في قسمين، ولو اتسحب مرتين بيتعمل مرتين
      const seen = new Set();
      const wide = [...wideFresh, ...wideUnread, ...wideRest].filter((j) => {
        if (seen.has(j.uid)) return false;
        seen.add(j.uid);
        return true;
      }).slice(0, cap);
      if (!SLICE) jobs = wide;
      else {
        const of = (uid) => {
          let h = 0;
          const str = String(uid || '');
          for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
          return (h % SLICE.n) + 1;
        };
        jobs = wide.filter((j) => of(j.uid) === SLICE.k).slice(0, limit);
      }
    }
    if (listingMode) {
      // مرحلة الأسماء: الأرشيف اللي لسه ما اتسجلش. اسم الملف مفهرس أصلاً،
      // فاللي ناقص هو قايمة اللي جوّه — وهي اللي بتخلي الكورس يتلاقى باسم
      // المدرب أو المجلد اللي جوّه الأرشيف.
      const wideL = await store.takeListingJobs(limit, scope, ARCHIVE_EXT);
      const listingJobs = wideL.slice(0, Math.max(1, Math.ceil(limit / 2)));
      // ⚠️ نصيب للقراية في نفس اللفة: الملفات اللي اسمها متسجل ومحتواها لسه.
      // قبل كده القراية كانت مستنية طابور الأرشيف يخلص، فعدّاد السطور واقف
      // ساعات والمستخدم بيقراه كأن البوت مات. الاتنين بقوا يمشوا مع بعض.
      let contentJobs = [];
      try { contentJobs = await store.takeListedJobs(Math.max(1, limit - listingJobs.length), scope); } catch { contentJobs = []; }
      const merged = [];
      for (let i = 0; i < Math.max(listingJobs.length, contentJobs.length); i += 1) {
        if (listingJobs[i]) merged.push({ ...listingJobs[i], __list: true });
        if (contentJobs[i]) merged.push({ ...contentJobs[i], __list: false });
      }
      jobs = merged;
    }
    if (kindSet) {
      // الـ OCR مقفول: علامات قديمة ما تمنعش الشغلانة العادية من الأرشيف.
      jobs = jobs.filter((j) => (KIND === 'ocr' ? kindSet.has(j.uid) : true));
    }
    if (!jobs.length) return 0;
    const workers = Math.max(1, Math.min(concurrency, jobs.length));
    if (listingMode) {
      const nl = jobs.filter((j) => j.__list).length;
      log(`📇 أسماء ${nl} ملف · 📖 قراية ${jobs.length - nl} ملف · ${workers} في نفس الوقت`);
    } else {
      log(`استخراج: ${jobs.length} ملف · ${workers} في نفس الوقت`);
    }
    let done = 0;
    let skippedByDeadline = false;
    const triesByUid = new Map(); // محاولات الملفات المؤقتة في اللفة الواحدة
    const queue = [...jobs];
    // ملف كبير واحد في المرة. مساحة الـ runner (~14 جيجا) ما بتستحملش اتنين
    // 4 جيجا مع بعض: السيرفر المحلي بيحتفظ بنسخته + نسختنا + فك الضغط.
    // لما اتنين كبار نزلوا مع بعض، الديسك اتملى والتحميل فشل بـ
    // "wrong file_id or the file is temporarily unavailable".
    // ملفات كبيرة (أكثر من 256 ميجا) كانت واحدة في المرة، والكتب كلها كبيرة،
    // فالشغلانة كانت بتمشي ملف واحد مهما رفعنا التزامن — يعني السقف الحقيقي
    // للسرعة كان 1. دلوقتي BIG_PARALLEL (افتراضي 3) بسقف ديسك.
    const BIG_PARALLEL = Math.max(1, Number(env.BIG_PARALLEL || 3));
    let bigActive = 0;
    const bigWaiters = [];
    const withBigLock = async (fn) => {
      if (bigActive >= BIG_PARALLEL) await new Promise((r) => bigWaiters.push(r));
      bigActive += 1;
      try { return await fn(); }
      finally {
        bigActive -= 1;
        const next = bigWaiters.shift();
        if (next) next();
      }
    };
    // مفيش مساحة = حالة مؤقتة، مش عيب في الملف. بيرجع الطابور (بس بعد 3 محاولات
    // بنسجّله فشل بسبب واضح بدل ما يفضل يلف للأبد).
    const spaceHold = async (job, label, reason) => {
      const tries = (triesByUid.get(job.uid) || 0) + 1;
      triesByUid.set(job.uid, tries);
      const keep = tries < 3;
      log(`  ⏭ ${label} — ${reason}${keep ? ' — هرجّعه الطابور' : ' — سجّلته فشل'}`);
      // في مرحلة الأسماء الملف ما يتسجّلش 'failed': المحتوى لسه ما اتقراش
      // أصلاً، و'failed' معناها إنه خرج من الطابور. بيتعلّم 'listed' بسببه
      // والمرور الكامل بيرجع له.
      await store.ingestText(job.uid, { status: keep ? 'queued' : (job.__list ? 'listed' : 'failed'), error: reason, extracted_at: now() });
    };
    const work = async (job) => {
      // ⚠️ اللوج بيمشي على stdout بتاع GitHub Actions، والريبو عام — يعني أي
      // حد بيقرا الـ Actions بيشوفه. ممنوع اسم ملف أو نص رسالة هنا: الـ uid
      // والحجم كفاية للمتابعة، والاسم محفوظ في الداتابيز المشفّرة.
      const label = `${job.uid} · ${(Number(job.size || 0) / 1e6).toFixed(0)} ميجا`;
      // ── سقف تيليجرام: ملف أكبر من 2 جيجا مستحيل يتنزّل ──
      // الـ Bot API الرسمي سقفه 20 ميجا، والسيرفر المحلي 2 جيجا. الملفات
      // الأكبر من كده كانت بتفشل في كل لفة وتقف قدام أول الطابور (25 ملف
      // وقفوا الفهرسة أكتر من يوم). القرار: تتسجل بالاسم والكود والحجم
      // والتاريخ والكورس، والبحث يلاقيها بالاسم — ومحتواها ما يتقراش.
      // ⚠️ نص السبب متعمّد إنه ما يطابقش أي نمط في requeueFloodSkipped
      // (مفيش "file is too big" ولا "أكبر من 20 ميجا")، وإلا الملف كان
      // بيرجع الطابور كل تشغيل ويعيد نفس القصة.
      const BOT_API_MAX = Number(process.env.BOT_API_MAX_BYTES || 2 * 1024 * 1024 * 1024);
      const jobBytes = Number(job.size || 0);
      if (jobBytes > BOT_API_MAX) {
        const gb = (jobBytes / 1e9).toFixed(1);
        const reason = `أكبر من سقف تيليجرام (${gb} جيجا) — مفهرس بالاسم والكود`;
        log(`  📇 ${label} — ${reason} · البحث جواه مش متاح`);
        await store.ingestText(job.uid, { status: 'skipped', error: reason, text_chars: 0, lines: 0, extracted_at: now() });
        return;
      }
      // قياس الشغلانة: تنزيل / قراءة / فهرسة. الأرقام دي هي اللي بتقول لنا
      // فين الوقت بيروح، بدل التخمين.
      const tStart = Date.now();
      let tDown = 0;
      // ⚠️ لازم برّه الـ try: الـ finally تحت بيقرا joinDir، ولو عرّفناه جوّه
      // الـ try بيبقى مش موجود في الـ finally (ReferenceError بيموّت الدورة كلها).
      let joinedBuffer = null;
      let joinedPath = null;
      let joinedExt = '';
      let joinDir = null;
      // مسارات نسخ السيرفر المحلي اللي نزّلناها للشغل ده، وخلص ولا لأ.
      // لازم برّه الـ try كمان: الـ finally بيقراهم.
      const cachePaths = [];
      let okDone = false;
      let partInfo = null;
      const notePath = (p) => { if (p) cachePaths.push(p); };
      try {
        // ملف كبير على سيرفر محلي: لازم نتأكد إن فيه مساحة قبل ما ننزّله
        const needBytes = Number(job.size || 0) * 2.2 + 300 * 1024 * 1024;
        let freeB = freeDiskBytes('/tmp');
        if (Number.isFinite(freeB) && freeB < needBytes) {
          await reapFor(needBytes - freeB);
          freeB = freeDiskBytes('/tmp');
        }
        if (Number.isFinite(freeB) && freeB < needBytes) {
          await spaceHold(job, label, `مفيش مساحة: محتاج ${Math.ceil(needBytes / 1048576)} ميجا وفاضي ${Math.floor(freeB / 1048576)}`);
          return;
        }
        // جزء أرشيف؟ لازم نتأكد إن المجموعة كاملة قبل أي تنزيل
        // ⚠️ العنوان الخام هو اللي فيه رقم الجزء (x.zip.002). الاسم النضيف
        // بيتشال منه الامتداد، فكان كل جزء بيتعامل كملف لوحده ويتقال عليه
        // "نوع مش مدعوم للاستخراج" بدل ما يتضم مع باقي المجموعة.
        const part = partOf(job.title) || partOf(job.clean_title);
        if (part) partInfo = part;
        if (part) {
          const st = setStatus(await store.listPartSet(part.base));
          if (!st || !st.complete) {
            const reason = setReason(st);
            log(`  ⏭ ${label} — ${reason}`);
            await store.ingestText(job.uid, { status: 'skipped', error: reason, extracted_at: now() });
            return;
          }
          const gb = (st.bytes / 1e9).toFixed(1);
          const joinable = canJoin(st.bytes);
          const setExt = (String(part.base).match(/\.([A-Za-z0-9]{2,5})$/) || [])[1] || job.ext;
          if (!joinable.ok) {
            // أكبر من الذاكرة: بننزّل الأجزاء على الديسك ونضمّها هناك ونفتحها من المسار.
            // كل جزء بيتشال بعد ما يتلزق، فالذروة = المجموعة + جزء واحد.
            let plan = planDiskJoin(st.bytes, freeDiskBytes('/tmp'), DISK_JOIN_OPTS);
            if (!plan.ok) {
              await reapFor(Number(st.bytes || 0));
              plan = planDiskJoin(st.bytes, freeDiskBytes('/tmp'), DISK_JOIN_OPTS);
            }
            if (!plan.ok) {
              const reason = `مجموعة كاملة (${st.parts.length} جزء، ${gb} جيجا) — ${plan.reason}`;
              log(`  ⏭ ${label} — ${reason}`);
              await store.ingestText(job.uid, { status: 'skipped', error: reason, extracted_at: now() });
              return;
            }
            log(`  💾 ${label} — بضم ${st.parts.length} جزء (${gb} جيجا) على الديسك`);
            // فحص سريع لكل جزء قبل ما ننزّل أي بايت: جزء واحد ميت كان بيكلّف
            // ربع ساعة تنزيل على الفاضي في كل محاولة، والمجموعة دي بتفضل في
            // أول الطابور.
            for (const p of st.parts) {
              const mb = (Number(p.size || 0) / 1e6).toFixed(0);
              try {
                await probeFile({ api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId: p.file_id });
              } catch (err) {
                // مرجع بوظ: بنجيب واحد جديد من الرسالة الأصلية وبنحاول تاني مرة
                const fresh = await refreshFileId(p.chat_id || job.chat_id, p.message_id);
                if (!fresh) {
                  throw new Error(`الجزء ${p.index} (${mb} ميجا) مش متاح: ${String(err?.message || err).slice(0, 120)}`);
                }
                await store.setFileId(p.uid, fresh);
                p.file_id = fresh;
                log(`  ♻️ ${label} — الجزء ${p.index} (${mb} ميجا): مرجع جديد، بنحاول تاني`);
                await probeFile({ api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId: p.file_id });
                log(`  ✅ ${label} — الجزء ${p.index}: المرجع الجديد اشتغل`);
              }
            }
            joinDir = mkdtempSync(join(tmpdir(), 'reven-join-'));
            const dest = join(joinDir, `set.${setExt}`);
            const paths = [];
            for (const p of st.parts) {
              const f = join(joinDir, `p${String(p.index).padStart(3, '0')}`);
              // الجزء الواحد ممكن يكون 4 جيجا: السيرفر المحلي بيقعد دقايق
              // بينزّله من تيليجرام قبل ما يخدمه، فلازم صبر طويل زي الملف الكبير.
              // لو الجزء فشل، الخطأ لازم يقول أنهي جزء — عشان نعرف نصلّح إيه.
              let got;
              let sp = null;
              // حجم الجزء من الداتابيز قبل أي محاولة: عشان يبان لو نقطة الفشل
              // بتتحرك مع حجم الملف ولا واقفة على رقم ثابت.
              log(`  ▶️ ${label} — الجزء ${p.index}: بداية التنزيل ${Number(p.size || 0)} بايت`);
              try {
                got = await withRetry(async () => {
                  let n;
                  try {
                    n = await downloadFileToPath({
                      api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId: p.file_id, dest: f,
                      expectedSize: Number(p.size || 0) || null,
                      onPath: (x) => { sp = x; notePath(x); },
                    });
                  } catch (err) {
                    // كاش مكسور على السيرفر ما اتمسحش: مرجع جديد بيغيّر مكان
                    // الكاش، فالمحاولة الجاية بتقرا ملف سليم بدل نفس الناقص.
                    if (/CACHE_STUCK/.test(String(err?.message || ''))) {
                      const fresh = await refreshFileId(p.chat_id || job.chat_id, p.message_id);
                      if (fresh && fresh !== p.file_id) {
                        p.file_id = fresh;
                        log(`  ♻️ ${label} — الجزء ${p.index}: مرجع جديد بعد كاش مكسور`);
                      }
                    }
                    throw err;
                  }
                  // جزء نزل صفر بايت: النسخة اللي على السيرفر المحلي فاضية.
                  // قبل كده كنا بنضم الجزء الفاضي وبنفتح أرشيف ناقص، والقراية
                  // تقعد تلف على الفاضي وتقفل الطابور. بنشيل النسخة الفاضية
                  // وبنطلب الجزء تاني من تيليجرام.
                  // جزء ناقص مش صفر بالظبط: النسخة اللي على السيرفر المحلي
                  // بتوصل كام كيلو بايت وبتتحسب نجاح، فبنضم أرشيف ناقص.
                  // بنقارن بالحجم اللي في الداتابيز ونرمي أي جزء أقل من نصه.
                  const want = Number(p.size || 0);
                  if (!n || (want > 0 && n < want * 0.5)) {
                    if (sp) { try { dropCachedCopy(sp); } catch { /* مش قاتل */ } }
                    throw new Error(`الجزء ${p.index} نزل ${(n / 1e6).toFixed(1)} من ${(want / 1e6).toFixed(0)} ميجا EMPTY_PART`);
                  }
                  return n;
                }, { attempts: Number(env.PART_RETRY_ATTEMPTS || 48), delayMs: 15000, fixedDelay: true });
              } catch (err) {
                const mb = (Number(p.size || 0) / 1e6).toFixed(0);
                // سطر واحد بيقول كاش السيرفر موجود ولا لأ وبأي حجم: من غيره
                // "نزل ١٥ ميجا" بيبان زي "السيرفر بيموت في النص" وهما حالتين
                // مختلفتين تمامًا في التصليح.
                const cached = sp ? probeCachedSize(sp) : null;
                log(`  🧪 ${label} — الجزء ${p.index}: كاش السيرفر ${cached ? `${(cached.size / 1e6).toFixed(1)} ميجا` : 'مش موجود'}`);
                // ── تشخيص الفشل: مساحة الكونتينر والمضيف، وحجم الملف اللي
                // السيرفر بيقوله مقابل اللي في الداتابيز. من غير الأرقام دي
                // "نزل ١٥ ميجا" بيبان زي "مفيش مساحة" وهما حاجتين مختلفتين.
                try {
                  const box = String(process.env.TBA_CONTAINER || 'tba');
                  let inBox = 'مش مقروء';
                  try {
                    const out = String(execFileSync('docker', ['exec', box, 'df', '-B1', '/data'], { stdio: 'pipe', timeout: 60000 }) || '').trim().split('\n');
                    const f = out[out.length - 1].trim().split(/\s+/);
                    const avail = Number(f[3]);
                    if (Number.isFinite(avail)) inBox = `${(avail / 1e9).toFixed(1)} جيجا`;
                  } catch (e) { inBox = `مش مقروء (${String(e?.message || e).slice(0, 40)})`; }
                  const hostFree = (freeDiskBytes(process.env.TBA_HOST_DIR || '/tmp') / 1e9).toFixed(1);
                  let serverSize = 'مش مقروء';
                  try {
                    const pf = await probeFile({ api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId: p.file_id });
                    serverSize = `${pf.size} بايت`;
                  } catch (e) { serverSize = `مش مقروء (${String(e?.message || e).slice(0, 40)})`; }
                  log(`  🔍 ${label} — الجزء ${p.index}: داتابيز ${Number(p.size || 0)} بايت · السيرفر بيقول ${serverSize} · كاش ${cached ? cached.size : 0} بايت · ديسك الكونتينر فاضي ${inBox} · ديسك المضيف فاضي ${hostFree} جيجا`);
                } catch { /* التشخيص مش قاتل */ }
                throw new Error(`الجزء ${p.index} (${mb} ميجا) فشل تنزيله: ${String(err?.message || err).slice(0, 140)}`);
              }
              log(`  ⬇️ ${label} — الجزء ${p.index}: ${(got / 1e6).toFixed(1)} ميجا`);
              paths.push(f);
            }
            const joinedBytes = await concatToFile(paths, dest);
            log(`  💾 ${label} — اتضم ${(joinedBytes / 1e9).toFixed(2)} جيجا، بنفتحه من الديسك`);
            joinedPath = dest;
            joinedExt = setExt;
          } else {
            // مجموعة كاملة وجوه الحد: بننزّل الأجزاء بالترتيب ونضمّها ونفتحها مرة واحدة
            log(`  📦 ${label} — بضم ${st.parts.length} جزء (${gb} جيجا)`);
            const pieces = [];
            for (const p of st.parts) {
              pieces.push({ order: p.index, buffer: await downloadFile(p.file_id) });
            }
            joinedBuffer = joinParts(pieces);
            joinedExt = setExt;
            log(`  📦 ${label} — اتضم ${(joinedBuffer.length / 1e6).toFixed(1)} ميجا، بنفتحه`);
          }
        }
        // ملف واحد كبير: الذاكرة مش مكانه. بننزّله على الديسك ونفكّه من المسار.
        if (!joinedPath && !part && Number(job.size || 0) > DISK_SINGLE_MIN) {
          const mb = (Number(job.size || 0) / 1e6).toFixed(0);
          // 2.2 مش 1.3: الذروة الحقيقية = الملف + نصه المستخرج (حوالي الضعف)،
          // والحجز بنسبة أقل كان بيسمح لـ3 ملفات كبيرة إنها تنزّل مع بعض
          // والديسك ينزل تحت الأرضية (وصلنا 7.6 جيجا والتشغيل مات).
          const needB = Number(job.size) * 2.2 + 300 * 1024 * 1024;
          // الحجز: بنسجّل المساحة قبل ما ننزّل، والباقي بيستنى دوره بدل ما
          // كل الشغلانات تشوف نفس الفاضي وتخلّص الديسك.
          const gotSlot = await spaceGuard.reserve(needB);
          if (!gotSlot) {
            const freeB = freeDiskBytes('/tmp');
            await spaceHold(job, label, `مفيش مساحة كافية لملف ${mb} ميجا (فاضي ${Math.floor(freeB / 1048576)} ميجا)`);
            return;
          }
          try {
          joinDir = mkdtempSync(join(tmpdir(), 'reven-big-'));
          const dest = join(joinDir, `file.${job.ext || 'bin'}`);
          log(`  💾 ${label} — ملف ${mb} ميجا: بننزّله على الديسك (فاضي ${Math.floor(freeB / 1048576)} ميجا)`);
          // الملف الكبير: السيرفر المحلي ممكن يقول "مش متاح دلوقتي" وهو بينزّله
          // من داتا سنتر تيليجرام. بنستنى لحد 6 دقايق قبل ما نسيب الملف.
          // سطر انتظار طول ما السيرفر المحلي بيجيب الملف من تيليجرام: من غير
          // السطر ده البوت كان بيسكت دقايق، وحارس التعليق كان بيقفل التشغيل.
          const onWait = () => log(`  ⏳ ${label} — بنستنى السيرفر يجيب الملف`);
          const bigTry = () => withRetry(() => downloadFileToPath({
            api: apiBase, token: env.TELEGRAM_BOT_TOKEN, fileId: job.file_id, dest, onPath: notePath, onWait,
            expectedSize: Number(job.size || 0) || null,
          }), { attempts: Number(env.BIG_RETRY_ATTEMPTS || 24), delayMs: 15000, fixedDelay: true });
          // الملف الكبير: بنطبع البايتات اللي وصلت فعلًا على الديسك (الملف
          // بتاعنا + كاش السيرفر المحلي اللي بينزّل من تيليجرام في الأول).
          const stopBigWatch = watchBytes(label, [
            () => sizeOfFile(dest),
            () => sumDirBytes(process.env.TBA_HOST_DIR || ''),
          ]);
          try {
            try {
              await bigTry();
            } catch (err) {
              // مرجع الملف ممكن يكون بوظ: بنجيب واحد جديد ونحاول مرة واحدة كمان
              const fresh = await refreshJob(job, label);
              if (!fresh) throw err;
              await bigTry();
            }
          } finally { stopBigWatch(); }
          joinedPath = dest;
          joinedExt = job.ext;
          } finally { spaceGuard.release(needB); }
        }
        let buffer = joinedPath ? null : joinedBuffer;
        // مجموعة اتضمت على الديسك: مفيش داعي ننزّل الجزء الأول في الذاكرة.
        // كان بيفشل بـ ERR_FS_FILE_TOO_LARGE على أي جزء فوق 2 جيجا.
        if (needsMemoryBuffer({ joinedPath, joinedBuffer })) {
          try {
            buffer = await downloadFile(job.file_id);
          } catch (err) {
            const fresh = await refreshJob(job, label);
            if (!fresh) throw err;
            buffer = await downloadFile(job.file_id);
          }
        }
        // الملفات الصغيرة: الاستخراج فيها أسرع من تكلفة فتح worker (القياس في bench).
        // الكبيرة: في worker لوحدها عشان pdftotext/7z ما يمسكوش الـ thread الرئيسي
        // ويسيبوا البوت مش قادر يرد.
        tDown = Date.now();
        // الباسورد بيتلمّ من الكابشن واسم الملف الأول، وبعدين الشايعة، وبعدين القايمة
        const cands = guessPasswords({
          caption: job.tags || '',
          title: job.clean_title || job.title,
          extra: passwords,
        });
        const tryList = [];
        for (const c of cands) {
          for (const v of variants(c.value)) if (!tryList.includes(v)) tryList.push(v);
        }
        // مسار الملف: النص بيتكتب على الديسك مدخل مدخل، فمفيش سلسلة واحدة كبيرة
        // ومفيش سقف 500 مليون حرف. البافر الصغير بيفضل زي ما هو.
        const textPath = joinedPath && joinDir ? join(joinDir, 'text.txt') : null;
        // التغطية قبل العمق: الملف اللي ما اتقراش قبل كده بيتقرا منه أول شريحة
        // بس، فيبقى قابل للبحث في دقيقة بدل 15-20، ويرجع للطابور بعدين يكمّل.
        // أقل من 20000 حرف = ما اتقراش فعليًا (نص الرابط اللي في أرشيف مقصوص
        // كان 23 حرف، وكان بيخلّي الملف محسوب مقروء).
        const firstPass = Number(job.text_chars || 0) < 20000;
        // ⚠️ مؤشر الجزء للأرشيفات الضخمة: الأرشيف اللي أكبر من سقف المرور كان
        // بيتقرا منه أول جزء بس كل مرة (الاختيار بيبدأ من أول الأرشيف)، فالباقي
        // ما يتفهرسش أبدًا. المؤشر بيتحفظ لكل ملف، وكل مرور يكمّل من اللي قبله
        // لحد آخر مدخل — والأرشيف الأصلي ما بيتغيّرش، التقسيم على مستوى
        // المعالجة بس.
        const archPartKey = `arch_part_${job.uid}`;
        const archLike = isArchive(joinedExt || job.ext);
        let archFrom = 0;
        if (archLike) {
          try { archFrom = Math.max(0, Number(await store.getSetting(archPartKey)) || 0); } catch { archFrom = 0; }
        }
        const payload = joinedPath
          ? { path: joinedPath, ext: joinedExt || job.ext, mime: job.mime_type, passwords: tryList, selective: true, ...(firstPass ? { slice: true } : {}), ...(textPath ? { textPath } : {}), ...(archFrom ? { fromIndex: archFrom } : {}) }
          : { buffer, ext: joinedExt || job.ext, mime: job.mime_type, passwords: tryList, ...(firstPass ? { slice: true } : {}), ...(archFrom ? { fromIndex: archFrom } : {}) };
        // فكّ الملف الكبير بياخد دقايق من غير سطر: بنطبع حجم النص اللي
        // بيتكتب على الديسك لحد ما يخلص.
        const stopExtractWatch = textPath ? watchBytes(label, [() => sizeOfFile(textPath)], { verb: '📄', unit: 'ميجا نص' }) : () => {};
        let extracted;
        try {
          if (job.__list && isArchive(joinedExt || job.ext)) {
            // قايمة اللي جوّه بس: من غير فكّ ولا قراية أي مدخل. في الوركر
            // زي الفكّ العادي، عشان 7z على أرشيف جيجا ما يجمّدش الرد على
            // الرسايل.
            extracted = await extractInWorker({
              ...payload, slice: false, list: true,
              title: job.clean_title || job.title, size: Number(job.size || 0),
            });
          } else {
            extracted = joinedPath || buffer.length > WORKER_MIN_BYTES
              ? await extractInWorker(payload)
              : extractText(payload);
          }
        } finally { stopExtractWatch(); }
        const tExt = Date.now();
        const { text, method, files, passwordUsed, av } = extracted;
        // مداخل الفيديو/الصوت اللي اتحولت لنص: سطر واحد لكل أرشيف، أرقام بس.
        // من غير السطر ده مفيش طريقة نعرف بيها كام دقيقة صوت دخلت الفهرس.
        if (av) {
          avRunning.archives += 1;
          avRunning.members += Number(av.seen || 0);
          avRunning.bytes += Number(av.seenBytes || 0);
          avRunning.transcribed += Number(av.transcribed || 0);
          avRunning.minutes += Number(av.minutes || 0);
        }
        if (av && (av.seen || av.members || av.minutes)) {
          log(`  🎬 ${label} — صوت/فيديو في القايمة: ${av.seen || 0} مدخل · ${Math.round(Number(av.seenBytes || 0) / 1048576)} ميجا · اتحول ${av.transcribed || 0} · ${Number(av.minutes || 0).toFixed(1)} دقيقة`);
        }
        // الجزء اللي اتقرا في المرور ده: بنحفظ اللي بعده، ولو خلصنا بنمسح المؤشر
        // عشان الملف ما يفضلش يلف على أجزاء خلصت.
        const partNext = Number(extracted.nextIndex || 0);
        const partTotal = Number(extracted.entriesTotal || 0);
        const partMode = archLike && partTotal > 0 && partNext > archFrom;
        if (partMode) {
          try { await store.setSetting(archPartKey, partNext >= partTotal ? '0' : String(partNext)); } catch { /* مش قاتل */ }
          log(`  🧩 ${label} — جزء الأرشيف: من ${archFrom} لـ ${partNext} من ${partTotal} مدخل${partNext >= partTotal ? ' (آخر جزء)' : ''}`);
        }
        const fileChars = Number(extracted.chars || 0);
        const textOnDisk = extracted.textPath || null;
        if (textOnDisk) {
          let sz = -1;
          try { sz = statSync(textOnDisk).size; } catch { sz = -1; }
          const st = {};
          for (const f of (files || [])) st[f.status] = (st[f.status] || 0) + 1;
          log(`  📏 ${label} — ملف النص ${sz} بايت · الحروف المعدودة ${fileChars} · ${JSON.stringify(st)} · ${textOnDisk === textPath ? 'نفس المسار' : 'مسار مختلف'}`);
        }
        // الباسورد نفسه ما بيتكتبش في أي لوج ولا في الداتابيز — المصدر بس
        if (passwordUsed) {
          const src = sourceOf(passwordUsed, cands);
          const srcAr = { caption: 'الكابشن', filename: 'اسم الملف', default: 'قايمة الشايعة', list: 'قايمة الباسوردات' }[src] || 'مصدر مش معروف';
          log(`  🔑 ${label} — اتفتح بباسورد من ${srcAr} (${String(passwordUsed).length} حرف)`);
          if (files) files.unshift({ name: '🔑', status: 'password', source: src });
        }
        let applied;
        if (textOnDisk) {
          // العدد الحقيقي للحروف + عدد السطور من الملف نفسه، والمقتطف من أوله
          // أول جزء بس من الملف (مش الملف كله في الذاكرة)
          let head = '';
          try {
            const want = Math.min(statSync(textOnDisk).size, config.extractMaxChars + 4000);
            const buf = Buffer.alloc(want);
            const fd = openSync(textOnDisk, 'r');
            try { readSync(fd, buf, 0, want, 0); } finally { closeSync(fd); }
            head = buf.toString('utf8');
          } catch { head = ''; }
          applied = applyExtractedText(job, head, config.extractMaxChars);
          applied.status = 'done';
          applied.text_chars = fileChars;
          applied.lines = countFileLines(textOnDisk);
        } else {
          applied = applyExtractedText(job, text, config.extractMaxChars, { namesOnly: Boolean(job.__list) });
        }
        // مرحلة الأسماء: 'listed' مش 'done'. الملف اتسجل اسمه وقايمة اللي
        // جوّه، ومحتواه لسه ما اتقراش — وأي حاجة بتسأل "اتقرا؟" لازم تشوف
        // 'done' بس، عشان ما نبلّغش عن ملف مقروء نص قراية.
        if (job.__list) {
          applied.status = 'listed';
          // القايمة ما تبقاش نص ولا مقاطع (شوف applyExtractedText: namesOnly).
          applied.text_excerpt = '';
          applied.chunks = [];
          applied.entities = [];
          if (!Number(applied.text_chars || 0)) applied.text_chars = String(text || '').length;
          applied.lines = Number((files || []).find((f) => f.status === 'listed')?.count || applied.lines || 0);
        }
        // كل ملف جوه الأرشيف بيتسجل: نجح ولا فشل وليه (مفيش حاجة بتضيع في صمت)
        const detail = files ? { result: JSON.stringify(files).slice(0, 900) } : {};
        // فيه مداخل اتسابت (سقف الشريحة)؟ يعني ده نص جزئي: بيتفهرس دلوقتي
        // ويبقى قابل للبحث، ويرجع للطابور في مرور أعمق. مش "خلص".
        // جزئي = فيه مداخل اتسابت، في أي مرور مش في الأول بس. الملف ما
        // يستقرش على "جزئي": بيفضل في الطابور لحد ما كل مداخله تتقرا.
        // جزئي = فيه مداخل اتسابت، أو لسه فيه أجزاء من الأرشيف ما اتقريتش
        const partialRead = Boolean((files && files.some((f) => f.status === 'skipped' || f.status === 'capped'))
          || (partMode && partNext < partTotal));
        const ingest = { ...applied, ...detail, extracted_at: now() };
        if (partialRead && applied.status === 'done') ingest.status = 'coverage';
        await store.ingestText(job.uid, ingest);
        if (partialRead) {
          // ما نرجّعوش للطابور على طول: المرور الأعمق بعد ما التغطية تخلص
          const waitS = firstPass ? Number(process.env.COVERAGE_DEFER_SECONDS || 45 * 60) : Number(process.env.DEEP_DEFER_SECONDS || 12 * 60);
          try { await store.deferItem(job.uid, waitS); } catch { /* مش قاتل */ }
          log(`  ◐ ${label} — ${applied.text_chars} حرف اتفهرسوا، لسه فيه مداخل (${firstPass ? 'أول شريحة' : 'مرور أعمق'}) — راجع بعد ${Math.round(waitS / 60)} دقيقة`);
        }
        // النص الكامل بيتحفظ في الكوربس — مش المقتطف بس. لو ده فشل، الملف
        // بيتعلمش إنه محفوظ، فبيرجع للطابور ويتملى بعدين لوحده.
        const corp = corpusRef.value;
        // الكتاب اللي نصه في الفهرس أصلاً مش بنضيفه تاني: كل إعادة قراية كانت
        // بتعمل نسخة جديدة، والبحث كان بيرجّع نفس الكتاب مرتين.
        // محسوب مفهرس لو موجود وفي نفس الوقت نصه المفهرس قريب من اللي اتقرا
        const idxMap = corp && corp.uidChars ? await corp.uidChars() : null;
        const indexedChars = idxMap ? (idxMap.get(String(job.uid)) || 0) : 0;
        // ⚠️ في وضع الأجزاء كل مرور بيقرا مداخل مختلفة، فالمقارنة بعدد الحروف
        // المفهرسة كانت بتمنع إضافة الجزء الجديد (المفهرس أكبر من حروف الجزء).
        const alreadyIndexed = Boolean(!partMode && corp && corp.has && corp.has(job.uid)
          && indexedChars >= Number(applied.text_chars || 0) * 0.8);
        if (corp && (applied.status === 'done' || applied.status === 'listed') && (text || textOnDisk) && !alreadyIndexed) {
          try {
            const meta = { title: job.clean_title || job.title, ext: job.ext, lines: applied.lines };
            // نص كبير جاي في الرام: بنكتبه على الديسك ونقسّمه من هناك. تقسيم
            // سلسلة 250 مليون حرف في الرام كان بيعمل نسخ لكل عامل فهرسة
            // والخطوة كلها كانت تفشل على أكبر الكتب.
            let shardFile = textOnDisk;
            let tempText = null;
            if (!shardFile && text && text.length > 32 * 1024 * 1024) {
              tempText = join(tmpdir(), `reven-idx-${String(job.uid).replace(/[^\w-]/g, '_')}.txt`);
              writeFileSync(tempText, text);
              shardFile = tempText;
            }
            try {
              const saved = shardFile && corp.addShardedFromPath
                ? await corp.addShardedFromPath(job.uid, shardFile, meta)
                : await corp.addSharded(job.uid, text, meta);
              if (saved.added) {
                await store.markCorpus(job.uid);
                // الأرقام المحفوظة بتتحدّث بالملف اللي اتضاف بس، عشان التشغيل
                // الجاي ما يعدّش 175 مليون سطر من الأول.
                try {
                  const c = corp.counts ? corp.counts() : null;
                  if (c) await store.setSetting('corpus_counts', JSON.stringify(c));
                } catch { /* العدّ الكامل الجاي هيصحّحها */ }
              }
            } finally {
              if (tempText) { try { rmSync(tempText, { force: true }); } catch { /* مش مشكلة */ } }
            }
          } catch (err) {
            // السبب الحقيقي لازم يبان: اللوج هنا أيديهات ومسارات بس، مفيش أسماء
            const where = String(err?.stack || '').split('\n').slice(1, 3).join(' | ').replace(/\s+/g, ' ').slice(0, 160);
            log(`  ⚠️ الكوربس: ${errorTag(err)} — ${String(err?.message || err).slice(0, 160)} — ${where}`);
          }
        }
        if (applied.status === 'done' || applied.status === 'listed') {
          const tEnd = Date.now();
          const sec = (ms) => (ms / 1000).toFixed(0);
          const mark = applied.status === 'listed' ? '📇' : '✅';
          log(`  ${mark} ${label} — ${applied.text_chars} حرف (${method}) · تنزيل ${sec(tDown - tStart)} ث · قراءة ${sec(tExt - tDown)} ث · فهرسة ${sec(tEnd - tExt)} ث`);
          tickProgress();
          try {
            const pg = takeOcrPages();
            if (pg) log(`  🔎 OCR: ${pg} صفحة`);
          } catch { /* مش قاتل */ }
          // ⚠️ أرشيف بيرجع بحروف قليلة جدًا (زي 23 حرف من 2826 مدخل) سببه إن
          // المستخرج كان بيتخطى المداخل اللي امتدادها مش في القايمة البيضا، أو
          // بيوقف على سقف 200 مدخل — مش إن المحتوى صور ممسوحة. الاستنتاج ده
          // كان غلط واتصلح في 97f78be: كل مدخل بيتقري دلوقتي.
          // علامة الـ OCR متوقفة: الـ OCR مقفول بأمر صاحب البوت، والعلامة كمان
          // كانت بتخلي الشغلانة العادية تتخطى الأرشيفات المعلّمة.
          try {
            if (false && /^archive\(/.test(String(method || '')) && Number(applied.text_chars) < 2000) {
              if (await store.markOcr(job.uid)) log(`  🔎 ${label} — أرشيف من غير نص: اتعلّم للـ OCR`);
            }
          } catch { /* مش قاتل */ }
          done += 1;
          okDone = true;
          // مجموعة أجزاء: النص اتفتح من المجموعة كلها، فباقي الأجزاء ما تتنزّلش
          // وما تتحسبش تاني — كل قطعة كانت بتنزّل المجموعة كلها وتضاعف العدّاد.
          if (part) {
            const marked = await store.markPartsJoined(part.base, job.uid);
            if (marked) log(`  🧩 ${label} — ${marked} جزء تاني اتعلّم كمضموم (مش هيتنزّل تاني)`);
          }
        } else {
          log(`  ⚠️ ${label} — ${errorTag(applied.error)}`);
        }
      } catch (err) {
        const reason = String(err?.message || err).slice(0, 250);
        // السبب الحقيقي لازم يبان في اللوج: "سبب تاني — التفاصيل في الداتابيز"
        // خلاّنا مش عارفين ليه أرشيف 6 جيجا فشل بعد ما اتنزّل واتضم.
        log(`  ❌ ${label} — ${errorTag(reason)} · ${redactToken(String(reason)).slice(0, 200)}`);
        // تيليجرام قال الملف مش متاح دلوقتي: ده مؤقت غالبًا، مش عيب في الملف.
        // بعد 4 محاولات بنسجّله فشل بسبب واضح بدل ما يفضل يلف في الطابور.
        // أي عطل مؤقت (شبكة أو ملف مش متاح) بيرجع الطابور بتأجيل — ما ينفعش
        // يتحوّل لـ failed بسبب غلطة شبكة في الفحص السريع.
        // IDLE = التنزيل سكت لحد ما اتقطع: مؤقت زي أي عطل شبكة، بيتأجل
        // وبيترجع، وبعد 3 مرات بيتسجّل محتاج مراجعة بدل ما يعلّق الطابور.
        if (/wrong file_id|temporarily unavailable|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|UND_ERR|other side closed|aborted|ENOENT|مش متاح|IDLE/i.test(reason)) {
          // العدّاد محفوظ في الداتابيز (attempts) عشان يفضل بين التشغيلات: ملف
          // ميت ما ياخدش 20 دقيقة من كل ساعة على الفاضي. الاستنى بيكبر: 15، 30، 60، 120…
          const tries = Number(job.attempts || 0) + 1;
          triesByUid.set(job.uid, tries);
          // ملف بيفشل تلات مرات مش هينجح بالسادسة: بنسيبه محتاج مراجعة
          // وبنسيب الطابور يمشي، بدل ما نفس الملف يقف قدامه كل شوية.
          const keep = tries < 3;
          const waitMin = backoffMinutes(tries);
          if (keep) {
            await store.deferItem(job.uid, waitMin * 60);
            // المجموعة كلها تتأجل: كل جزء بيلف على نفس المجموعة، فلو سيبنا
            // الأجزاء التانية هتحاول هي كمان وتاخد اللفة كلها على الفاضي.
            if (partInfo && partInfo.base) {
              try {
                const sibs = await store.listPartSet(partInfo.base);
                const skip = new Set(sibs.map((x) => x.uid));
                // الطابور اللي في الإيد اتاخد قبل الفشل، فتأجيل الداتابيز لوحده
                // ما بيمنعش الأجزاء التانية إنها تحرق اللفة على نفس التنزيل الميت.
                for (let i = queue.length - 1; i >= 0; i -= 1) {
                  if (skip.has(queue[i].uid)) queue.splice(i, 1);
                }
                for (const sp of sibs) {
                  if (sp.uid !== job.uid) await store.deferItem(sp.uid, waitMin * 60);
                }
              } catch { /* التأجيل مش أساسي */ }
            }
          }
          log(`  ⏳ ${label} — تيليجرام: الملف مش متاح دلوقتي (محاولة ${tries}) — ${keep ? `هرجّعه الطابور بعد ${waitMin} دقيقة` : 'هسيبه محتاج مراجعة'}`);
          await store.ingestText(job.uid, { status: keep ? 'queued' : 'failed', error: reason, attempts: tries, extracted_at: now() });
          return;
        }
        // "file is too big" معناها إن السيرفر المحلي مش مستخدم، فده حد 20 ميجا بتاع الرسمي.
        // الملف مش عيب فيه: بيرجع الطابور، واللوج بيصرخ عشان السبب ما يعديش في صمت.
        if (/file is too big/i.test(reason)) {
          // السيرفر المحلي مش مستخدم أو الملف فوق السقف: الملف ما ينفعش
          // يتنزّل، فبنسجّله بالاسم بدل ما يفضل يلف في الطابور للأبد.
          const gb = (Number(job.size || 0) / 1e9).toFixed(1);
          const why = `أكبر من سقف تيليجرام (${gb} جيجا) — مفهرس بالاسم والكود`;
          log(`  📇 ${label} — تيليجرام رفض التحميل — ${why}`);
          await store.ingestText(job.uid, { status: 'skipped', error: why, text_chars: 0, lines: 0, extracted_at: now() });
          return;
        }
        const flood = /too many requests|retry after|\b429\b/i.test(reason);
        if (flood) {
          // مش غلط في الملف: تيليجرام طلب استنى. الملف بيرجع الطابور، ومفيش محاولة بتتحرق.
          const secs = Number((reason.match(/retry after (\d+)/i) || [])[1] || 60);
          const until = Math.floor(Date.now() / 1000) + Math.max(30, secs);
          await store.setSetting('flood_until', String(until));
          await store.deferItem(job.uid, Math.max(30, secs));
          await store.ingestText(job.uid, { status: 'queued', error: reason, extracted_at: now() });
          return;
        }
        if (job.__list) {
          // قايمة المداخل مش مقروءة (باسورد، ملف باظ، أداة ناقصة): الملف
          // بيتعلّم 'listed' بسببه — المرور الكامل بيرجع له ويحاول يقرا
          // محتواه. مفيش ملف بيتشال من الطابور بسبب مرحلة الأسماء.
          log(`  📇 ${label} — قايمة المداخل مش مقروءة (${errorTag(reason)}) — المرور الكامل هيحاول يقرا محتواه`);
          await store.ingestText(job.uid, { status: 'listed', error: reason, extracted_at: now() });
          return;
        }
        await store.ingestText(job.uid, { status: 'failed', error: reason, extracted_at: now() });
      } finally {
        // ملفات المجموعة على الديسك بتتشال مهما حصل
        if (joinDir) {
          try { rmSync(joinDir, { recursive: true, force: true }); } catch { /* مش مشكلة */ }
        }
        // نسخة السيرفر المحلي بتفضل على الديسك بعد ما الشغل يخلص، فالمساحة
        // بتقل مع كل ملف كبير. بنمسحها بس للملف اللي خلص خلاص (done) وبس لو
        // مفيش ملف تاني بيستخدم نفس الـ file_id — اللي لسه في الطابور أو فشل
        // بيسيب نسخته عشان المحاولة الجاية تلاقيها.
        if (okDone && cachePaths.length) {
          // الأرشيف ليه مرور تاني (تغطية كل المدخلات) بعد ما الطابور يفضى.
          // لو مسحنا نسخة السيرفر دلوقتي، المرور ده بينزّل نفس الملف كله من
          // تيليجرام تاني — نفس البايتات اللي كانت على الديسك. فبنسيبها،
          // وبنسقطها بس لو المساحة ضاقت.
          const isArch = /^(zip|rar|7z|tar|gz|tgz|bz2|xz|cbz|cbr)$/i.test(String(job.ext || ''));
          const freeB = freeDiskBytes('/tmp');
          // 60 جيجا مش 25: النسخ المحفوظة كانت بتنزّل الفاضي لحد 7 جيجا،
          // والملفات الكبيرة كانت بتترمي "مفيش مساحة" وهي قابلة للقراية.
          // مفيش نسخة سيرفر بتفضل بعد ما الملف يتفهرس: الملف الأصلي في تيليجرام،
          // ونسخة تانية على الديسك معناها مساحة أقل لملفات جديدة. المرور العميق
          // بينزّله تاني لو احتاجه (نص دقيقة) — أرخص من إن الديسك يقف.
          // ‏shouldKeepServerCopy بيرجّع "نسيبها" لما الفاضي >= الحد، فالحد
          // اللانهائي معناه: ما نسيبهاش أبدًا.
          const keepMin = Number(process.env.KEEP_CACHE_MIN_BYTES || Number.POSITIVE_INFINITY);
          const tight = !shouldKeepServerCopy({ isArchive: isArch, freeBytes: freeB, thresholdBytes: keepMin });
          for (const cp of cachePaths) {
            try {
              if (isArch && !tight) {
                retained.keep(cp, copyBytes(cp, job.size));
                log(`  ♻️ ${label} — نسخة السيرفر محفوظة لمرور التغطية (مفيش تنزيل تاني)`);
                continue;
              }
              if (Number(await store.countByFileId(job.file_id)) > 1) { retained.keep(cp, copyBytes(cp, job.size)); continue; }
              if (dropCachedCopy(cp)) {
                retained.forget(cp);
                log(`  🧹 ${label} — نسخة السيرفر اتشالت بعد ما الملف خلص`);
              }
            } catch { /* المسح مش مشكلة توقّف شغل */ }
          }
        } else if (cachePaths.length) {
          // ملف ما خلصش (فشل أو اتخطى): نسخته بتفضل للمحاولة الجاية، وبنسجلها
          // عشان تتشال لو المساحة ضاقت في تشغيل طويل بدل ما الملفات الكبيرة
          // تتخطى "مفيش مساحة" والنسخ القديمة قاعدة على الديسك.
          for (const cp of cachePaths) {
            try { retained.keep(cp, copyBytes(cp, job.size)); } catch { /* مش قاتل */ }
          }
        }
      }
    };
    const stopAt = Number(opts.deadline || 0) || 0;
    let memoryHoldLogged = false;
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const job = queue.shift();
          if (!job) return;
          // الوقت خلص: الملفات اللي في الإيد بتخلص، واللي لسه ما بدأش يفضل في
          // الطابور بحالته — مفيش ملف بيتعلم خلص وهو ما اتلمسش.
          if (stopAt && Date.now() > stopAt) {
            if (!skippedByDeadline) log(`  ⏸ الوقت خلص — ${queue.length + 1} ملف فضل للّفة الجاية`);
            skippedByDeadline = true;
            return;
          }
          // الرام ضيقة وفيه ملف شغال: منبدأش جديد، والملف يفضل في الطابور
          // بحالته. التشغيل بيكمّل اللي في إيده بدل ما يموت في نص ملف.
          const freeMb = Math.floor(freemem() / 1048576);
          if (activeExtractions > 0 && freeMb < MIN_FREE_MB) {
            if (!memoryHoldLogged) {
              memoryHoldLogged = true;
              log(`⏳ الرام ضيقة (${freeMb} ميجا فاضي) — بكمّل اللي في الإيد ومش ببدأ ملف جديد`);
            }
            queue.unshift(job);
            return;
          }
          activeExtractions += 1;
          try {
            if (Number(job.size || 0) > DISK_SINGLE_MIN) await withBigLock(() => work(job));
            else await work(job);
          } finally {
            activeExtractions -= 1;
          }
        }
      }),
    );
    return done;
  }

  // ── سحب الرسائل (long polling) ──
  //  الـ offset بيتحفظ في الداتابيز بعد كل دفعة، فلو العملية وقفت
  //  في أي لحظة، اللي بعدها بيكمّل من نفس المكان بالظبط: مفيش رسالة
  //  بتتعالج مرتين ومفيش رسالة بتضيع (تيليجرام بيحتفظ بيها 24 ساعة).
  const state = { stop: false };
  function requestStop() {
    state.stop = true;
  }

  // ── تأكيد التيليجرام: مفيش تأكيد غير بعد حفظ الحالة على الديسك ──
  // getUpdates(offset) معناها "امسح كل اللي قبله عند تيليجرام". لو مسحنا
  // ولسه ما حفظناش، الملف بيضيع. فبنفضل نسأل من آخر نقطة اتحفظت، وبنعمل
  // تحديثات التشغيل ده مرة واحدة بس (handled) عشان ما نكررش الردود.
  let durableOffset = null; // بيتظبط من بره بعد كل حفظ ناجح
  function setDurableOffset(n) {
    const v = Number(n) || 0;
    if (durableOffset === null || v > durableOffset) durableOffset = v;
  }

  async function pollLoop({ until = Infinity, onCycle, durable = false } = {}) {
    // سيرفر تيليجرام المحلي بيتبني من الأول كل تشغيل، وأرقام تحديثاته مش نفس
    // أرقام السحابة. لو بدأنا من offset محفوظ من تشغيل قديم، كل تحديث جديد
    // بيتحسب "قديم" ويتشال في صمت والبوت يفضل ساكت. فمحلياً بنبدأ من صفر.
    const localApi = /127\.0\.0\.1|localhost/i.test(String(env.TELEGRAM_API_BASE || ''));
    // على السيرفر المحلي التأكيد المؤجل مابيشتغلش: الـ offset مش بيتحفظ،
    // فبنفضل نسأل من نفس النقطة ونلف على نفس التحديث من غير توقف.
    const durableMode = durable && !localApi;
    let offset = localApi ? 0 : Number(await store.getSetting('tg_offset')) || 0;
    let confirm = durableMode ? offset : null; // null = التأكيد فوري (السلوك القديم)
    if (durableMode) {
      // الحفظ الأول: نقطة البداية بتاعة اللي اتأكد خلاص
      setDurableOffset(offset);
      confirm = offset;
    }
    const cleared = await messenger.deleteWebhook();
    if (cleared.ok) log('الويبهوك اتلغى، هسحب الرسائل بنفسي (long polling).');
    log(`السحب بدأ من update_id ${offset}`);

    // ── حارس السحب ──
    // البوت ساعات بيبقى "حي" (النبضة جديدة، الرد شغال) وبرضه مابيسحبش: سيرفر
    // تيليجرام المحلي بيتعلّق بعد شوية، getUpdates يفضل يرجّع فاضي، والتحديثات
    // تتكدس على تيليجرام. الحارس الخارجي بيشوف التكديس وبيقول "حي بس مش بيسحب"
    // وما بيعملش حاجة (عشان مايبقاش فيه ساحبان). فالحل جوه البوت نفسه:
    // لو مفيش تحديثات واصلة فترة وتيليجرام بيقول فيه مستني → نعيد تشغيل
    // السيرفر المحلي، والسحب يكمل من نفس الـ offset.
    let lastBatchAt = Date.now();
    let lastRestartAt = 0;
    const STALL_MS = Number(process.env.POLL_STALL_MS || 3 * 60 * 1000);
    const RESTART_GAP_MS = Number(process.env.POLL_RESTART_GAP_MS || 10 * 60 * 1000);
    async function nudgeLocalApi() {
      lastRestartAt = Date.now();
      let pending = null;
      try {
        const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getWebhookInfo`, {
          method: 'POST', signal: AbortSignal.timeout(15000),
        });
        const j = await res.json();
        if (j.ok) pending = Number(j.result?.pending_update_count || 0);
      } catch { /* مش قاتل */ }
      // مفيش حاجة مستنية على تيليجرام: يبقى السكوت طبيعي، مش تعليق.
      if (!pending) return;
      log(`⚠️ مفيش تحديثات واصلة من ${Math.round((Date.now() - lastBatchAt) / 1000)} ثانية وتيليجرام بيقول فيه ${pending} مستني — بعيد تشغيل السيرفر المحلي`);
      try {
        execFileSync('docker', ['restart', String(process.env.TBA_CONTAINER || 'tba')], { timeout: 90000, stdio: 'ignore' });
        log('🔁 السيرفر المحلي اتعاد تشغيله — بستنى 15 ثانية وأكمل السحب');
        await new Promise((res) => setTimeout(res, 15000));
        lastBatchAt = Date.now();
      } catch (err) {
        log(`مش قادر أعيد تشغيل السيرفر المحلي: ${String(err?.message || err).slice(0, 120)}`);
      }
    }

    while (!state.stop && Date.now() < until) {
      let progressed = 0;
      try {
        const ask = confirm === null ? offset : confirm;
        const r = await messenger.getUpdates(ask, 25);
        if (r.ok && Array.isArray(r.result) && r.result.length) {
          for (const update of r.result) {
            // اتشغّل خلاص في نفس التشغيل؟ ما نكررهوش
            if (confirm !== null && update.update_id < offset) {
              log(`⏭️ تحديث ${update.update_id} أقدم من ${offset} — اتخطى`);
              continue;
            }
            offset = update.update_id + 1;
            try {
              const kind = update.channel_post ? 'channel_post' : update.message ? 'message' : Object.keys(update).filter((k) => k !== 'update_id')[0] || 'other';
              const who = update.message?.from?.id ?? update.channel_post?.chat?.id ?? '?';
              const body = update.message?.text ?? (update.channel_post?.caption || update.channel_post?.document?.file_name || '');
              log(`تحديث ${update.update_id} · ${kind} · من ${shortChat(who)} (${String(body || '').length} حرف)`);
              // مرسل مش على قايمة المالكين: بنسجّل الآيدي الكامل والاسم، عشان
              // إضافة حد تبقى بالرقم بالظبط. اللوج ده مشفّر على فرع state
              // (الريبو عام، فمافيش نص صريح)، ومحدش بيشوفه غير التشغيل.
              try {
                const from = update.message?.from;
                if (from && from.id) {
                  const owners = (await store.getOwners()).map(String);
                  if (!owners.includes(String(from.id))) {
                    const uname = from.username ? `@${from.username}` : 'من غير يوزرنيم';
                    const name = [from.first_name, from.last_name].filter(Boolean).join(' ');
                    const when = from.id && update.message?.date ? new Date(Number(update.message.date) * 1000).toISOString() : '';
                    log(`👤 مرسل مش في القايمة: ${from.id} · ${uname} · ${name || 'من غير اسم'} · ${when}`);
                  }
                }
              } catch { /* السطر ده مش قاتل */ }
              // قياس زمن الرد: عمر الرسالة (من وقت ما اتبعتت) + وقت المعالجة.
              // من غير الرقم ده أي كلام عن "بطيء" يبقى تخمين.
              const sentAt = Number(update.message?.date || update.channel_post?.date || 0);
              const t0 = Date.now();
              await app.handleUpdate(update);
              const took = ((Date.now() - t0) / 1000).toFixed(1);
              const age = sentAt ? Math.max(0, Math.floor(Date.now() / 1000) - sentAt) : null;
              log(`⏱ تحديث ${update.update_id}: معالجة ${took} ث${age === null ? '' : ` · عمر الرسالة ${age} ث`}`);
            } catch (err) {
              log(`خطأ في تحديث ${update.update_id}: ${err.message}`);
            }
            // بعد كل تحديث: لو العملية هتتقفل، ما نضيّعش اللي بعده
            if (!localApi) await store.setSetting('tg_offset', offset);
            progressed += 1;
          }
        } else if (!r.ok) {
          const desc = String(r.description || 'فشل');
          log(`getUpdates: ${desc}`);
          // 429 من تيليجرام: بنستنى المدة اللي طلبها بالظبط بدل ما نلف كل 5 ثواني
          const m = desc.match(/retry after (\d+)/i);
          const wait = m ? Math.min(300, Math.max(5, Number(m[1]))) : 5;
          if (m) log(`السحب واقف ${wait} ثانية (تيليجرام طلب كده)`);
          await new Promise((res) => setTimeout(res, wait * 1000));
        }
        // دفعة كلها مكررة (مفيش جديد): نهدي شوية بدل ما نلف بسرعة على نفس الحاجة
        if (r.ok && progressed === 0) await new Promise((res) => setTimeout(res, 500));
        if (r.ok && progressed > 0) lastBatchAt = Date.now();
        // مفيش جديد فترة طويلة + سيرفر محلي: نتأكد من بره ونعيد تشغيله لو لازم
        if (r.ok && progressed === 0 && localApi
            && Date.now() - lastBatchAt > STALL_MS
            && Date.now() - lastRestartAt > RESTART_GAP_MS) {
          await nudgeLocalApi();
        }
      } catch (err) {
        log(`خطأ في السحب: ${err.message}`);
        await new Promise((res) => setTimeout(res, 5000));
      }
      if (onCycle) await onCycle({ progressed, offset });
      // بعد الحفظ: نسمح لتيليجرام يمسح اللي اتأكد
      if (confirm !== null && durableOffset !== null && durableOffset > confirm) {
        confirm = durableOffset;
        log(`اتأكد لتيليجرام لحد update_id ${confirm} (اتحفظ).`);
      }
    }
    log(`السحب وقف عند update_id ${offset}`);
    return offset;
  }

  return {
    env, DB_PATH, store, config, messenger, app, passwords, corpusRef,
    log, now, downloadFile, extractionPass, pollLoop, requestStop, installCommands, setDurableOffset,
    extractionActive: () => activeExtractions,
  };
}
