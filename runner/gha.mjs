#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════
//  runner بتاع GitHub Actions — نفس الكود، شغّال جوه الـ job.
//
//  ليه محتاج حاجة زيادة عن المحلي؟ عشان الـ job بيتبني من الأول كل مرة
//  وما بيحتفظش بأي حاجة. فبنعمل حاجتين بس:
//    1) قبل ما نبدأ: بنجيب ملف الداتابيز من فرع اسمه `state`.
//    2) بعد ما نخلص: بنحفظه تاني على نفس الفرع (commit واحد بس،
//       عشان الريبو ما يتضخّمش مع كل تشغيل).
//
//  الرسائل نفسها مش بتضيع في الفترة بين تشغيلين: تيليجرام بيحتفظ
//  بالتحديثات 24 ساعة، والـ offset محفوظ جوه الداتابيز نفسها.
// ═══════════════════════════════════════════════════════════════════════

import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recoverChannelFiles } from './recover.mjs';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRuntime, setProgressTick, ROOT, errorTag, avTotals } from './runtime.mjs';
import { replanUnsupported } from '../src/core/replan.js';
import { ARCHIVE_EXT } from '../extractor/archive.mjs';
import { smartSearch } from '../src/core/search.js';
import { normalizeForSearch } from '../src/core/normalize.js';
import { recoveryMinutes, shouldAnnounceRecovery, recoveryMessage } from '../src/core/recovery.js';
import { probeSearch, awaitIndexes } from './search-probe.mjs';
import { measureChatLatency } from './latency-probe.mjs';
import { searchAndReply, orderResults } from '../src/core/commands.js';
import { pushErrorText, makePushQueue } from './push.mjs';
import { fullTextLine, queueStatesLine, crossTabLine, failuresLine, failureSamples } from './progress.mjs';
import { dispatchAndVerify, waitingRun } from '../src/core/chain.js';
import { freeDiskBytes, redactToken } from '../src/adapters/tg-download.mjs';
import { memLine } from './mem-line.mjs';
import { freemem, totalmem, tmpdir } from 'node:os';
import { keyFromEnv, encryptBuffer, decryptBuffer } from './state-crypto.mjs';
import { createHash } from 'node:crypto';
import { createCorpus } from './corpus.mjs';
import { createFingerprintStore } from './fingerprints.mjs';
import { createWordIndexStore } from './wordindex.mjs';
import { githubReleaseStore } from './gha-corpus.mjs';
import { lockDecision } from './run-lock.mjs';
import { gitCall } from './git-call.mjs';
import { NO_PROGRESS, progressKey, lastProgressLineOf } from './stall-guard.mjs';
import { pollVerdict } from './poll-watch.mjs';

const STATE_DIR = process.env.STATE_DIR || '/tmp/reven-state';
// سقف تحويل الصوت بيتحفظ على فرع الحالة: الفولدر ده بيتعمل من جديد كل تشغيل،
// فسقف في /tmp كان بيرجع لصفر مع كل تشغيل — يعني «٣٠ دقيقة في اليوم» تبقى
// ٣٠ دقيقة في كل تشغيل. (التحويل نفسه مقفول لحد TRANSCRIBE=1.)
if (!process.env.TRANSCRIBE_BUDGET) process.env.TRANSCRIBE_BUDGET = `${STATE_DIR}/transcribe-budget.json`;
// عيّنة الجودة: النص بيتكتب في /tmp، والرانر بيشفّره بمفتاح الحالة ويرفعه
// transcript-sample.enc على فرع الحالة. ⚠️ مش نص صريح: الريبو عام، وأي نص
// صريح على الفرع معناه إن محتوى محاضراته بقى مقروء لأي حد.
if (String(process.env.TRANSCRIBE_SAMPLE || '') === '1' && !process.env.TRANSCRIBE_SAMPLE_FILE) {
  process.env.TRANSCRIBE_SAMPLE_FILE = join(tmpdir(), 'reven-transcript-sample.txt');
}
const STATE_FILE = 'reven.db';
const LOG_PATH = '/tmp/reven-run.log';
// كل قد إيه بنحفظ الداتابيز على فرع الحالة أثناء التشغيل.
// 15 دقيقة = أسوأ حالة بنخسرها لو الـ job اتقتل.
// كل دقيقة: أسوأ حاجة نخسرها عند إعادة التشغيل هي دقيقة (وتيليجرام بيعيدها أصلاً)
const SAVE_EVERY_SECONDS = Number(process.env.SAVE_EVERY_SECONDS || 60);
let searchSelfTested = false; // اختبار بحث حقيقي مرة واحدة بعد تحميل الكوربس
let latencyTested = false; // قياس زمن الرد مرة واحدة في التشغيل
let statesDetailed = false; // تفصيل الحالات وأسباب الفشل مرة واحدة في التشغيل
let revivedTicks = false; // ترجيع الملفات اللي وقعت بعدّاد اللفات — مرة واحدة في التشغيل
// سقف الـ job 6 ساعات. بنسيب ربع ساعة عشان الحفظ والتنظيف.
const LOOP_SECONDS = Number(process.env.LOOP_SECONDS || 20_700); // 5س 45د
const HARD_CAP_SECONDS = 20_400; // 5س 40د — ما نتعداش الـ 6 ساعات أبداً

// ── حارس جوه البوت نفسه: بيموت لوحده لو مفيش تقدّم ──
// النبضة بتتطبع من مؤقت مستقل جوه نفس العملية، فالبوت المعلّق بيفضل يطبع
// "نبضة" كل دقيقتين وشكله حي وهو مش بيعمل حاجة. الحارس ده بيبص على آخر سطر
// تقدّم حقيقي (أي سطر مش نبضة) في ملف اللوج، ولو عدّى STALL_MINUTES من غير
// تقدّم بيخرج بكود فشل — والتشغيل اللي بعده بيبدأ من آخر حفظ، من غير ما حد
// يتدخل ومن غير أي مؤقت برّه GitHub.
// الواقف بيتقتل ويرجع لوحده، بس السقف بقى 20 دقيقة مش 6: ملف 4 جيجا
// بينزل ويتفك في أكتر من 6 دقايق من غير سطر، والحارس كان بيقتل تشغيل سليم
// ويعيد من الأول (اتقفل مرتين كده). التنزيل والفك بقوا بيطبعوا البايتات
// اللي بتتحرك فعلًا، فالصمت الحقيقي بقى معناه تعليق بجد.
const STALL_MINUTES = Number(process.env.STALL_MINUTES || 20);
const STALL_CHECK_SECONDS = Number(process.env.STALL_CHECK_SECONDS || 60);
// ردود الرسائل مش تقدّم في القراية: البوت بيرد على تيليجرام وهو واقف عن
// الفهرسة، فلازم الردود ما تجدّدش المؤقت وإلا الحارس ما بيشتغلش أبداً.
// (قايمة الأسطر اللي مش تقدّم في runner/stall-guard.mjs)
let lastProgressLine = '';
let lastProgressAt = Date.now();

function tailLines(path, maxBytes = 8192) {
  try {
    const buf = readFileSync(path);
    const from = Math.max(0, buf.length - maxBytes);
    return buf.slice(from).toString('utf8').split('\n').filter(Boolean);
  } catch { return []; }
}

function startStallGuard(onStall) {
  const timer = setInterval(() => {
    const lines = tailLines(LOG_PATH, 64 * 1024);
    const key = lastProgressLineOf(lines);
    if (key !== null && key !== lastProgressLine) {
      lastProgressLine = key;
      lastProgressAt = Date.now();
    }
    const idleMin = (Date.now() - lastProgressAt) / 60000;
    if (idleMin >= STALL_MINUTES) {
      clearInterval(timer);
      onStall(idleMin);
    }
  }, STALL_CHECK_SECONDS * 1000);
  if (timer.unref) timer.unref();
  return timer;
}

const repo = process.env.GITHUB_REPOSITORY || '';
const token = process.env.GITHUB_TOKEN || '';
// ── شريحة الشغل: k/N. كل شريحة بتاخد ملفات مختلفة، وبتكتب على فرعها لوحدها
// عشان ما يحصلش تعارض في الحالة بين الشغلانات المتوازية.
const WORK_KIND = String(process.env.WORK_KIND || '').trim(); // '' | normal | ocr

// ── توكن تاني (اختياري) ──
// كل بوت عنده ميزانية تيليجرام لوحده، فتوكنين = ضعف سقف التنزيل. الشغل
// بيتقسم بالـ uid بنفس تقسيم الشرائح، وكل تشغيل بياخد توكنه من TOKEN_INDEX.
// لو التوكن التاني مش موجود، كل حاجة بتفضل على الأول — مفيش كسر.
{
  const idx = Number(process.env.TOKEN_INDEX || 0);
  const extra = String(process.env.TELEGRAM_BOT_TOKEN_2 || '').trim();
  if (idx > 0 && extra) {
    process.env.TELEGRAM_BOT_TOKEN = extra;
    // eslint-disable-next-line no-console
    console.log(new Date().toISOString(), `توكن رقم ${idx} مستخدم للتنزيل`);
  }
}
const POLL = String(process.env.POLL || '') === '1'; // شريحة مسموح لها تسحب كمان
const SLICE = (() => {
  const m = String(process.env.SLICE || '').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) return null;
  const k = Number(m[1]);
  const n = Number(m[2]);
  if (!(n > 1) || !(k >= 1) || k > n) return null;
  return { k, n };
})();
function sliceOf(uid, n) {
  let h = 0;
  const str = String(uid || '');
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return (h % n) + 1;
}
const SEED_BRANCH = process.env.STATE_SEED_BRANCH || 'state';
const branch = process.env.STATE_BRANCH || (SLICE ? `state-slice-${WORK_KIND || 'w'}-${SLICE.k}` : 'state');
const STATE_ENC = 'reven.db.enc';
const LOG_ENC = 'log.txt.enc';

// كل اللي بيتطبع بيتكتب كمان في ملف، عشان آخر سطوره تتحفظ مع الحالة
// وأقدر أشوف من بره البوت رد على مين وإمتى.
for (const level of ['log', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...parts) => {
    const line = parts.map((x) => (typeof x === 'string' ? x : String(x))).join(' ');
    orig(line);
    try { appendFileSync(LOG_PATH, `${new Date().toISOString()} ${line}\n`); } catch { /* مش مهم */ }
  };
}

const git = (args, cwd) => gitCall(args, cwd);

function remoteUrl() {
  // في الاختبار المحلي بنوجّه الـ push لمستودع محلي بدل GitHub
  if (process.env.STATE_REMOTE) return process.env.STATE_REMOTE;
  if (!repo || !token) return null;
  return `https://x-access-token:${token}@github.com/${repo}.git`;
}

// ── دمج شرائح الشغل: كل شريحة كتبت اللي خلصه في ملف JSONL على فرعها ──
async function mergeSliceBranches() {
  if (!token || !repo) return 0;
  const dir = '/tmp/reven-merge';
  let merged = 0;
  let names = [];
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/branches?per_page=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    });
    const list = await res.json();
    names = (Array.isArray(list) ? list : []).map((b) => b.name).filter((n) => /^state-slice-/.test(n));
  } catch { return 0; }
  for (const name of names) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    let rows = [];
    let readOk = false;
    try {
      git(['init', '-q'], dir);
      git(['remote', 'add', 'origin', remoteUrl()], dir);
      git(['fetch', '-q', '--depth=1', 'origin', name], dir);
      git(['checkout', '-q', '-B', name, 'FETCH_HEAD'], dir);
      const f = join(dir, `done-${name}.jsonl`);
      readOk = true;
      if (existsSync(f)) {
        rows = readFileSync(f, 'utf8').split('\n').filter(Boolean)
          .map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .filter(Boolean);
      }
    } catch { continue; }
    for (const r of rows) {
      try { if (await store.applySliceDone(r)) merged += 1; } catch { /* سطر وحش ما يوقفش الدمج */ }
    }
    // ⚠️ بنمسح فرع الشريحة بس لما نكون قارين الملف فعلاً. قبل كده كنا بندمسه
    // حتى لو الشريحة لسه ما كتبتش نتيجتها، فالملفات اللي خلصتها كانت بتضيع.
    if (!readOk) continue;
    try {
      await fetch(`https://api.github.com/repos/${repo}/git/refs/heads/${name}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
    } catch { /* هيتكرر الدمج تاني، وهو آمن */ }
  }
  if (merged) console.log(`🔗 دمج الشرائح: ${merged} ملف`);
  return merged;
}

// ── 1) رجّع الداتابيز من فرع الحالة ──
function restoreState(dbPath) {
  const url = remoteUrl();
  if (!url) {
    console.log('مفيش GITHUB_TOKEN/REPOSITORY — هبدأ بداتابيز فاضية.');
    return false;
  }
  rmSync(STATE_DIR, { recursive: true, force: true });
  mkdirSync(STATE_DIR, { recursive: true });
  try {
    git(['init', '-q'], STATE_DIR);
    git(['remote', 'add', 'origin', url], STATE_DIR);
    git(['fetch', '-q', '--depth=1', 'origin', branch], STATE_DIR);
    git(['checkout', '-q', '-B', branch, 'FETCH_HEAD'], STATE_DIR);
    const enc = join(STATE_DIR, STATE_ENC);
    const src = join(STATE_DIR, STATE_FILE);
    const key = keyFromEnv(process.env);
    mkdirSync(dirname(dbPath), { recursive: true });
    if (existsSync(enc)) {
      // فشل الفك هنا قاتل: فهرس فاضي ما ينفعش يبان كأنه بداية عادية
      if (!key) {
        const e = new Error('الحالة مشفّرة ومفيش STATE_KEY — مش هقدر أفتحها');
        e.fatal = true;
        throw e;
      }
      let plain;
      try {
        plain = decryptBuffer(readFileSync(enc), key);
      } catch (err) {
        const e = new Error(`فك تشفير الحالة فشل: ${String(err.message).split('\n')[0]}`);
        e.fatal = true;
        throw e;
      }
      writeFileSync(dbPath, plain);
      console.log(`الداتابيز المشفّرة رجعت من فرع ${branch} (${(plain.length / 1048576).toFixed(1)} ميجا).`);
      return true;
    }
    if (!existsSync(src)) {
      console.log('فرع الحالة موجود بس مفيهوش داتابيز — بداية جديدة.');
      return false;
    }
    copyFileSync(src, dbPath);
    console.log('⚠️ الحالة القديمة كانت من غير تشفير — هتتشفر مع أول حفظ.');
    return true;
  } catch (err) {
    // فشل الفك أو مفتاح ناقص: بنوقف التشغيل بدل ما نشغّل فهرس فاضي
    if (err && err.fatal) {
      console.error(`⛔ ${err.message}`);
      console.error('⛔ التشغيل بيتوقف: فهرس فاضي أسوأ من مفيش تشغيل.');
      process.exit(3);
    }
    // شريحة جديدة: فرعها لسه مش موجود، فبتتزرع من فرع الحالة الأساسي
    if (SLICE) {
      try {
        git(['fetch', '-q', '--depth=1', 'origin', SEED_BRANCH], STATE_DIR);
        git(['checkout', '-q', '-B', branch, 'FETCH_HEAD'], STATE_DIR);
        const enc = join(STATE_DIR, STATE_ENC);
        const key = keyFromEnv(process.env);
        if (existsSync(enc) && key) {
          const plain = decryptBuffer(readFileSync(enc), key);
          mkdirSync(dirname(dbPath), { recursive: true });
          writeFileSync(dbPath, plain);
          console.log(`الشريحة ${SLICE.k}/${SLICE.n}: اتزرعت من فرع ${SEED_BRANCH} (${(plain.length / 1048576).toFixed(1)} ميجا).`);
          return true;
        }
      } catch (seedErr) {
        console.log(`الشريحة: الزرع من ${SEED_BRANCH} فشل (${String(seedErr.message).split('\n')[0]})`);
      }
    }
    console.log(`مش قادر أجيب فرع الحالة (${String(err.message).split('\n')[0]}) — بداية جديدة.`);
    return false;
  }
}

// ── 2) احفظ الداتابيز على فرع الحالة (commit واحد، force push) ──
// نسخة متسقة من الداتابيز وهي شغالة (VACUUM INTO مش بيسيب WAL وراه)
export function snapshotDb(store, dbPath) {
  const snap = '/tmp/reven-snapshot.db';
  try {
    rmSync(snap, { force: true });
    store._db.raw.exec(`VACUUM INTO '${snap}'`);
    return snap;
  } catch {
    return dbPath;
  }
}

// آخر أسطر اللوج بتتحفظ مع الحالة، عشان أقدر أتابع من غير ما أستنى نهاية الـ job
// السطور المتكررة بتتلخّص في سطر واحد: لفة بحث فاضية كانت بتمسح التاريخ كله.
export function saveLogTail() {
  try {
    const lines = readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean);
    const bodyOf = (l) => l.replace(/^(\d{4}-\d{2}-\d{2}T\S+\s+)+/, '');
    const out = [];
    let prev = null;
    let run = 0;
    for (const line of lines) {
      const body = bodyOf(line);
      if (prev === body) { run += 1; continue; }
      if (run > 1) out.push(`… ${run - 1} سطر متكرر زي اللي فوق`);
      out.push(line);
      prev = body;
      run = 1;
    }
    if (run > 1) out.push(`… ${run - 1} سطر متكرر زي اللي فوق`);
    // حزام أمان أخير: أي توكن وصل لحد هنا بيتشال قبل ما يتخزن
    writeFileSync(join(STATE_DIR, 'log.txt'), redactToken(out.slice(-500).join('\n')));
  } catch { /* أول تشغيل: مفيش لوج لسه */ }
}

// ⚠️ النبضة كانت بتتكتب بس لما البوت يحفظ الحالة، والحفظ بيحصل بين الملفات.
// ملف واحد كبير (بناء طويل أو تنزيل واقف دقايق) بيخلّي النبضة تعدّي 4 دقايق،
// والحارس المستقل بيفتكره ميّت ويقفل التشغيل وهو شغال. ده اللي قتل تشغيل
// سليم بعد 56 دقيقة (14:34) وتشغيلات تانية قبله.
// الحل: نبضة مستقلة بمؤقت، بتتكتب لوحدها لو الحفظ اتأخر — مش محتاجة تلمس
// الداتابيز (الملف الصغير بس)، ومش بتتصادم مع الحفظ لأن الاتنين متزامنين
// على نفس الحلقة.
export const HEARTBEAT_STALE_MS = Number(process.env.HEARTBEAT_STALE_MS || 90000);
export const HEARTBEAT_EVERY_SEC = Number(process.env.HEARTBEAT_EVERY_SEC || 30);

/** هل الوقت جه نكتب نبضة لوحدنا؟ (الحفظ اللي لسه حصل كفاية) */
export function heartbeatDue(nowMs, lastStateAtMs, staleMs = HEARTBEAT_STALE_MS) {
  return nowMs - Number(lastStateAtMs || 0) >= staleMs;
}

let lastStateAt = 0;
let heartbeatTimer = null;
// ⚠️ طابور دفع واحد: النبضة والحفظ كانوا بيدفعوا في نفس الوقت على نفس
// المستودع، والدفع التاني كان بيكسر القفل ويفشل. النبضة بتتخطى لو فيه
// دفع شغال — النبضة مش مستعجلة، الحفظ هو اللي مهم.
const statePush = makePushQueue((branchName) => new Promise((resolve) => {
  const child = spawn('git', ['push', '-q', '--force', 'origin', `HEAD:${branchName}`], {
    cwd: STATE_DIR, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errBuf = '';
  child.stderr.on('data', (d) => { errBuf += String(d); if (errBuf.length > 8000) errBuf = errBuf.slice(-4000); });
  child.on('exit', (code) => {
    if (code !== 0) console.log(`⚠️ دفع الحالة فشل (${code}): ${pushErrorText(errBuf)}`);
    resolve(code === 0);
  });
  child.on('error', (e) => { console.log(`⚠️ دفع الحالة فشل: ${String(e?.message || e).slice(0, 200)}`); resolve(false); });
  if (child.unref) child.unref();
}));

// آخر سطر إحصاءات (حالات + كوربس) مكتوب ملف نصي على فرع الحالة.
// ⚠️ لوج Actions مش بيتقرا غير بعد ما الشغلانة تخلص، والشغلانة بتقعد ٦ ساعات
// وبتموت بإشارة إيقاف فيبقى اللوج فاضي — يعني أي رقم محتاجينه في نص التشغيل
// بيضيع. الملف ده بيتدفع مع النبضة كل دقيقتين، فبيبقى مقروء في أي لحظة.
let latestStats = '';
// جدول الامتدادات: عدّد + ميجا لكل نوع على فرع الحالة (state/ext.txt). مش
// بيتقرا من اللوج (اللوج محتاج صلاحية، وبيتقرا بعد ما التشغيل يموت)، ومش من
// الداتابيز (مشفّرة على فرع الحالة). أرقام بس: مفيش أسماء ولا عناوين.
let latestExt = '';
// عدّاد الصوت/الفيديو كمان على فرع الحالة: الرقم اللي بيحدد سقف التحويل لازم
// يبقى مقروء من برّه، واللوج مقفول.
let latestAv = '';

export function setAvLine(line) {
  const t = String(line || '').trim();
  if (t) latestAv = `${new Date().toISOString()} ${t}`;
}

export function setExtLine(line) {
  const t = String(line || '').trim();
  if (t) latestExt = `${new Date().toISOString()} ${t}`;
}

// فهرس روابط الريلز (اسم ← رابط مباشر) بيتكتب في فرع الحالة عشان التشغيل
// اللي بعده يقراه من غير ما يسأل الـ API — وده اللي بيمنع 403 لما حدّ
// التوكن يخلص في نص تحميل الفهرس.
let releaseUrlProvider = null;
export function setReleaseUrlProvider(fn) {
  releaseUrlProvider = fn;
}
let lastUrlCount = -1;

export function setStatsLine(line) {
  const t = String(line || '').trim();
  if (t) latestStats = `${new Date().toISOString()} ${t}`;
}

export function startHeartbeat() {
  if (heartbeatTimer) return heartbeatTimer;
  heartbeatTimer = setInterval(() => {
    if (!heartbeatDue(Date.now(), lastStateAt)) return;
    if (!existsSync(join(STATE_DIR, '.git'))) return;
    try {
      writeFileSync(join(STATE_DIR, 'heartbeat.txt'), String(Math.floor(Date.now() / 1000)));
      git(['add', '-f', 'heartbeat.txt'], STATE_DIR);
      try { git(['add', '-f', 'poll.json'], STATE_DIR); } catch { /* مش موجود بعد */ }
      if (latestStats) {
        try {
          writeFileSync(join(STATE_DIR, 'stats.txt'), `${latestStats}\n`);
          git(['add', '-f', 'stats.txt'], STATE_DIR);
        } catch { /* المرة الجاية */ }
      }
      try {
        const snap = releaseUrlProvider ? releaseUrlProvider() : null;
        const count = snap && snap.names ? Object.keys(snap.names).length : 0;
        if (count && count !== lastUrlCount) {
          writeFileSync(join(STATE_DIR, 'relurls.json'), JSON.stringify(snap));
          git(['add', '-f', 'relurls.json'], STATE_DIR);
          lastUrlCount = count;
        }
      } catch { /* المرة الجاية */ }
      if (latestExt) {
        try {
          writeFileSync(join(STATE_DIR, 'ext.txt'), `${latestExt}\n`);
          git(['add', '-f', 'ext.txt'], STATE_DIR);
        } catch { /* المرة الجاية */ }
      }
      if (latestAv) {
        try {
          writeFileSync(join(STATE_DIR, 'av.txt'), `${latestAv}\n`);
          git(['add', '-f', 'av.txt'], STATE_DIR);
        } catch { /* المرة الجاية */ }
      }
      // عيّنة النص: مشفّرة بنفس مفتاح الحالة. من غير المفتاح مفيش رفع.
      const samplePath = String(process.env.TRANSCRIBE_SAMPLE_FILE || '');
      if (samplePath && existsSync(samplePath)) {
        try {
          const key = keyFromEnv(process.env);
          if (key) {
            const buf = readFileSync(samplePath);
            if (buf.length) {
              writeFileSync(join(STATE_DIR, 'transcript-sample.enc'), encryptBuffer(buf, key));
              git(['add', '-f', 'transcript-sample.enc'], STATE_DIR);
            }
          }
        } catch { /* المرة الجاية */ }
      }
      // عدّاد دقايق تحويل الصوت: لازم يتدفع، وإلا السقف اليومي بيرجع لصفر
      // مع كل تشغيل.
      if (existsSync(join(STATE_DIR, 'transcribe-budget.json'))) {
        try { git(['add', '-f', 'transcribe-budget.json'], STATE_DIR); } catch { /* المرة الجاية */ }
      }
      try { git(['commit', '-q', '--amend', '--no-edit'], STATE_DIR); }
      catch { git(['commit', '-q', '-m', `heartbeat ${new Date().toISOString()}`], STATE_DIR); }
      if (!statePush.busy()) { void statePush.run(branch); lastStateAt = Date.now(); }
    } catch { /* المرة الجاية */ }
  }, HEARTBEAT_EVERY_SEC * 1000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
  return heartbeatTimer;
}

export function saveState(dbPath) {
  const url = remoteUrl();
  if (!url) {
    console.log('مفيش توكن — الداتابيز هتضيع مع نهاية الـ job.');
    return false;
  }
  try {
    if (!existsSync(join(STATE_DIR, '.git'))) {
      rmSync(STATE_DIR, { recursive: true, force: true });
      mkdirSync(STATE_DIR, { recursive: true });
      git(['init', '-q'], STATE_DIR);
      git(['remote', 'add', 'origin', url], STATE_DIR);
    }
    const mb = statSync(dbPath).size / 1048576;
    if (mb > 95) {
      console.log(`⚠️ الداتابيز ${mb.toFixed(1)} ميجا — GitHub بيرفض أي ملف فوق 100 ميجا.`);
    }
    saveLogTail();
    // نبضة صريحة على الفرع: ملف فيه رقم واحد (وقت آخر نبضة) عشان الحارس
    // الخارجي (Cloudflare) يقراه من غير مفتاح ومن غير ما يفك تشفير.
    try {
      writeFileSync(join(STATE_DIR, 'heartbeat.txt'), String(Math.floor(Date.now() / 1000)));
    } catch { /* مش مشكلة */ }
    const key = keyFromEnv(process.env);
    if (key) {
      // المشفّر بس هو اللي بيتكتب في الريبو
      writeFileSync(join(STATE_DIR, STATE_ENC), encryptBuffer(readFileSync(dbPath), key));
      writeFileSync(join(STATE_DIR, LOG_ENC), encryptBuffer(readFileSync(join(STATE_DIR, 'log.txt')), key));
      // نسخة تشخيصية بنفس المحتوى، مفتاحها مشتق من توكن البوت، عشان تتقرا
      // من غير ما نلغي تشغيل. الريبو عام، فمفيش أي نص صريح هنا.
      try {
        const diagKey = createHash('sha256').update(String(process.env.TELEGRAM_BOT_TOKEN || '')).digest();
        writeFileSync(join(STATE_DIR, 'log-diag.enc'), encryptBuffer(readFileSync(join(STATE_DIR, 'log.txt')), diagKey));
      } catch { /* مش قاتل */ }
      rmSync(join(STATE_DIR, STATE_FILE), { force: true });
      rmSync(join(STATE_DIR, 'log.txt'), { force: true });
    } else {
      // الريبو عام: داتابيز مفتوحة فيه = فهرسه ومحتواه للعالم. لو المفتاح
      // مش موجود بنخسر لفة، ما بنرفعش نص صريح أبداً.
      console.log('🚨 مفيش STATE_KEY — الحالة مش هتتحفظ (الريبو عام، ممنوع نص صريح).');
      try { rmSync(join(STATE_DIR, STATE_FILE), { force: true }); } catch { /* مش موجودة */ }
      try { rmSync(join(STATE_DIR, 'log.txt'), { force: true }); } catch { /* مش موجودة */ }
    }
    git(['config', 'user.email', 'bot@users.noreply.github.com'], STATE_DIR);
    git(['config', 'user.name', 'reven archive bot'], STATE_DIR);
    // بنشيل أي نسخة قديمة من الفهرس، عشان ما يفضلش نص صريح في الشجرة
    try { git(['rm', '-q', '--cached', '--ignore-unmatch', STATE_FILE, 'log.txt'], STATE_DIR); } catch { /* مش موجودة */ }
    if (key) git(['add', '-f', STATE_ENC, LOG_ENC, 'heartbeat.txt', 'botrun.txt', 'log-diag.enc'], STATE_DIR);
    else git(['add', '-f', 'heartbeat.txt'], STATE_DIR);
    // سبب آخر انهيار — لو موجود. الحارس بيقوله بدل ما يقول "مات" وخلاص.
    try { git(['add', '-f', 'die.json'], STATE_DIR); } catch { /* مفيش انهيار */ }
    // ⚠️ ملف نتايج الشريحة لازم يتعمله add صريح، وإلا الحفظ ما بيشيلهوش
    // والكاتب بيفضل يقرا صفر ويمسح الفرع.
    if (SLICE) {
      try { git(['add', '-f', `done-${branch}.jsonl`], STATE_DIR); } catch { /* لسه مفيش نتايج */ }
    }
    try {
      git(['commit', '-q', '--amend', '--no-edit'], STATE_DIR);
    } catch {
      git(['commit', '-q', '-m', `state ${new Date().toISOString()}`], STATE_DIR);
    }
    // الدفع ممكن يتعلّق أو يفشل؛ بنحاول مرتين بس عشان ما نضيّعش الدورة كلها،
    // ولو فشل الاتنين بنقولها بصراحة والتشغيل بيكمّل (الحفظ الجاي بيحاول تاني).
    // الدفع مش بيوقف الشغل. قبل كده كان نداء متزامن: لو الشبكة بطأت أو
    // GitHub رفض، البوت كله يقف مستني الدفع، والفهرسة تقف معاه — ده كان
    // سبب الوقفات المتكررة. دلوقتي بنعمل كوميت محلي (سريع) والدفع بيطلع
    // في الخلفية لوحده، ولو فشل بيتسجل السبب والتشغيل بيكمّل.
    try {
      void statePush.run(branch);
    } catch (err) {
      console.log(`⚠️ دفع الحالة ما اشتغلش: ${String(err?.message || err).slice(0, 200)}`);
    }
    lastStateAt = Date.now();
    console.log(`الداتابيز اتحفظت على فرع ${branch} (${mb.toFixed(1)} ميجا).`);
    return true;
  } catch (err) {
    console.log(`فشل حفظ الحالة: ${String(err.message).split('\n')[0]}`);
    return false;
  }
}

// ── 3) شغّل التشغيل اللي بعده على طول (عشان الفجوة تبقى ثواني) ──
// اسم ملف الـ workflow اللي بيتنادى في الـ dispatch.
// GITHUB_WORKFLOW فيه الاسم بس ("bot") والـ API بيرفضه بـ 404 — لازم اسم الملف.
export function workflowFile(env = process.env) {
  const ref = String(env.GITHUB_WORKFLOW_REF || '');
  const m = ref.match(/\.github\/workflows\/([^@]+)@/);
  if (m) return m[1];
  const wf = String(env.GITHUB_WORKFLOW || '');
  if (/\.ya?ml$/.test(wf)) return wf;
  return 'bot.yml';
}

// حالة البناء: بتخلّي التشغيل اللي بعده يورّث وضع البناء لو البناء لسه ما خلصش،
// عشان ما يقفش في نصه لما التشغيل يخلص وقته.
export const buildState = { active: false, left: 0 };

export async function chainNextRun() {
  if (!repo || !token) return { ok: false, reason: 'مفيش repo أو token' };
  const workflow = workflowFile();
  const ref = process.env.GITHUB_REF_NAME || 'main';
  // لو التشغيل الحالي ماشي بلفة مخصصة، بنورّثها للتشغيل اللي بعده (للاختبار)
  const loop = String(process.env.LOOP_SECONDS || '');
  const body = { ref };
  if (loop && loop !== '20700') body.inputs = { loop_seconds: loop };
  if (buildState.active) {
    const extra = { fpbuild: '2500' };
    if (String(process.env.CORPUS_PAUSE_INDEX || '') === '1') extra.pauseindex = '1';
    if (String(process.env.CORPUS_BUILD_OPEN_ONLY || '') === '1') extra.buildopen = '1';
    body.inputs = { ...(body.inputs || {}), ...extra };
    console.log(`🧠 البناء لسه ناقص (باقي ${buildState.left}) — التشغيل الجاي هيكمّل في وضع البناء`);
  }

  // قبل ما نبعت: فيه حد مستني الدور؟ لو أيوه مانبعتش — البعثة كانت بتمسح
  // المستني (GitHub بيحتفظ بواحد)، والتشغيل الموجّه كان بيتمسح كل مرة قبل ما
  // يبدأ. المستني هو اللي بيكمّل السلسلة لما يشتغل.
  try {
    const lr = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/runs?per_page=15`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'reven-archive-bot' },
    });
    if (lr.ok) {
      const lj = await lr.json();
      const w = waitingRun(lj?.workflow_runs || [], process.env.GITHUB_RUN_ID);
      if (w) {
        console.log(`فيه تشغيل مستني الدور (${w.id}) — مش هبعت واحد جديد، هو اللي بيكمّل السلسلة`);
        return { ok: true, runId: Number(w.id) || 0, attempts: 0, alreadyRunning: true, queued: true };
      }
    }
  } catch { /* السؤال فشل — بنكمّل زي الأول */ }

  const r = await dispatchAndVerify({ repo, token, workflow, body });
  if (r.ok) {
    console.log(r.alreadyRunning
      ? `التشغيل اللي بعده موجود خلاص: ${r.runId}`
      : `التشغيل اللي بعده اتخلق واتأكدنا منه: ${r.runId} (محاولة ${r.attempts})`);
  } else {
    console.log(`السلسلة اتقطعت بعد ${r.attempts} محاولة — ${r.reason}`);
  }
  return r;
}


// ── مصالحة السطور كل 12 ساعة: إعادة جمع كاملة + رسالة واحدة للمالك ──
async function reconcileIfDue(ctx) {
  const { store, messenger, env, log } = ctx || {};
  try {
    const every = Number(env.RECONCILE_HOURS || 12) * 3600;
    const last = Number(await store.getSetting('last_reconcile_at')) || 0;
    const t = Math.floor(Date.now() / 1000);
    if (last && t - last < every) return;
    const r = await store.reconcileLines();
    await store.setSetting('last_reconcile_at', String(t));
    const fmt = (x) => Number(x || 0).toLocaleString('en-US');
    const delta = r.delta >= 0 ? `+${fmt(r.delta)}` : fmt(r.delta);
    const owner = await store.getSetting('owner_id');
    if (owner && messenger) {
      await messenger.sendText(
        owner,
        `تقرير السطور:\nإجمالي السطور: ${fmt(r.total)}\nمن ${fmt(r.files)} ملف.\nالفرق من آخر تقرير: ${delta} سطر.`,
      );
    }
    log(`مصالحة السطور: ${r.total} (كان ${r.before})`);
  } catch (err) {
    log(`مصالحة السطور فشلت: ${String(err?.message || err).slice(0, 160)}`);
  }
}

async function main() {

  // الحارس بيتفعّل مع بداية الشغل نفسه.
  // الواقف ما يستناش حد يلاحظه: بيحفظ حالته وبيشغّل تشغيل جديد بنفسه،
  // وبعدين يخرج. قبل كده كان بيخرج وبس، فالتشغيل يخلص والطابور يقف لحد
  // ما حد يفتكر يعمل dispatch.
  startHeartbeat();
  startStallGuard((idleMin) => {
    try { log(`⛔ مفيش تقدّم من ${idleMin.toFixed(0)} دقيقة — بحفظ وبشغّل تشغيل جديد بنفسي`); } catch { /* مش قاتل */ }
    setTimeout(() => { process.exit(1); }, 90 * 1000).unref?.();
    (async () => {
      try { await saveAll(); } catch { /* الحفظ الجاي */ }
      try {
        const ch = await chainNextRun();
        log(ch?.ok ? '🔁 التشغيل الجاي اتشغّل' : `⚠️ تشغيل الجاي فشل: ${String(ch?.error || '').slice(0, 100)}`);
      } catch (err) { log(`⚠️ تشغيل الجاي فشل: ${String(err?.message || err).slice(0, 100)}`); }
      process.exit(1);
    })();
  });
  // الداتابيز بترجع من الفرع **قبل** ما نفتحها، عشان نفتح النسخة الصح.
  const dbPath = process.env.DB_PATH || join(ROOT, 'data', 'reven.db');
  restoreState(dbPath);

  // ── حارس القفل (مطفي افتراضيًا: STALE_LOCK_GUARD=1) ──
  // بيتشغّل قبل أي كتابة خالص: لو فيه تشغيل حي على نفس الفهرس، التشغيل ده
  // بيخرج من غير ما يلمس أي حاجة. شوف runner/run-lock.mjs.
  if (String(process.env.STALE_LOCK_GUARD || '') === '1') {
    let beat = 0;
    try { beat = Number(readFileSync(join(STATE_DIR, 'heartbeat.txt'), 'utf8')) || 0; } catch { beat = 0; }
    const d = lockDecision({ prevBeat: beat });
    if (!d.take) {
      console.log(`⏸️ مش هبدأ: النبضة اللي على الفرع عمرها ${d.ageSec} ثانية — فيه تشغيل حي على نفس الفهرس. خرجت من غير ما أكتب حاجة.`);
      process.exit(0);
    }
    console.log(d.reason === 'free'
      ? '🔓 القفل: مفيش تشغيل قبله'
      : `🔓 القفل: التشغيل اللي قبله ساكت من ${Math.round(Number(d.ageSec) / 60)} دقيقة — استلمت القفل`);
  }

  const rt = createRuntime();
  // كل ملف بيخلص بيكتب النبضة على فرع الحالة، فالحارس بره يشوف الشغل الحقيقي
  // مش المؤقت اللي الشغل بيمنعه من إنه يشتغل.
  try {
    setProgressTick(() => {
      try {
        writeFileSync(join(STATE_DIR, 'heartbeat.txt'), String(Math.floor(Date.now() / 1000)));
        git(['add', '-f', 'heartbeat.txt'], STATE_DIR);
      } catch { /* مش قاتل */ }
    });
  } catch { /* مش قاتل */ }
  const { app, env, log, extractionPass, pollLoop, requestStop, DB_PATH, store, installCommands, messenger, corpusRef } = rt;

  // ── حارس «خلص ونصه صفر» ──
  // الملف اللي الاستخراج علّمه خلص ونصه صفر بيبقى غير موجود في البحث خالص
  // (قِسنا ٨٨ ملف من ٨٨٤). بيرجع للطابور لوحده كل تشغيل، بحد أقصى محاولتين،
  // فالمشكلة ما بتتكررش في ملفات جديدة وما بنكتشفهاش بعد شهر.
  // المسبار (SEARCH_QUERY) مش بيكتب الحالة، فمش بيشغّل الحارس ده.
  if (!String(process.env.SEARCH_QUERY || '').trim()) {
    try {
      // تراجع مرة واحدة عن تعليم «فاشل» اللي حصل بالغلط من أول نسخة من الحارس.
      const rv = await store.reviveEmptyFailed();
      if (rv) log(`↩️ ${rv} ملف كان متعلّم فاشل بسبب عدّاد غلط — رجع للطابور بمحاولة نظيفة`);
      // الفاشل في النص (تنزيل ناقص أو zip تالف) بيرجع للقراية مرتين بفاصل،
      // وبعدها «فشل نهائي» عشان ما يفضلش شغل جاري وهمي في الطابور.
      const rf = await store.retryFailedText({ limit: 100, maxTries: 2, gapSeconds: 600 });
      if (rf.requeued) log(`🔁 ${rf.requeued} ملف نصه فشل — رجع للقراية (محاولة تانية بعد ١٠ دقايق)`);
      if (rf.final) log(`⛔ ${rf.final} ملف فشل نهائي بعد محاولتين`);
      const rq = await store.requeueEmptyText({ limit: 200 });
      if (rq.requeued) log(`♻️ ${rq.requeued} ملف متعلّم «خلص» ونصه صفر — رجع للطابور (باقي ${rq.left})`);
      if (rq.dead) log(`⛔ ${rq.dead} ملف نصه فضل صفر بعد محاولتين — اتعلّم فاشل بدل ما يفضل «خلص»`);
    } catch (err) { log(`⚠️ حارس النص الفاضي فشل: ${String(err?.message || err).slice(0, 100)}`); }
  }

  // ── الكاتب الوحيد: بيدمج اللي خلص في الشغلانات المتوازية قبل أي حاجة ──
  if (!SLICE) {
    try { await mergeSliceBranches(); } catch { /* الدمج مش قاتل */ }
  }

  // نبضة قبل ما نحمّل القطع: تنزيل القطع بياخد دقايق، والحارس الخارجي ما
  // لازمش يفتكر البوت ميّت في الفترة دي ويبعت تشغيل تاني.
  try {
    await store.setSetting('heartbeat', String(Math.floor(Date.now() / 1000)));
    // ⚠️ التشغيل اللي بيقيس بس (مسبار بحث/تشخيص) ما بيكتبش الداتابيز على فرع
    // الحالة: كان بيكتب نسخته فوق اللي البوت الحقيقي حفظه، والفهرس يتجمّد.
    if (!String(process.env.SEARCH_QUERY || '').trim()) saveState(snapshotDb(store, DB_PATH));
  } catch { /* الحفظ اللي تحت هيغطي */ }

  // ── قياس الفهرس الكبير (مرة واحدة بس، لما ملف العلم يكون في الريبو) ──
  if (existsSync(new URL('./bench.flag', import.meta.url)) && !(await store.getSetting('bench_done'))) {
    log('📊 بدء قياس الفهرس الكبير');
    try {
      const out = execFileSync(process.execPath, [fileURLToPath(new URL('./bench-big.mjs', import.meta.url))], {
        encoding: 'utf8', timeout: 1200000, env: { ...process.env, BENCH_GB: '1.2' },
      });
      for (const line of String(out).trim().split('\n').slice(-3)) log(line);
    } catch (err) {
      log(`📊 القياس فشل: ${String(err?.message || err).slice(0, 200)}`);
    }
    await store.setSetting('bench_done', '1');
  }

  // ── كوربس النص الكامل: القطع المحفوظة بترجع، والجديد بيتضاف عليها ──
  // النطاق = القناة المتثبتة. لكل نطاق تاج قطع خاص بيه ومفتاح مانيفست خاص
  // بيه، فالقطع القديمة بتاعت القناة التانية ما بتتحملش ولا بتتفتح ولا بتتدوّر:
  // التشغيل بيقوم في ثواني والبحث بيفضل على قد نطاقه.
  let scope = String((await store.getSetting('scope_chat')) || '').trim();
  // النطاق ممكن ييجي من ملف في الريبو: لو تحديث الترقية اتاكل قبل كده
  // (تيليجرام مابيبعتوش تاني)، البوت يثبت القناة لوحده من غير أي خطوة من المستخدم.
  if (!scope) {
    try {
      const fallback = JSON.parse(readFileSync(new URL('./scope.json', import.meta.url), 'utf8'));
      const id = String(fallback?.chat_id || '').trim();
      if (id) {
        scope = id;
        await store.setSetting('scope_chat', id);
        log(`النطاق: اتثبت من إعداد الريبو (…${id.slice(-4)})`);
      }
    } catch { /* مفيش ملف إعداد، عادي */ }
  }
  const scopeSlug = scope ? `-${scope.replace(/[^0-9]/g, '')}` : '';
  const corpusTag = scope ? `corpus${scopeSlug}` : 'corpus';
  const manifestKey = scope ? `corpus_manifest${scopeSlug}` : 'corpus_manifest';
  if (scope) log(`النطاق: قناة واحدة (…${scope.slice(-4)}) · كوربس ${corpusTag}`);
  else log('⚠️ مفيش نطاق متثبت لسه — الفهرس مفتوح على كل القنوات المسموحة');
  // استرجاع ملفات القناة اللي البوت ما شفهاش (اترفعت وهو واقف، أو قبل ما يبقى أدمن).
  // بيشتغل في البداية، وكل 5 دقايق، ولما حد يضغط زرار الفهرسة.
  let lastRecover = 0;
  async function recoverNow(reason = '', deep = false) {
    if (!scope) return 0;
    // الشريحة ما بتلمسش القناة: الاسترجاع شغل الشغلانة الأساسية وحدها
    if (SLICE) return 0;
    // ⚠️ ممنوع نلمس قناة صاحب البوت: الاسترجاع بيعمل نسخة من الرسالة جوه
    // القناة وبيمسحها عشان يجيب مرجع الملف. ده ما حدش وافق عليه، فمقفول
    // افتراضيًا ومحتاج CHANNEL_REFORWARD=1 صريح عشان يشتغل.
    if (String(env.CHANNEL_REFORWARD || '0') !== '1') return 0;
    lastRecover = Date.now();
    try {
      const n = await recoverChannelFiles({
        chatId: scope,
        token: env.TELEGRAM_BOT_TOKEN,
        app,
        store,
        log,
        env,
        scan: Number(env.RECOVER_SCAN || 25),
        deep,
      });
      if (n && reason) log(`♻️ استرجاع (${reason}): ${n} ملف`);
      return n;
    } catch (err) {
      log(`⚠️ استرجاع القناة فشل: ${String(err?.message || err).slice(0, 120)}`);
      return 0;
    }
  }
  // مسح واسع عند البداية: بيلقط أي ملف اترفع والبوت كان واقف
  await recoverNow('بداية التشغيل', true);
  const relStore = githubReleaseStore({ repo, token, tag: corpusTag, log: (m) => console.log(m) });
  try { setReleaseUrlProvider(() => (relStore && relStore.urlSnapshot ? relStore.urlSnapshot() : null)); } catch { /* مش قاتل */ }
  let manifest = [];
  try { manifest = JSON.parse((await store.getSetting(manifestKey)) || '[]'); } catch { manifest = []; }
  // عدّاد القطع اللي البحث وصّلها (بين التشغيلات): التعبئة بتبدأ بالقطع دي
  // بدل ما تمشي على الأصغر وخلاص.
  let pieceHits = {};
  try { pieceHits = JSON.parse((await store.getSetting('piece_hits')) || '{}') || {}; } catch { pieceHits = {}; }
  let hitsSavedAt = 0;

  // الريلز هو المصدر الحقيقي للقطع الموجودة: أي قطعة مرفوعة ومش في المانيڤست
  // بتضاف، وأي مدخل في المانيڤست من غير أصل بيتاخد أصله من الاسم. من غير ده
  // البحث بيشوف قطع أقل من اللي اتعملت فعلاً.
  if (relStore.list) {
    try {
      const assets = await relStore.list();
      const byN = new Map(manifest.map((s) => [Number(s.n), s]));
      let added = 0;
      for (const a of assets) {
        const m = /^seg-(\d+)\.enc$/.exec(a.name);
        if (!m) continue;
        const n = Number(m[1]);
        const cur = byN.get(n);
        if (!cur) { byN.set(n, { n, asset: a.asset, bytes: a.bytes }); added += 1; }
        else if (!cur.asset) { cur.asset = a.asset; cur.bytes = a.bytes; added += 1; }
      }
      if (added) {
        manifest = [...byN.values()].sort((x, y) => x.n - y.n);
        await store.setSetting(manifestKey, JSON.stringify(manifest));
        log(`🧩 ${added} قطعة كانت على الريلز وضفتها للمانيڤست (${manifest.length} قطعة)`);
      }
    } catch (err) {
      log(`⚠️ قايمة قطع الريلز فشلت: ${String(err?.message || err).slice(0, 100)}`);
    }
  }
  // بصمات القطع: بتتحمّل من ريلز لوحدها (١٧ ملف صغير) عشان البحث يعرف القطعة
  // فيها الكلمة من غير ما ينزّل الـ٩٦ جيجا.
  const fpRelease = githubReleaseStore({ repo, token, tag: `${corpusTag}-fp`, log: (m) => console.log(m) });
  const fpStore = createFingerprintStore({
    download: fpRelease.download,
    upload: fpRelease.upload,
    list: fpRelease.list,
    log: (m) => console.log(m),
  });
  // فهرس الكلمات: كلمة → أرقام القطع. بيرد على الكلمات الشائعة بالظبط من غير
  // أي تنزيل، والبصمة بقت شبكة خشنة للكلمات النادرة بس.
  const wiRelease = githubReleaseStore({ repo, token, tag: `${corpusTag}-wi`, log: (m) => console.log(m) });
  const wiStore = createWordIndexStore({
    download: wiRelease.download,
    upload: wiRelease.upload,
    list: wiRelease.list,
    log: (m) => console.log(m),
  });
  // ── تحميل الفهارس: عند أول استعلام، مش عند بداية التشغيل ──
  // التحميل (فهرس كلمات + بصمات، ~٤.٥ جيجا) كان بياخد ~٧ دقايق في بداية كل
  // تشغيل، وبيزاحم تنزيل الملفات على نفس خط الشبكة. بقى بيبدأ لما أول حاجة
  // تحتاجه فعلًا (استعلام مستخدم، أو مسبار، أو تعبئة بصمات).
  // ⚠️ الاستعلام الدافي ما بيدفعش أي حاجة: الـpromise خلص خلاص، وانتظاره
  // ميكروثانية. أي بطء في الدافي بعد التغيير ده يعني إن فيه حاجة غلط.
  let idxReady = null;
  let idxDone = false;
  let idxChat = 0;
  let idxStartedAt = 0;
  const idxState = { wiGot: 0, wiTotal: 0, fpGot: 0, fpTotal: 0, lastPct: -1, lastAt: 0 };
  const idxPct = () => {
    const a = idxState.wiTotal ? idxState.wiGot / idxState.wiTotal : 0;
    const b = idxState.fpTotal ? idxState.fpGot / idxState.fpTotal : 0;
    return Math.max(0, Math.min(99, Math.round(((a + b) / 2) * 100)));
  };
  const idxTell = async (text) => {
    const chat = idxChat;
    if (!chat) return;
    // بنطبع إن الرسالة اتبعتت (مش نصها الكامل) عشان أي تشغيل يبان منه إن
    // المستخدم شاف تقدّم فعلًا، مش بس إن الكود فيه سطر.
    log(`📨 تقدّم للمستخدم: ${text.slice(0, 40)}`);
    try { await messenger.sendText(chat, text); } catch { /* التقدّم مش قاتل */ }
  };
  const idxTick = () => {
    const pct = idxPct();
    const now = Date.now();
    // تقدّم كل ٢٥٪ أو كل ٣٠ ثانية، أيهما أسبق. الرسالة بتتبعت مرة واحدة
    // لكل خطوة، ومفيش رسالة لو التحميل خلص قبل ما يحتاج يقول حاجة.
    if (pct - idxState.lastPct < 25 && now - idxState.lastAt < 30000) return;
    idxState.lastPct = pct;
    idxState.lastAt = now;
    const sec = Math.round((now - idxStartedAt) / 1000);
    idxTell(`⏳ بجهّز الفهرس… ${pct}٪ · ${sec} ثانية`);
  };
  const startIndexes = () => {
    if (idxReady) return idxReady;
    idxStartedAt = Date.now();
    idxState.lastAt = idxStartedAt;
    const wiP = wiStore.loadAll({
      metaOnly: String(process.env.CORPUS_SELECTIVE || '') !== '1',
      onProgress: (got, total) => { idxState.wiGot = got; idxState.wiTotal = total; idxTick(); },
    }).then((r) => {
      // التغطية هي الرقم اللي بيقول إذا كان ربع الكوربس لسه مش قابل للبحث.
      log(`📚 فهرس كلمات: ${r.words} كلمة · ${r.pieces} قطعة من ${(manifest || []).length} · تغطية ${(manifest || []).length ? Math.round((100 * r.pieces) / manifest.length) : 0}% · تحميل ${Math.round((Date.now() - idxStartedAt) / 1000)} ث`);
      if (wiStore.truncated && wiStore.truncated()) {
        // الخريطة وقفت عند السقف: الاختيار بيكمل بالبصمات، ولازم يبان في اللوج.
        log(`⚠️ فهرس الكلمات: الخريطة وقفت عند ${wiStore.maxWords} كلمة — البصمات بتكمّل اختيار القطع`);
      }
      return r;
    }).catch((err) => {
      log(`⚠️ فهرس الكلمات: التحميل فشل — ${String(err?.message || err).slice(0, 100)}`);
      return { blocks: 0, words: 0, pieces: 0 };
    });
    const fpP = fpStore.loadAll({
      onProgress: (got, total) => { idxState.fpGot = got; idxState.fpTotal = total; idxTick(); },
    }).then((r) => {
      log(`🧠 بصمات: ${r.pieces} قطعة من ${r.blocks} ملف`);
      return r;
    }).catch((err) => {
      log(`⚠️ بصمات: التحميل فشل — ${String(err?.message || err).slice(0, 100)}`);
      return { blocks: 0, pieces: 0 };
    });
    idxReady = Promise.all([wiP, fpP]).then(([a, b]) => { idxDone = true; return { wi: a, fp: b }; });
    return idxReady;
  };
  // بينتظر التحميل. لو جاي من استعلام مستخدم (chatId)، بيقول الأول إنه بيجهّز
  // ويبعت تقدّم، عشان أول استعلام بعد تشغيل جديد ما يبانش معلّق.
  const ensureIndexes = async ({ chatId = 0 } = {}) => {
    if (!idxReady) startIndexes();
    if (chatId) idxChat = Number(chatId) || 0;
    // التحميل بيدأ مع بداية التشغيل، بس أول ~٧ دقايق منه الفهرس مش جاهز.
    // أي استعلام ييجي في الفترة دي بيقول للمستخدم إنه بيجهّز ويبعت تقدّم،
    // بدل ما يسكت. الاستعلام الدافي ما بيشوفش أي رسالة.
    if (chatId && !idxDone) {
      await idxTell('⏳ بجهّز فهرس البحث (تحميل ~٤.٥ جيجا) — هبعتلك تقدّم لحد ما يخلص.');
    }
    const t0 = Date.now();
    await idxReady;
    // رقم مقاس: كام من زمن أول استعلام كان تحميل فهارس. الدافي بيطلع صفر هنا.
    const waited = Date.now() - t0;
    if (waited > 1000) log(`⏱️ انتظار الفهارس: ${(waited / 1000).toFixed(1)} ث (التحميل بدأ ${Math.round((t0 - idxStartedAt) / 1000)} ث قبل كده)`);
    if (idxChat && Date.now() - t0 > 3000) {
      await idxTell(`✅ الفهرس جاهز (${Math.round((Date.now() - idxStartedAt) / 1000)} ثانية) — بكمّل البحث`);
      idxChat = 0;
    }
    return idxReady;
  };

  // التحميل بيبدأ مع بداية التشغيل زي الأول: المستخدم بيسأل في أي وقت،
  // وأول سؤال ما يستناش ٦ دقايق عشان الفهرس. الإشعارات فوق بتشتغل بس لو
  // استعلام لاقى التحميل لسه شغال.
  // القطع اللي الخريطة عارفة أسماء ملفاتها. بتتحمّل مرة عند البداية، وبتكبر
  // مع كل قطعة تتفتح — فالتعبئة ما تعيدش فتح حاجة اتفتحت.
  const namedPieces = new Set();
  // ⚠️ تجميع فهرس الكلمات بالمِلَف محتاج خريطة «قطعة ← ملف»، وهي بتتقرا
  // هنا. التحميل بقى بيبدأ بعد القراية دي مش قبلها: أي حاجة بتتحمّل قبل
  // اللي بتعتمد عليه بتفضل فاضية في صمت.
  const pieceFiles = new Map();
  // القطع اللي عندها أسماء محفوظة — بنقراها مرة واحدة بدل استعلام لكل قطعة.
  try {
    const rows = store.settingsPrefix ? await store.settingsPrefix('piece_uids_') : [];
    for (const r of rows || []) {
      const n = Number(String(r.key || '').replace('piece_uids_', ''));
      if (!Number.isFinite(n)) continue;
      namedPieces.add(n);
      const u = String(r.value || '').split(' ').find(Boolean);
      if (u) pieceFiles.set(n, u);
    }
  } catch { /* التعبئة هتعيد المحاولة */ }
  // ⚠️ تشخيص لازق: الأسماء كانت بتتعبّى وترجع صفر في التشغيل اللي بعده،
  // والفرق بين «اتكتبت» و«اتحمّلت» مش باين من غير السطر ده.
  log(`🏷️ أسماء محمّلة عند البداية: ${namedPieces.size} قطعة`);
  if (wiStore && wiStore.setPieceFiles) {
    const grouped = wiStore.setPieceFiles(pieceFiles);
    log(`🧮 تجميع فهرس الكلمات بالمِلَف: ${grouped ? `شغّال (${pieceFiles.size} قطعة عندها ملف)` : 'مقفول'}`);
  }
  startIndexes();
  // سقف التعبئة اليومي: ٤٠ جيجا في اليوم، ومحدش بيتنافس مع البحث أو القراية.
  const NAME_FILL_DAILY_MB = Math.max(0, Number(env.NAME_FILL_DAILY_MB || 40960));
  const corpus = createCorpus({
    dir: process.env.CORPUS_DIR || '/tmp/reven-corpus',
    segMaxBytes: Number(process.env.CORPUS_SEG_MAX || 0) || undefined,
    upload: relStore.upload,
    download: relStore.download,
    manifest,
    onManifest: async (m) => { try { await store.setSetting(manifestKey, JSON.stringify(m)); } catch { /* الحفظ الجاي هياخده */ } },
    fpStore,
    wiStore,
    // خريطة دائمة «قطعة ← ملفات»: بتتكتب وقت الرفع في الحالة، عشان لو أصل
    // ضاع بعد كده (زي الـ٢٢ اللي حالتهم starter) نعرف مين اللي جواه من غير
    // أي تحقيق. المفتاح رقم القطعة، والقيمة الـuid مفصولة بمسافة.
    onPiece: async ({ n, uids = [] }) => {
      try {
        await store.setSetting(`piece_uids_${Number(n)}`, (uids || []).join(' '));
      } catch { /* الخريطة مش قاتلة */ }
    },
    // أي قطعة تتفتح (بحث أو تعبئة بصمات) بنسجّل ملفاتها: تنزيل بيحصل أصلاً،
    // والخريطة بتكبر من غير أي تنزيل زيادة — فأول استعلام على كلمة بينزّل،
    // واللي بعده بيلاقي الأسماء جاهزة.
    onPieceOpen: async ({ n, uids = [] }) => {
      try {
        await store.setSetting(`piece_uids_${Number(n)}`, (uids || []).join(' '));
        namedPieces.add(Number(n));
      } catch { /* الخريطة مش قاتلة */ }
    },
    log: (m) => console.log(m),
  });
  // آخر طبع لرقم القراية الكاملة (كل ١٠ دقايق) وآخر قيمة عشان الفرق.
  let lastFullPrintAt = 0;
  let lastFullCount = null;
  // آخر حساب لجدول الامتدادات (كل ١٠ دقايق زي أرقام القراية).
  let lastExtAt = 0;
  // ⚠️ مش بنستنى تحميل الكوربس قبل ما نبدأ السحب: تحميل 800 ميجا بياخد
  // دقيقتين، وفي الدقيقتين دول البوت كان أصمّ ومحدش بياخد رد. التحميل بيكمل
  // في الخلفية، والسحب والرد بيبدأوا على طول.
  corpusRef.value = corpus;
  // اختيار القطع (ensurePiecesFor) والتعبئة بيستنوا تحميل الفهارس من هنا.
  corpus.setBeforeIndex((chatId) => ensureIndexes({ chatId: Number(chatId) || 0 }));
  // تعبئة بصمات القطع القديمة: في الخلفية ورا البوت، عدد محدود في التشغيل،
  // وبتكمل من حيث وقفت. القطعة بتتنزّل في ملف مؤقت (مش مسارها) عشان ما
  // نقراش نص نصّه مكتوب لو كانت بتتنزّل.
  // وضع البناء بيتحفظ في الحالة، مش في مدخلات التشغيل: التشغيل بيموت فجأة
  // (زي ما بيحصل)، والتشغيل اللي بعده بيبدأ من غير مدخلات، فكان البناء بيقف
  // والفهرسة ترجع من غير ما حد يطلب. المحفوظ بيخلّي أي تشغيل يكمّل صح.
  // ── تشخيص اللي ضاع من الفهرس (وضع مستقل: بيقرا ويطبع وبس) ──
  // بيشتغل بمدخل missing=report على الوركفلو، وبيرجع قبل أي سحب تيليجرام —
  // عشان يشتغل جنب البوت من غير ما ياخد مكانه ولا يزنق التنزيل.
  // ── تتبّع النص: من الاستخراج لحد المقطع القابل للبحث ──
  // قراية فقط: بيمسك ٣ ملفات متقراية ويطبع لكل واحد كام حرف في كل خطوة.
  // الأرقام بس، مفيش أسماء ولا نص.
  // تشغيل موجّه بنوع امتداد: السطر ده بيثبت في اللوج إن الفلتر وصل فعلاً.
  // من غيره، تشغيل تجاهل الفلتر كان هيبان زي "مفيش أرشيفات" بالظبط.
  {
    const aimExt = String(process.env.QUEUE_ONLY_EXT || '').trim();
    if (aimExt) {
      log(`🎯 الطابور مقيّد بالامتدادات: ${aimExt}`);
      // الأجزاء اللي فشل تنزيلها بتفضل 'skipped' وما بترجعش لوحدها، فالتشغيل
      // الموجّه بيفكّها بنفسه قبل ما يبدأ — تلاتة بالكتير.
      try {
        const list = aimExt.replace(/^ext\s*:/i, '').split(/[\s,]+/).filter(Boolean);
        const rr = await store.requeuePartsByExt?.(list, 3);
        if (rr?.count) log(`♻️ ${rr.count} جزء متخطّى رجع الطابور (${list.join(',')})`);
        else log('♻️ مفيش أجزاء متخطّاة من النوع ده');
        // ⚠️ أرقام بس: كام ملف بالامتداد ده، وكل واحد في أنهي حالة، وكام واحد
        // الطابور بيرجّعه دلوقتي. من غير السطر ده التشغيل الموجّه بيقعد ساعتين
        // وما بيلمسش حاجة ومفيش حاجة في اللوج تقول ليه.
        try {
          const raw = store._db && store._db.raw ? store._db.raw : null;
          if (raw) {
            const by = raw.prepare(
              `SELECT COALESCE(text_status,'?') AS st, COUNT(*) AS n
                 FROM items WHERE LOWER(COALESCE(ext,'')) IN (${list.map(() => '?').join(',')})
                GROUP BY 1 ORDER BY n DESC`,
            ).all(...list);
            log(`🎯 حالات ${list.join(',')}: ${(by || []).map((r) => `${r.st} ${r.n}`).join(' · ') || 'مفيش'}`);
            const nowS = Math.floor(Date.now() / 1000);
            const ready = raw.prepare(
              `SELECT COUNT(*) AS n FROM items
                WHERE LOWER(COALESCE(ext,'')) IN (${list.map(() => '?').join(',')})
                  AND text_status IN ('queued','coverage','listed') AND COALESCE(retry_after,0) <= ?`,
            ).get(...list, nowS);
            log(`🎯 جاهز للسحب دلوقتي: ${Number(ready?.n) || 0}`);
            // جدول الحالة لكل ملف بالامتداد ده: أرقام وكود قصير بس — مفيش
            // أسماء ولا مسارات. من غيره التشغيل الموجّه بيقول «3 جاهز» وبعدها
            // ما بيسحبش حاجة، ومفيش حاجة تقول السبب.
            const rows = raw.prepare(
              `SELECT uid, COALESCE(status,'?') st, COALESCE(text_status,'?') ts,
                      COALESCE(attempts,0) a, COALESCE(stranded_tries,0) s, COALESCE(retry_after,0) r,
                      COALESCE(text_chars,0) c, COALESCE(corpus_at,0) cp,
                      substr(COALESCE(extract_error,''), 1, 24) e
                 FROM items WHERE LOWER(COALESCE(ext,'')) IN (${list.map(() => '?').join(',')})
                ORDER BY COALESCE(size,0) ASC LIMIT 12`,
            ).all(...list);
            for (const r of rows || []) {
              log(`   · ${String(r.uid).slice(0, 8)} st=${r.st} ts=${r.ts} a=${r.a} s=${r.s} r=${r.r} c=${r.c} cp=${r.cp}${r.e ? ` e=${r.e}` : ''}`);
            }
          }
        } catch (err) { log(`🎯 فحص الطابور فشل: ${String(err?.message || err).slice(0, 100)}`); }
      } catch (err) {
        log(`إرجاع الأجزاء المتخطّاة فشل: ${String(err?.message || err).slice(0, 120)}`);
      }
    }
  }
  if (String(process.env.TRACE_TEXT || '').trim() === '1') {
    try {
      const raw = store._db && store._db.raw ? store._db.raw : null;
      if (!raw) { log('🔬 مفيش وصول خام للداتابيز'); return; }
      const rows = raw.prepare("SELECT id, uid, COALESCE(text_chars,0) c, COALESCE(lines,0) l, COALESCE(length(text_excerpt),0) ex, COALESCE(status,'') st, COALESCE(text_status,'') ts, COALESCE(size,0) sz FROM items WHERE COALESCE(text_chars,0) > 0 ORDER BY text_chars DESC LIMIT 3").all();
      const cc = corpus.counts();
      const uidChars = (cc && cc.uidChars) || {};
      log(`🔬 إجماليات الكوربس: ${cc ? `${cc.totals.books} ملف · ${cc.totals.chars} حرف · ${cc.pieces} قطعة` : 'مش متاحة'}`);
      for (const r of rows) {
        let ch = { n: 0, s: 0 };
        try { ch = raw.prepare('SELECT count(*) n, COALESCE(SUM(length(text)),0) s FROM chunks WHERE item_id = ?').get(r.id) || ch; } catch { /* مش قاتل */ }
        let inCorpus = uidChars[r.uid];
        if (inCorpus === undefined) { try { inCorpus = corpus.uidChars ? corpus.uidChars(r.uid) : null; } catch { inCorpus = null; } }
        const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) : '0') + '%';
        log(`🔬 ${String(r.uid).slice(0, 8)} · ${Math.round(Number(r.sz) / 1048576)}م · ${r.st}/${r.ts}`);
        log(`    ١ استخراج: ${r.c} حرف · ${r.l} سطر`);
        log(`    ٢ نص مخزّن (excerpt): ${r.ex} حرف (${pct(Number(r.ex), Number(r.c))})`);
        log(`    ٣ مقاطع: ${ch.n} مقطع · ${ch.s} حرف (${pct(Number(ch.s), Number(r.c))})`);
        log(`    ٤ كوربس: ${inCorpus === null || inCorpus === undefined ? 'مش موجود' : `${inCorpus} حرف (${pct(Number(inCorpus), Number(r.c))})`}`);
      }
    } catch (err) {
      log(`🔬 التتبّع فشل: ${String(err?.message || err).slice(0, 140)}`);
    }
    return;
  }

  // ── تواريخ الدخول: آخر ملف دخل الداتابيز وكام ملف دخل من ١٨ ديسمبر ──
  // ملاحظة: added_at هو وقت إضافة البوت للملف، مش تاريخ البوست الأصلي في
  // القناة (الكود بيحط now()). فالسؤال «هل الملفات دخلت؟» بيجاوبه الرقم ده.
  if (String(process.env.TRACE_TEXT || '').trim() === 'dates') {
    try {
      const raw = store._db && store._db.raw ? store._db.raw : null;
      if (!raw) { log('🗓️ مفيش وصول خام'); return; }
      const one = (sql) => { try { return raw.prepare(sql).get() || {}; } catch { return {}; } };
      const all2 = (sql) => { try { return raw.prepare(sql).all(); } catch { return []; } };
      const iso = (t) => new Date(Number(t) * 1000).toISOString();
      const tot = one('SELECT count(*) c, min(added_at) mn, max(added_at) mx FROM items');
      log(`🗓️ إجمالي ${tot.c} ملف · أقدم ${iso(tot.mn)} · أحدث ${iso(tot.mx)}`);
      for (const d of ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']) {
        const t = Math.floor(Date.parse(d + 'T00:00:00+02:00') / 1000);
        const r = one('SELECT count(*) c FROM items WHERE added_at >= ' + t);
        log(`   · دخلوا في ${d} أو بعده: ${r.c}`);
      }
      for (const r of all2("SELECT id, message_id, size, added_at, COALESCE(text_status,'') ts FROM items ORDER BY added_at DESC LIMIT 6")) {
        log(`   • ${iso(r.added_at)} · msg ${r.message_id} · ${Math.round(Number(r.size) / 1048576)}م · ${r.ts}`);
      }
      // ── نسبة العربي ──
      // المقياس: من الملفات المتقراية اللي ليها نص، كام واحد فيه حرف عربي،
      // وكام حرف فيهم عربي مقابل الإجمالي (على المقتطف المخزّن، وهو أول ٢٠ ألف حرف).
      const AR = "'%[اأإآءؤئبتثجحخدذرزسشصضطظعغفقكلمنهويةى]%'";
      const ar = one(`SELECT count(*) n FROM items WHERE text_status='done' AND length(text_excerpt)>0 AND text_excerpt LIKE ${AR}`);
      const allRead = one("SELECT count(*) n FROM items WHERE text_status='done' AND length(text_excerpt)>0");
      const chars = one("SELECT COALESCE(SUM(length(text_excerpt)),0) c FROM items WHERE text_status='done'");
      log(`🅰️ العربي: ${ar.n} من ${allRead.n} ملف متقرأ فيه حرف عربي (${allRead.n ? ((ar.n / allRead.n) * 100).toFixed(1) : '0'}%) · إجمالي حروف المقتطفات ${chars.c}`);
    } catch (err) {
      log(`🗓️ فشل: ${String(err?.message || err).slice(0, 120)}`);
    }
    return;
  }

  // ── قياس فهرس «كلمة ← ملف» على نص الكوربس الحقيقي ──
  // قراية فقط: بيمسح قطع من الكوربس ويعدّ أزواج (كلمة، ملف) الفريدة،
  // ويطلع المعدل لكل مليون حرف، والتقدير للكوربس كله، وتكلفة التخزين.
  if (String(process.env.WI_FILES_MEASURE || '').trim() === '1') {
    try {
      try { await corpus.load(); } catch (err) { log(`📐 تحميل الكوربس فشل: ${String(err?.message || err).slice(0, 100)}`); }
      const segs = (corpus._segments || []).filter((x) => x && x.db);
      const take = segs.slice(0, 3);
      log(`📐 قياس فهرس كلمة→ملف: ${take.length} قطعة من ${segs.length}`);
      let totalPairs = 0; let totalChars = 0;
      const { indexable } = await import('../src/core/fingerprint.mjs');
      for (const seg of take) {
        const pairs = new Set();
        let chars = 0; let lines = 0;
        for (const r of seg.db.prepare('SELECT uid, text FROM lines').iterate()) {
          const t = String(r.text || '');
          chars += t.length; lines += 1;
          const uid = String(r.uid || '');
          for (const tok of t.split(/[^\p{L}\p{N}_]+/u)) {
            if (!tok || !indexable(tok)) continue;
            pairs.add(tok + '\u0000' + uid);
          }
          if (lines % 50000 === 0) await new Promise((res) => setImmediate(res));
        }
        totalPairs += pairs.size; totalChars += chars;
        log(`   • قطعة ${seg.n}: ${lines} سطر · ${(chars / 1e6).toFixed(1)}م حرف · ${pairs.size} زوج (كلمة،ملف)`);
      }
      const perM = totalChars ? totalPairs / (totalChars / 1e6) : 0;
      const TOTAL = 227751.5e6;
      const est = perM * (TOTAL / 1e6);
      log(`📐 المعدل: ${Math.round(perM)} زوج لكل مليون حرف · مقاس ${totalPairs} على ${(totalChars / 1e6).toFixed(1)}م حرف`);
      log(`📐 تقدير الكوربس كله (227.8 مليار حرف): ${(est / 1e6).toFixed(1)} مليون زوج`);
      for (const b of [4, 6, 8]) log(`   · على ${b} بايت للزوج: ${(est * b / 1e9).toFixed(1)} جيجا`);
    } catch (err) {
      log(`📐 القياس فشل: ${String(err?.message || err).slice(0, 140)}`);
    }
    return;
  }

  // ── تكوين النص المخزّن: نثر / قوايم / تاني (قراية فقط، أرقام بس) ──
  // السؤال اللي بيجاوب عليه: النص اللي اتخزن جوه الكوربس نثر حقيقي ولا
  // أسماء ملفات وقوايم أرشيف؟ الأرقام بالحجم مش بالعدد، لأن سطر واحد طويل
  // بيساوي ألف سطر اسم.
  if (String(process.env.COMPOSE || '').trim() === '1') {
    try {
      try { await corpus.load(); } catch (err) { log(`COMPOSE تحميل الكوربس فشل: ${String(err?.message || err).slice(0, 100)}`); }
      const segs = (corpus._segments || []).filter((x) => x && x.db);
      const take = segs.slice(0, 3);
      log(`COMPOSE تكوين النص: ${take.length} قطعة من ${segs.length}`);
      const cls = { prose: 0, list: 0, junk: 0, blank: 0 };
      const cnt = { prose: 0, list: 0, junk: 0, blank: 0 };
      let chars = 0; let lines = 0; const files = new Set();
      const extRe = /\.(pdf|zip|rar|7z|txt|docx?|xlsx?|pptx?|epub|mobi|mp4|mkv|mp3|wav|jpg|jpeg|png|gif|csv|json|html?|xml|djvu|azw3?)$/i;
      for (const seg of take) {
        for (const r of seg.db.prepare('SELECT uid, text FROM lines').iterate()) {
          const t = String(r.text || '');
          chars += t.length; lines += 1;
          if (r.uid) files.add(String(r.uid));
          const s2 = t.trim();
          if (!s2) { cls.blank += t.length; cnt.blank += 1; continue; }
          const words = s2.split(/\s+/).filter(Boolean).length;
          const arabic = (s2.match(/[\u0600-\u06FF]/g) || []).length;
          const ratio = arabic / Math.max(1, s2.length);
          let k;
          if (extRe.test(s2) || (words <= 8 && /[\/\\]/.test(s2)) || (ratio < 0.2 && words <= 8)) k = 'list';
          else if (ratio >= 0.35 && words >= 5) k = 'prose';
          else k = 'junk';
          cls[k] += t.length; cnt[k] += 1;
          if (lines % 50000 === 0) await new Promise((res) => setImmediate(res));
        }
      }
      const p = (n) => (chars ? ((n / chars) * 100).toFixed(1) : '0') + '%';
      log(`COMPOSE الحجم: ${(chars / 1e6).toFixed(1)}م حرف · ${lines} سطر · ${files.size} ملف`);
      log(`COMPOSE بالحجم: نثر ${p(cls.prose)} · قوايم ${p(cls.list)} · تاني ${p(cls.junk)} · فاضي ${p(cls.blank)}`);
      log(`COMPOSE بالسطور: نثر ${cnt.prose} · قوايم ${cnt.list} · تاني ${cnt.junk} · فاضي ${cnt.blank}`);
    } catch (err) {
      log(`COMPOSE فشل: ${String(err?.message || err).slice(0, 140)}`);
    }
    return;
  }

  const missingMode = String(process.env.MISSING_PIECES || '').trim();
  if (missingMode) {
    try {
      const mp = await import('./missing-pieces.mjs');
      await ensureIndexes();
      const assets = (await relStore.list()) || [];
      const assetNames = assets.map((a) => String(a.name));
      const items = await store.itemsForDiagnostics(5000);
      const r = mp.planMissingPieces({ manifest, assetNames, wiStore, items });
      const mb = Math.round(r.missing.reduce((s, m) => s + m.bytes, 0) / 1048576);
      log(`🧩 قطع في المانيڤست: ${manifest.length} · موجودة على الريلز: ${assets.length}`);
      log(`🧩 ناقصة: ${r.missing.length} قطعة · ${mb} ميجا`);
      for (const m of r.missing) log(`   • ${m.name} · ${m.items} ملف · ${Math.round(m.bytes / 1048576)} ميجا`);
      const perPiece = new Map();
      for (const a of r.affected) perPiece.set(a.piece, (perPiece.get(a.piece) || 0) + 1);
      log(`🧩 ملفات اتفحصت: ${items.length} · كلمات استُخدمت: ${r.words} · مش مقدر أحكم: ${r.undecided}`);
      log(`🧩 كتب نصها في قطع ناقصة: ${r.affected.length} على ${perPiece.size} قطعة`);
      for (const [n, c] of [...perPiece.entries()].sort((a, b) => a[0] - b[0])) log(`   • قطعة ${n}: ${c} كتاب`);
      for (const a of r.affected.slice(0, 40)) log(`   • ${a.uid} → قطعة ${a.piece} · ${Math.round(a.share * 100)}٪ · ${a.lines} سطر · ${a.chars} حرف`);
      // الطريق التاني للتعريف: القطع الناقصة ضخمة (50–416 ميجا مضغوطة)،
      // فبنقابلها بأكبر الملفات بحجم النص من الداتابيز، ونطبع النسبة
      // (الحروف ÷ الميجا المضغوطة) عشان يبان لو المقابلة 1:1 ولا لأ.
      try {
        const top = await store.topByText(60);
        const ratio = top.map((it) => ({ uid: it.uid, chars: Number(it.text_chars) || 0, lines: Number(it.lines) || 0 }));
        log(`🧩 أكبر الملفات بالنص: ${ratio.length} · أكبرهم ${Math.round((ratio[0]?.chars || 0) / 1000000)} مليون حرف`);
        const sorted = [...r.missing].sort((a, b) => b.bytes - a.bytes);
        for (let i = 0; i < Math.min(sorted.length, ratio.length); i += 1) {
          const pc = sorted[i];
          const it = ratio[i];
          const per = pc.bytes ? (it.chars / (pc.bytes / 1048576)) : 0;
          log(`   • ${pc.name} ${Math.round(pc.bytes / 1048576)}م ↔ ${it.uid} ${Math.round(it.chars / 1000000)}م حرف · ${it.lines} سطر · ${Math.round(per / 1000000)} مليون حرف/ميجا`);
        }
        for (const it of ratio.slice(0, 40)) log(`   · ملف ${it.uid} · ${Math.round(it.chars / 1000000)}م حرف · ${it.lines} سطر`);
      } catch (err) {
        log(`⚠️ مقارنة الأحجام فشلت: ${String(err?.message || err).slice(0, 120)}`);
      }
      try {
        await store.setSetting('missing_report', JSON.stringify({ at: Date.now(), missing: r.missing, affected: r.affected, undecided: r.undecided, words: r.words }));
      } catch { /* الحفظ مش قاتل */ }
      // ── إصلاح: نرجّع الكتب المشتبه فيها للطابور ──
      // إعادة الاستخراج هي الطريق الوحيد اللي بيرجّع النص (النص الكامل مش
      // متخزن غير جوه القطعة الضايعة). بنشيل علامة «محفوظ في الكوربس» فالبوت
      // بيعيد قراءتهم في اللفة الجاية وبيبني لهم قطع جديدة بأرقام جديدة —
      // والقديمة الضايعة بتتشال من المانيڤست عشان مايتسألش عنها تاني.
      if (missingMode === 'rebuild') {
        const list = String(process.env.REBUILD_UIDS || '').split(/[\s,]+/).filter(Boolean);
        let unmarked = 0;
        if (list.length) {
          try {
            for (const uid of list) {
              if (await store.reviveForRebuild(uid)) unmarked += 1;
              else log(`⚠️ ${uid}: مفيش صف اتغيّر (مش موجود؟)`);
            }
            log(`♻️ رجّعت ${unmarked} من ${list.length} ملف للطابور بإعادة قراية كاملة: ${list.join(' ')}`);
          } catch (err) {
            log(`⚠️ ترجيع الملفات فشل: ${String(err?.message || err).slice(0, 120)}`);
          }
        } else {
          log('⚠️ rebuild من غير REBUILD_UIDS — مفيش حاجة اتعملت');
        }
        // القطع اللي حالتها مش uploaded بتتشال من المانيڤست: نصها هيرجع في
        // قطع جديدة، والاحتفاظ بيها معناه البوت يفضل يسأل عنها وياخد 404 كل لفة.
        try {
          const dead = new Set(r.missing.map((m) => Number(m.n)));
          const kept = (manifest || []).filter((m) => !dead.has(Number(m.n)));
          if (kept.length !== (manifest || []).length) {
            await store.setSetting(manifestKey, JSON.stringify(kept));
            log(`🧹 شلت ${(manifest || []).length - kept.length} قطعة ناقصة من المانيڤست (الباقي ${kept.length})`);
          }
        } catch (err) {
          log(`⚠️ تنضيف المانيڤست فشل: ${String(err?.message || err).slice(0, 120)}`);
        }
        // ⚠️ التشغيل ده ما بيدخلش حلقة البوت، فمش بيسلسل نفسه. من غير السطر
        // ده الكتب المرجّعة للطابور تقعد مستنية لحد ما حارس يفتكر يشغّل
        // البوت — يعني إعادة القراية ما بتبدأش خالص.
        try {
          const nxt = await dispatchAndVerify({
            repo,
            token: process.env.GITHUB_TOKEN,
            workflow: workflowFile(),
            body: { ref: process.env.GITHUB_REF_NAME || 'main' },
          });
          log(nxt.ok ? `▶️ التشغيل اللي بعده اتخلق: ${nxt.runId}` : `⚠️ مش عارف أشغّل اللي بعده: ${nxt.reason || ''}`);
        } catch (err) {
          log(`⚠️ إرسال التشغيل اللي بعده فشل: ${String(err?.message || err).slice(0, 120)}`);
        }
      }
    } catch (err) {
      log(`⚠️ تشخيص القطع الناقص فشل: ${String(err?.message || err).slice(0, 200)}`);
    }
    // ⚠️ خروج صريح: بعد `return` بس، عمليات تانية (بصمات/فهرس كلمات في
    // الخلفية، مؤقتات النبضة) بتفضل ماسكة العملية فالشغلانة تقعد ساعات على
    // الفاضي. بنستنى لحظة عشان اللوج يتكتب على الطرفية قبل الخروج.
    await new Promise((r) => setTimeout(r, 250));
    process.exit(0);
  }

  let buildModeSetting = '';
  try { buildModeSetting = String((await store.getSetting('build_mode')) || ''); } catch { /* مش قاتل */ }
  // CORPUS_FP_BUILD=0 معناها "اقفل البناء" بجد، مش "خُد المحفوظ".
  const FP_BUILD = String(process.env.CORPUS_FP_BUILD ?? '') !== ''
    ? (Number(process.env.CORPUS_FP_BUILD) || 0)
    : (buildModeSetting === '1' ? 2500 : 0);
  // ⚠️ وضع البناء المحفوظ بيكمّل البناء بس — مش بيوقف الفهرسة. الإيقاف بقى
  // بحاجة صريحة (CORPUS_PAUSE_INDEX=1). قبل كده، أي تشغيل بيبدأ لوحده بعد
  // موت كان بيرجع لوضع وقف الفهرسة من غير ما حد يطلبه.
  let pauseIndex = String(process.env.CORPUS_PAUSE_INDEX || '') === '1';
  // ── إيقاف سحب الملفات من غير ما نلمس معنى «مقروء» ──
  // البوت بيفضل شغال (بحث، زر، ردود، نبضة)، بس الطابور بيتساب مكانه بالظبط
  // زي ما هو: مفيش تعليم مستبعد ومفيش تغيير في معنى القراية.
  // القيمة بتتحفظ في الداتابيز عشان تفضل لكل التشغيلات اللي بعدها، وبتتغيّر
  // بمدخل pause_extract على الوركفلو (1 = وقّف، 0 = رجّع).
  try {
    const want = String(process.env.EXTRACT_PAUSE || '').trim();
    if (want === '1' || want === '0') {
      await store.setSetting('extract_pause', want);
      await store.setSetting('extract_pause_at', String(Math.floor(Date.now() / 1000)));
    }
    if (String((await store.getSetting('extract_pause')) || '') === '1') {
      // ⚠️ الإيقاف اتساب ٤٠ ساعة يوم ١٨-١٩ ديسمبر ومحدش عرف: مفيش حاجة في
      // البوت بتشتكي من إيقاف طال. الإيقاف غرضه صيانة قصيرة، فبيتنفّض لوحده
      // بعد ٦ ساعات (أو EXTRACT_PAUSE_MAX_SEC) وبيكلم المالك في التليجرام.
      const at = Number(await store.getSetting('extract_pause_at')) || 0;
      const pausedFor = at ? Math.floor(Date.now() / 1000) - at : 0;
      const cap = Number(process.env.EXTRACT_PAUSE_MAX_SEC || 6 * 3600);
      if (at && pausedFor > cap) {
        await store.setSetting('extract_pause', '0');
        log(`▶️ الاستخراج كان موقوف ${Math.round(pausedFor / 3600)} ساعة — رجّعته لوحده (السقف ${Math.round(cap / 3600)} ساعة)`);
        try {
          const owner = await store.getSetting('owner_id');
          if (owner) await messenger.sendText(owner, `الاستخراج كان موقوف ${Math.round(pausedFor / 3600)} ساعة، فرجّعته لوحده دلوقتي.`);
        } catch { /* لو الرسالة فشلت، اللوج فيه السبب */ }
      } else {
        pauseIndex = true;
        log('⏸ الاستخراج موقوف (extract_pause=1) — الطابور زي ما هو، وباقي وظايف البوت شغالة');
      }
    }
  } catch { /* مش قاتل */ }
  const PAUSE_INDEX = pauseIndex;
  // البناء بيمشي على القطع اللي التحميل فتحها بس، والفهرسة شغالة عادي في نفس
  // الوقت — من غير تنزيل زيادة للبناء يزنق على تنزيل الملفات.
  const BUILD_OPEN_ONLY = String(process.env.CORPUS_BUILD_OPEN_ONLY || '') === '1';
  // نهاية التشغيل بالمللي — بتتظبط بعد ما `until` يتعرّف، وبتتقرا في اللوب.
  let runDeadline = 0;
  // وضع البناء: مفيش فهرسة لملفات جديدة خالص. البحث بيفضل شغال على الفهرس
  // اللي التحميل فتحه زي ما هو، والبناء بيمشي على القطع المفتوحة بس — من غير
  // تنزيل زيادة — عشان البحث ياخد كل الخط وما يستناش.
  // وضع البناء: الفهرسة بتقف (مفيش ملفات جديدة)، والبحث بيفضل شغال على الفهرس
  // المحمّل زي ما هو، والبناء بيمشي على القطع اللي التحميل فتحها بس — من غير
  // أي تنزيل زيادة، عشان البحث ياخد كل الخط.
  if (FP_BUILD && !SLICE) {
    (async () => {
      await ensureIndexes();
      let done = 0;
      buildState.active = true;
      buildState.left = 1;
      try { await store.setSetting('build_mode', '1'); } catch { /* مش قاتل */ }
      for (let round = 0; round < 2000; round += 1) {
        // ⚠️ `until` بيتعرّف بعد كده في الملف، فقرايته هنا كانت بترمي
        // «Cannot access 'until' before initialization» ووقفت تعبئة البصمات
        // خالص في كل تشغيل (اللوج: تعبئة البصمات وقفت). الحل: متغير بيتقرا
        // كل لفة، وبيتظبط لما `until` يتعرّف.
        const buildUntil = runDeadline || Date.now() + 3600000;
        if (PAUSE_INDEX && Date.now() > buildUntil - 90000) {
          log(`🧠 بصمات: ${done} قطعة في التشغيل ده — الوقت خلص، الباقي في التشغيل الجاي`);
          buildState.active = true;
          break;
        }
        const r = await corpus.fpBackfill({ limit: Math.min(40, FP_BUILD - done), parallel: 3, noDownload: PAUSE_INDEX || BUILD_OPEN_ONLY, openOnly: PAUSE_INDEX || BUILD_OPEN_ONLY });
        done += r.done;
        buildState.left = Math.max(0, r.left);
        if ((PAUSE_INDEX || BUILD_OPEN_ONLY) && r.left <= 0) {
          // البناء خلص: الفهرسة ترجع على طول، والملفات اللي اتخزنت في الطابور
          // طول البناء بتتفهرس من غير أي زرار.
          pauseIndex = false;
          buildState.active = false;
          try { await store.setSetting('build_mode', '0'); } catch { /* مش قاتل */ }
          log('🧠 البناء خلص — الفهرسة رجعت والطابور هيتفهرس لوحده');
        }
        if (PAUSE_INDEX) log(`🧠 بصمات: ${done} قطعة في التشغيل ده · باقي ${Math.max(0, r.left)} من ${r.total}`);
        if (done >= FP_BUILD || r.left <= 0) {
          log(`🧠 بصمات: ${done} قطعة في التشغيل ده · باقي ${Math.max(0, r.left)} من ${r.total}`);
          break;
        }
        if (!PAUSE_INDEX && !r.done) {
          log(`🧠 بصمات: ${done} قطعة في التشغيل ده · باقي ${Math.max(0, r.left)} من ${r.total}`);
          break;
        }
        // وضع البناء: لو فيه قطع خلصت في اللفة دي نكمّل على طول (وقفة قصيرة تسيب
        // البحث ياخد حقه)؛ لو مفيش قطع مفتوحة جديدة نستنى التحميل شوية.
        if (PAUSE_INDEX) await new Promise((res) => setTimeout(res, r.done > 0 ? 3000 : 20000));
      }
    })().catch((err) => log(`⚠️ تعبئة البصمات وقفت: ${String(err?.message || err).slice(0, 120)}`));
  }
  // ⚠️ شريحة الشغل ما بتنزّلش الكوربس خالص: هي بتضيف قطع جديدة وبتستخرج نص،
  // مش بترد على بحث. تنزيل جيجا لكل شغلانة كان بيأكل كل مكسب التوازي.
  const corpusLoading = (SLICE ? Promise.resolve({ loaded: 0, failed: 0, skipped: true }) : corpus.load()).then(async (corpusLoaded) => {
    if (corpusLoaded && corpusLoaded.skipped) {
      log('كوربس: الشريحة ما نزّلتش القطع — بتضيف وتستخرج بس');
      return corpusLoaded;
    }
    const cs = corpus.stats();
    log(`كوربس: ${cs.segments} قطعة · ${cs.items} ملف · ${(cs.bytes / 1048576).toFixed(1)} ميجا (اتحمل ${corpusLoaded.loaded}، فشل ${corpusLoaded.failed})`);
    // العدّ الحقيقي من جوّه القطع: كام كتاب وكام حرف بيتلاقوه بالبحث دلوقتي.
    // ⚠️ العدّ الكامل بيمشي على كل القطع (282 قطعة · 175 مليون سطر) وبياكل
    // دقايق وبيلمس كل قطعة. كان بيتعمل كل تشغيل، والتشغيل بيتجمّد في نصّه
    // قبل ما يبني أي ملف. فبنحفظ الأرقام مع بصمة القطع، وبنستعملها على طول
    // طول ما القطع ما اتغيّرتش؛ وبنعدّ من الأول بس لما القطع تتغيّر أو قطعة
    // تنزيلها يفشل.
    const COUNTS_KEY = 'corpus_counts';
    try {
      let saved = null;
      try {
        const raw = await store.getSetting(COUNTS_KEY);
        if (raw) saved = JSON.parse(raw);
      } catch { saved = null; }
      const hydrated = saved && corpus.hydrateCounts ? corpus.hydrateCounts(saved) : false;
      if (hydrated) {
        const t = await corpus.totals();
        log(`كوربس حقيقي: ${t.books} كتاب · ${t.lines} سطر · ${t.chars} حرف (من العدّ المحفوظ — القطع ما اتغيّرتش)`);
      } else {
        const startedAt = Date.now();
        const t = corpus.totals ? await corpus.totals() : null;
        if (t) {
          try { await corpus.uidChars(); } catch { /* مش قاتل */ }
          log(`كوربس حقيقي: ${t.books} كتاب · ${t.lines} سطر · ${t.chars} حرف (${t.partial ? `عدّ ناقص — ${t.missingPieces} قطعة ما اتقريتش، الرقم آخر رقم كامل` : `عدّ كامل في ${Math.round((Date.now() - startedAt) / 1000)} ث`})`);
          try {
            const c = corpus.counts ? corpus.counts() : null;
            if (c) await store.setSetting(COUNTS_KEY, JSON.stringify(c));
          } catch { /* التشغيل الجاي هيعدّ من الأول */ }
        }
      }
    } catch { /* مش قاتل */ }
    // اللي البوت فاكره محفوظ ونصه مش في القطع فعلاً: بنشيل علامته، ودورة
    // الطابور بعد كده بترجّعه يتقرا ويتفهرس من جديد بدل ما يفضل ضايع.
    try {
      // ⚠️ المقارنة دي بتشوف القطع **المفتوحة في التشغيل ده** بس، مش الفهرس
      // كله. الفهرس ٣٥٧٢ قطعة والتشغيل بيفتح جزء صغير منهم — فأي ملف نصه في
      // قطعة مش مفتوحة كان بيتشال منه «محفوظ في الكوربس» ويتقرا من الأول.
      // النتيجة: عدّاد «مقروء» بينزل من غير سبب (١٥٨ ← ٣٨ في ليلة) وشغل
      // قراية بيتكرر. الحكم ما ينفعش يتقال غير لما كل القطع تكون متحمّلة.
      const cs2 = corpus.stats ? corpus.stats() : null;
      const loadedAll = Boolean(cs2 && Array.isArray(manifest) && cs2.segments >= manifest.length);
      const present = loadedAll && corpus.knownUids ? await corpus.knownUids() : null;
      if (!loadedAll) log(`ℹ️ مقارنة الكوربس اتخطّت: ${cs2 ? cs2.segments : 0} قطعة متحمّلة من ${Array.isArray(manifest) ? manifest.length : 0}`);
      if (present) {
        const marked = await store.corpusMarked();
        const missing = marked.filter((u) => !present.has(String(u)));
        if (missing.length) {
          const n = await store.unmarkCorpus(missing);
          log(`🔎 ${n} ملف كان متعلّم إنه محفوظ ونصه مش في القطع — رجع يتفهرس تاني`);
        }
        // وفيه كتب في الفهرس بس نصها ناقص (سطر واحد طويل كان بيتقص عند 4000
        // حرف): بنقارن اللي مفهرس فعلاً باللي اتقرا.
        try {
          const chars = corpus.uidChars ? await corpus.uidChars() : new Map();
          const dbChars = await store.textCharsByUid();
          const thin = [];
          for (const [uid, c] of chars) {
            const want = Number(dbChars.get(String(uid)) || 0);
            if (want > 100000 && c < want * 0.5) thin.push(uid);
          }
          if (thin.length) {
            // مرة واحدة بس لكل ملف: بعد كده يتساب ولو نصه ناقص (كان بيلف للأبد).
            const r2 = await store.unmarkCorpusOnce(thin);
            if (r2.unmarked) log(`🔎 ${r2.unmarked} كتاب في الفهرس بنص ناقص — رجع يتفهرس مرة أخيرة`);
            if (r2.kept) log(`⛔ ${r2.kept} كتاب نصه ناقص بعد المحاولة — اتساب زي ما هو (إجمالي المسجل ${r2.total})`);
          }
        } catch { /* مش قاتل */ }
      }
    } catch (err) { log(`⚠️ مقارنة الكوربس فشلت: ${String(err?.message || err).slice(0, 100)}`); }
    return corpusLoaded;
  }).catch((err) => {
    log(`كوربس: التحميل فشل — ${String(err?.message || err).slice(0, 120)}`);
    return { loaded: 0, failed: 0 };
  });
  // ⚠️ تغطية المقاطع: كانت أول ١٢٠٠ حرف من كل ملف بس، فأي كلمة أعمق من كده
  // ما كانتش في فهرس الداتابيز خالص. بنرفعها لـ٨٠٠٠ حرف من text_excerpt الموجود
  // أصلاً (مفيش إعادة قراية ولا تنزيل)، بس بشرطين من المالك: سقف كلي ١٢ مليون
  // حرف، ووقف لو حجم الداتابيز عدّى ٧٠ ميجا.
  try {
    let dbMb = 0;
    try { dbMb = statSync(DB_PATH).size / 1048576; } catch { dbMb = 0; }
    if (dbMb > 70) {
      process.env.CHUNK_MAX_COUNT = '3';
      log(`⏸ تغطية المقاطع اتوقفت: الداتابيز ${dbMb.toFixed(0)} ميجا (السقف ٧٠)`);
    } else {
      const bf = await store.backfillChunks();
      if (bf.skipped) log(`📑 تغطية المقاطع مظبوطة خلاص (${bf.done ? '' : 'مفيش ترقية مطلوبة'})`);
      else {
        let after = 0;
        try { after = statSync(DB_PATH).size / 1048576; } catch { after = 0; }
        log(`📑 تغطية المقاطع اتوسّعت: ${bf.done} ملف · ${((bf.chars || 0) / 1e6).toFixed(1)} مليون حرف · الداتابيز ${dbMb.toFixed(0)} → ${after.toFixed(0)} ميجا${bf.ftsRebuilt ? ' · فهرس المقاطع اتبنى' : ' · ⚠️ فهرس المقاطع مش اتبنى'}${bf.budgetHit ? ' · ⏸ السقف الكلي (١٢ مليون حرف) اتستهلك' : ''}`);
      }
    }
  } catch (err) { log(`⚠️ توسيع تغطية المقاطع فشل: ${String(err?.message || err).slice(0, 120)}`); }

  // ⚠️ صحة فهرس البحث النصي: لو items_fts فاضي والملفات موجودة، كل بحث بيرجّع
  // «مفيش نتيجة» والفهرس سليم شكلاً. بنفحص مرة واحدة في التشغيل، وبنبنيه من
  // الجدول لو لقيناه فاضي (أو نص البحث فاضي للكل).
  try {
    const ix = await store.rebuildSearchIndex();
    if (ix.rebuiltItems || ix.rebuiltChunks || ix.fixedText) {
      log(`🧱 فهرس البحث اتبنى من الجداول: ملفات ${ix.items} · نص بحث كان ${ix.withText} · اتصلح ${ix.fixedText} · مقاطع ${ix.chunks} · الملفات كانت بتتلاقي ${ix.itemsOk ? 'أيوه' : 'لأ'} · المقاطع كانت بتتلاقي ${ix.chunksOk ? 'أيوه' : 'لأ'}`);
    } else {
      log(`🧱 فهرس البحث سليم: ملفات ${ix.items} · مقاطع ${ix.chunks}`);
    }
  } catch (err) { log(`⚠️ فحص فهرس البحث فشل: ${String(err?.message || err).slice(0, 120)}`); }

  // ── فحص صلة البحث (وضع مستقل) ──
  // لكل كويري: بندوّر بنفس مسار الرد (الترتيب من الداتابيز + سطور الكوربس)،
  // وبنطبع لكل نتيجة: هل الكلمة موجودة في الاسم؟ في السطر؟ — من غير أي نص،
  // لأن اللوج عام. الرقم اللي بيهم: نتيجة مش فيها الكلمة = نتيجة ملهاش علاقة.
  if (String(process.env.SEARCH_QUERY || '').trim()) {
    try {
      const { smartSearch } = await import('../src/core/search.js');
      const { searchTokens } = await import('../src/core/normalize.js');
      const { normalizeAr } = await import('../src/core/normalize.js');
      const queries = String(process.env.SEARCH_QUERY).split('|').map((q) => q.trim()).filter(Boolean);
      // \u26a0\ufe0f المسبار القديم قاس قبل ما الفهارس تتحمّل (فهرس الكلمات بيوصل بعد
      // دقايق) وقبل ما الكوربس يفتح ولا قطعة، فطبع صفر على كلمة موجودة في
      // الفهرس — والرقم كان بيوصف المسبار مش البحث. القاعدة: استنى الفهارس،
      // واطبع لو ما خلصتش، واطبع كام قطعة مفتوحة قبل أي استعلام.
      const idx = await awaitIndexes([ensureIndexes()], { log });
      if (!idx.ready) log('⚠️ مسبار البحث: الفهارس ما خلصتش تحميل — الأرقام دي مش نهائية');
      try { await corpusLoading; } catch { /* الفشل بيتقال في اللوج */ }
      log(`مسبار البحث: ${queries.length} كلمة · قطع مفتوحة قبل أي استعلام ${corpus.stats().segments}`);
      // ⚠️ صحة فهرس الداتابيز نفسه: كل استعلام رجع صفر مرشح، ولازم نعرف إذا
      // كان الفهرس فاضي (مفيش صفوف في items_fts) ولا فيه صفوف بس نصها فاضي.
      // أعداد بس، مفيش أي نص من الملفات.
      try {
        const raw = store._db && store._db.raw;
        if (raw) {
          const one = (sql) => { try { const r = raw.prepare(sql).get(); return Number(Object.values(r || {})[0] || 0); } catch { return -1; } };
          const probe = raw.prepare("SELECT id, search_text AS t FROM items WHERE length(coalesce(search_text,''))>0 LIMIT 1").get();
          let finds = 0;
          if (probe && probe.t) {
            const w = String(probe.t).split(' ').filter(Boolean)[0] || '';
            if (w) { try { finds = raw.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ? LIMIT 1').all(`"${w}"*`).length; } catch { finds = -1; } }
          }
          log(`فهرس الداتابيز: ملفات ${one('SELECT count(*) FROM items')} · نص بحث مش فاضي ${one("SELECT count(*) FROM items WHERE length(coalesce(search_text,''))>0")} · كلمة من صف موجود بتتلاقي في الفهرس: ${finds} · مقاطع ${one('SELECT count(*) FROM chunks')}`);
          // ⚠️ الأرقام اللي بتحدد لو «الفهرس بس» ممكن: كام حرف نص في الكوربس
          // كله، وكام منهم داخل المقاطع دلوقتي. الحجم على الديسك = حروف × ~٢.٨
          // بايت (نص المقطع + فهرس FTS)، فالرقم ده هو قرار التصميم مش رأيي.
          const totChars = one('SELECT COALESCE(SUM(text_chars),0) FROM items');
          const exChars = one("SELECT COALESCE(SUM(length(coalesce(text_excerpt,''))),0) FROM items");
          const chChars = one('SELECT COALESCE(SUM(length(text)),0) FROM chunks');
          const bigChars = one('SELECT COALESCE(MAX(text_chars),0) FROM items');
          log(`نص الكوربس: ${(totChars / 1e6).toFixed(1)} مليون حرف في ${one('SELECT count(*) FROM items')} ملف · محفوظ منه كنص ${(exChars / 1e6).toFixed(1)} مليون · داخل المقاطع ${(chChars / 1e6).toFixed(1)} مليون · أكبر ملف ${(bigChars / 1e6).toFixed(2)} مليون حرف · تغطية المقاطع ${totChars ? ((chChars / totChars) * 100).toFixed(1) : '0'}%`);
        } else {
          log('فهرس الداتابيز: مفيش وصول خام للداتابيز');
        }
      } catch (err) {
        log(`فهرس الداتابيز: القياس فشل — ${String(err?.message || err).slice(0, 100)}`);
      }
      const { searchAndReply } = await import('../src/core/commands.js');
      const rawDb = store._db && store._db.raw ? store._db.raw : null;
      const { searchTokens: toksOf } = await import('../src/core/normalize.js');
      const ownerId = Number(await store.getSetting('owner_id')) || 0;
      for (const q of queries) {
        // ١) الزمن اللي المستخدم بيحسه: نفس دالة الرد بالظبط، على مسنجر وهمي
        // (مفيش رسالة بتتبعت لحد)، وبنسجّل ملف النتايج اللي كان هيوصله.
        const t0 = Date.now();
        let total = null;
        let fileBody = '';
        let felt = 0;
        const steps = [];
        const chat = [];
        const fake = {
          sendText: async (_c, t) => { chat.push(String(t || '')); return { ok: true }; },
          sendDocument: async (_c, d) => {
            try { fileBody = Buffer.from(d.buffer).toString('utf8'); } catch { fileBody = ''; }
            return { ok: true };
          },
          // سطور التقسيم الداخلي (ترتيب/قطع/مسح) أرقام بس — بنطبعها زي ما هي
          // عشان الزمن الكلي يبان منه اللي بياكله التنزيل واللي بياكله البحث.
          log: (m) => { const t = String(m || '').trim(); if (t) steps.push(t); },
        };
        try {
          // المسبار بيمشي على نفس مسار الرد بمسنجر وهمي، فما يصحش يبعت
          // رسائل «بجهّز» حقيقية للمستخدم: بنطفي الإشعار هنا وبنرجّعه بعدين.
          if (corpus.setBeforeIndex) corpus.setBeforeIndex(() => ensureIndexes({}));
          const r = await searchAndReply({ store, messenger: fake, chatId: ownerId, scope: null }, q, null);
          total = r && Number.isFinite(Number(r.total)) ? Number(r.total) : null;
          felt = Date.now() - t0;
        } catch (err) {
          log(`⚠️ مسبار البحث «${q}» فشل: ${String(err?.message || err).slice(0, 120)}`);
          continue;
        }
        // ٢) صلة النتايج: كل نتيجة بنقيس نصها هي (الاسم + المحتوى + السطر)
        // — الكلمة زي ما المستخدم كتبها موجودة فيه ولا لأ. مفيش أي نص من
        // الملفات في اللوج: أعداد بس، لأن اللوج ده عام.
        const norm = normalizeAr(q);
        const has = (txt) => String(normalizeAr(txt || '')).includes(norm);
        let rows = [];
        let lineHits = 0;
        try {
          const full = await smartSearch(store, q, { limit: 1000, answerLimit: 8, filters: scope ? { chat_id: scope } : {} });
          rows = (full.items || []).slice(0, 8);
          lineHits = store.corpus && full.tokens ? store.corpus.search(full.tokens, { limit: 8, weights: full.weights }).length : 0;
        } catch { rows = []; }
        const inName = rows.filter((it) => has(it.title || it.clean_title)).length;
        const inText = rows.filter((it) => has([it.title, it.clean_title, it.search_text, it.chunk_text, it.snippet, it.line].filter(Boolean).join(' \n '))).length;
        log(`🔎 «${q}» · ${felt} مللي · ${total === null ? '؟' : total} نتيجة · من أول ${rows.length}: الاسم فيه الكلمة ${inName} · النص فيه الكلمة ${inText} · سطور ${lineHits} · ملف ${fileBody ? `${Math.round(fileBody.length / 1024)} كيلو` : 'مفيش'}`);
        // ملف النتايج نفسه (اللي المستخدم بيقراه): الكلمة ظهرت فيه كام مرة.
        // صفر مع نتيجة واحدة معناه إن الرد مش جاي من مطابقة الكلمة.
        const esc = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        for (const t of steps) log(`   ${t}`);
        // ⚠️ نص الرد زي ما المستخدم بيشوفه بالظبط — الرسالة اللي في الشات فيها
        // عدد النتايج أو «مفيش نتيجة»، ومفيش فيها أسماء ملفات. أول ٢٠٠ حرف.
        const said = chat.join(' ⏐ ').replace(/\s+/g, ' ').trim().slice(0, 200);
        log(`   الرد: «${said || 'مفيش رسالة'}»`);
        // تشخيص المسار: كام مرشح بيرجع من كل طبقة (أعداد بس). صفر هنا معناه
        // إن المشكلة في الداتابيز نفسها مش في الترتيب.
        try {
          const toks = String(q).split(/\s+/).filter(Boolean);
          const flt = scope ? { chat_id: scope } : {};
          const cAll = (await store.searchCandidates({ tokens: toks, mode: 'all', filters: flt, limit: 50 })).length;
          const cAny = (await store.searchCandidates({ tokens: toks, mode: 'any', filters: flt, limit: 50 })).length;
          const cChunk = (await store.searchChunks({ tokens: toks, mode: 'all', limit: 50, chat_id: scope || null })).length;
          const sample = (await store.searchCandidates({ tokens: toks, mode: 'any', filters: flt, limit: 1 }))[0] || null;
          const st = sample ? String(sample.search_text || '').length : 0;
          const tt = sample ? String(sample.clean_title || sample.title || '').length : 0;
          const rec = (await store.recent(1, flt)).length;
          log(`   المسار: مرشحين كل الكلمات ${cAll} · أي كلمة ${cAny} · مقاطع ${cChunk} · أحدث ملف ${rec} · طول search_text ${st} · طول الاسم ${tt}`);
          if (rawDb) {
            try {
              const w = (toksOf(q)[0] || '');
              const one2 = (sql, ...args) => { try { const r = rawDb.prepare(sql).get(...args); return Number(Object.values(r || {})[0] || 0); } catch { return -1; } };
              const mNo = one2('SELECT count(*) AS n FROM items_fts JOIN items i ON i.id=items_fts.rowid WHERE items_fts MATCH ?', `${w}*`);
              const mSc = scope ? one2('SELECT count(*) AS n FROM items_fts JOIN items i ON i.id=items_fts.rowid WHERE items_fts MATCH ? AND i.chat_id = ?', `${w}*`, scope) : -1;
              const lk = one2("SELECT count(*) AS n FROM items i WHERE i.search_text LIKE ? ESCAPE '\\'", `%${w}%`);
              const inSc = scope ? one2('SELECT count(*) AS n FROM items i WHERE i.chat_id = ?', scope) : -1;
              const ty = rawDb.prepare('SELECT typeof(chat_id) AS t, chat_id AS v FROM items LIMIT 1').get();
              log(`   SQL «${w}»: MATCH ${mNo} · MATCH+قناة ${mSc} · LIKE ${lk} · صفوف القناة ${inSc} · نوع ${ty.t} · قيمة ${ty.v} · القناة ${scope}`);
              // ⚠️ الفرق بين «الكلمة في المقاطع» و«الكلمة في الفهرس» هو اللي بيفرّق
              // بين عطل فهرس (مقاطع كتير وMATCH صفر) وعمق حقيقي (صفر في الاتنين).
              // و«أقصى موضع» بيقول الكلمة جوه ملفها على أنهي حرف، فالرقم يوصف
              // الملف مش تخميني.
              const cHit = one2("SELECT count(*) AS n FROM chunks WHERE search_text LIKE ? ESCAPE '\\'", `%${w}%`);
              const cMatch = one2('SELECT count(*) AS n FROM chunks_fts WHERE chunks_fts MATCH ?', `${w}*`);
              const iHit = one2("SELECT count(*) AS n FROM items WHERE text_excerpt LIKE ? ESCAPE '\\'", `%${w}%`);
              const depth = one2("SELECT COALESCE(MAX(instr(text_excerpt, ?)),0) AS n FROM items WHERE text_excerpt LIKE ? ESCAPE '\\'", w, `%${w}%`);
              const trg = one2("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'chunks_fts%'");
              log(`   تغطية «${w}»: مقاطع فيها الكلمة ${cHit} · مقاطع الفهرس بتلاقيها ${cMatch} · ملفات نصها فيه الكلمة ${iHit} · أقصى موضع جوه الملف ${depth} · ترجيرات ${trg}`);
            } catch (err) { log(`   SQL: فشل — ${String(err?.message || err).slice(0, 120)}`); }
          }
        } catch (err) {
          log(`   المسار: التشخيص فشل — ${String(err?.message || err).slice(0, 100)}`);
        }
        const inFile = fileBody ? (String(normalizeAr(fileBody)).match(new RegExp(esc, 'g')) || []).length : 0;
        log(`   ملف النتايج: الكلمة فيه ${inFile} مرة · قطع مفتوحة ${corpus.stats().segments}`);
      }
      // رجّع إشعارات التقدّم للمستخدم بعد المسبار.
      corpus.setBeforeIndex((chatId) => ensureIndexes({ chatId: Number(chatId) || 0 }));
    } catch (err) {
      log(`⚠️ فحص البحث فشل: ${String(err?.message || err).slice(0, 200)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
    process.exit(0);
  }

  // الملفات الصغيرة (نصها ≤ سقف المقتطف): نصها الكامل محفوظ في الداتابيز
  // أصلاً، فبندخّلها الكوربس من غير تنزيل. ده بيوفّر جيجابايتات من إعادة القراية.
  async function seedSmall(limit = 400) {
    try {
      const rows = await store.smallCorpusItems(limit, scope || null);
      let n = 0;
      for (const r of rows) {
        const saved = await corpus.addSharded(r.uid, r.text_excerpt, {
          title: r.clean_title || r.title, ext: r.ext, lines: r.lines,
        });
        if (saved.added) { await store.markCorpus(r.uid); n += 1; }
      }
      if (n) log(`📥 ${n} ملف صغير دخل الكوربس من غير تنزيل`);
      return n;
    } catch (err) {
      log(`⚠️ تعبئة الصغيرة فشلت: ${String(err?.message || err).slice(0, 100)}`);
      return 0;
    }
  }
  // اللي كان اترجع للطابور وهو نصه كامل أصلاً: مش محتاج تنزيل، بنرجّعه خلص
  if (scope) try {
    const freed = await store.unqueueSmallForCorpus(scope || null);
    if (freed) log(`⏭️ ${freed} ملف كان هيتنزّل تاني وهو نصه كامل عندنا — رجع خلص`);
  } catch { /* مش قاتل */ }
  if (scope) await seedSmall(600);
  else log('⛔ مفيش نطاق متثبت — مش هفهرس أي قناة لحد ما القناة تتثبت');

  // الملفات اللي اتستخرجت والنص الكامل بتاعها مش محفوظ: بترجع للطابور شوية
  // بشوية كل تشغيل، لحد ما الكوربس يبقى فيه نص كل حاجة.
  if (scope) try {
    const need = await store.needCorpus(40, scope || null);
    if (need.length) {
      const n = await store.requeueCorpus(need.map((r) => r.uid));
      log(`♻️ ${n} ملف نصه الكامل مش محفوظ — رجع للطابور عشان يتقرا تاني`);
    }
  } catch (err) { log(`⚠️ مراجعة الكوربس فشلت: ${String(err?.message || err).slice(0, 100)}`); }

  // سجل التشغيل ده على فرع الحالة: الحارس برّه يقفل التشغيل اللي البوت
  // نفسه سجّله بس — مش أي تشغيل تاني (تشخيص قراية-فقط مثلاً) يلاقيه قايم.
  try {
    if (process.env.GITHUB_RUN_ID) {
      writeFileSync(join(STATE_DIR, 'botrun.txt'), `${process.env.GITHUB_RUN_ID}\n${new Date().toISOString()}\n`);
      git(['add', '-f', 'botrun.txt'], STATE_DIR);
    }
  } catch { /* مش قاتل */ }

  // الحفظ: القطعة الحالية بتتقفل وتترفع الأول، وبعدين الداتابيز
  async function saveAll() {
    // قفل القطعة بيرفعها على الريلز. الرفع نداء شبكة، والنداء من غير سقف
    // وقت بيعلّق للأبد: البوت كله بيقف مستني سوكيت ما بيردّش، ووقت المعالج
    // بيفضل صفر. ده اللي كان بيوقف التشغيل نص ساعة وهو بيكتب نبضات.
    const closeMs = Number(process.env.CLOSE_TIMEOUT_MS || 240000);
    try {
      let timer = null;
      const cap = new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error(`قفل القطعة عدّى ${Math.round(closeMs / 1000)} ث`)), closeMs);
        if (timer.unref) timer.unref();
      });
      try { await Promise.race([corpus.close(), cap]); } finally { if (timer) clearTimeout(timer); }
    } catch (err) { log(`⚠️ قفل القطعة فشل: ${String(err?.message || err).slice(0, 100)}`); }
    return saveState(snapshotDb(store, DB_PATH));
  }

  // عمر النبضة اللي فاتت بنقراه **قبل** أي كتابة، عشان نعرف نفرّق بين تسليم
  // سلسلة عادي (ثواني) ووقفة حقيقية (دقايق).
  let prevBeat = 0;
  try { prevBeat = Number(await store.getSetting('heartbeat')) || 0; } catch { /* أول تشغيل */ }

  // نبضة أول ما نقوم، قبل أي كلام مع تيليجرام: لو تيليجرام علّق، الحارس
  // الخارجي لازم يعرف إن التشغيل ده حي، مش يفتكره ميت ويبعت واحد تاني.
  try {
    await store.setSetting('heartbeat', String(Math.floor(Date.now() / 1000)));
    await saveAll();
  } catch { /* مش مشكلة، النبضة اللي تحت هتغطي */ }

  // منيو الأوامر بتتظبط في الشغلانة الأساسية بس. الشرائح ما بتلمسش تيليجرام
  // خالص: 20 شريحة × setMyCommands = حظر على التوكن كله، والبوت يبقى أصم
  // ومحدش يعرف ليه. (اللي حصل فعلاً: retry after 3278 ثانية)
  // وكمان مش بنعملها غير مرة كل 6 ساعات: كل تشغيل بيعيدها كان بياكل من
  // نفس الميزانية اللي السحب عايش منها.
  let menu = { menu: null, button: null };
  if (SLICE) {
    log('منيو الأوامر: اتخطت — الشريحة ما بتكلمش تيليجرام');
  } else {
    const menuOkAt = Number(await store.getSetting('menu_ok_at')) || 0;
    if (Math.floor(Date.now() / 1000) - menuOkAt < 6 * 3600) {
      log('منيو الأوامر: متظبطة قبل كده، مش هعملها تاني دلوقتي');
    } else {
      menu = await installCommands();
      if (menu.menu && menu.button) {
        try { await store.setSetting('menu_ok_at', String(Math.floor(Date.now() / 1000))); } catch { /* مش قاتل */ }
      }
      log(`منيو الأوامر: ${menu.menu ? 'اتظبطت' : 'فشلت'} · الزرار: ${menu.button ? 'اتظبط' : 'فشل'}`);
    }
  }

  // ── عيّنة النص: كام حرف بيرجع من كل جيجا مصدر ──
  // ده اللي بيقول إذا كانت الـ 262 جيجا نص حقيقي ولا صور ممسوحة. أرقام بس.
  try {
    const cs = await store.charStats(scope, 10);
    const mb = (b) => Math.round(Number(b || 0) / 1048576);
    const rate = (bytes, chars) => {
      const gb = Number(bytes || 0) / 1073741824;
      return gb > 0 ? Math.round(Number(chars || 0) / gb) : 0;
    };
    log(`نص/جيجا: ${cs.byExt.map((r) => `${r.ext} ${rate(r.bytes, r.chars)}`).join(' · ')}`);
    const tb = cs.byExt.reduce((a, r) => a + Number(r.bytes || 0), 0);
    const tc = cs.byExt.reduce((a, r) => a + Number(r.chars || 0), 0);
    const tn = cs.byExt.reduce((a, r) => a + Number(r.n || 0), 0);
    log(`إجمالي النص: ${tn} ملف · ${mb(tb)} ميجا مصدر · ${tc} حرف · ${rate(tb, tc)} حرف/جيجا`);
    log(`عينة كبار: ${cs.top.map((r) => `${r.uid} ${mb(r.size)}ميجا ${r.chars}حرف`).join(' · ')}`);
    const rq = await store.realQueue(scope);
    // الأرقام مفصولة بالنيات: مقروء بالكامل / متسجل بالأسماء بس / لسه ما
    // اتلمسش. خلطهم كان بيخلّي "الطابور خلص" تبدو صح وهي مش صح.
    let archLeft = { n: 0, bytes: 0 };
    try { archLeft = await store.archivePending(ARCHIVE_EXT, scope); } catch { /* مش قاتل */ }
    log(`قراية كاملة: ${rq.readFull.n} ملف (${mb(rq.readFull.bytes)} ميجا) · متسجل بالأسماء: ${rq.listed.n} ملف (${mb(rq.listed.bytes)} ميجا) · لسه ما اتلمسش: ${rq.pending.n} ملف (${mb(rq.pending.bytes)} ميجا) · متخطى: ${rq.skipped.n} ملف`);
    log(`مرحلة الأسماء: أرشيف لسه ما اتسجلش ${archLeft.n} ملف (${mb(archLeft.bytes)} ميجا)`);
    log(`نص بره الكوربس: ${rq.textNotInCorpus.n} ملف · ${mb(rq.textNotInCorpus.bytes)} ميجا · في الكوربس: ${rq.inCorpus.n} ملف · ${mb(rq.inCorpus.bytes)} ميجا`);
    try {
      const qa = await store.queueAge(scope);
      const exts = qa.byExt.map((r) => `${r.ext || 'بدون امتداد'} ${r.n} ملف ${mb(r.bytes)}ميجا`).join(' · ');
      log(`طابور بالأعمار: آخر ٧ أيام ${qa.recent.n} ملف ${mb(qa.recent.bytes)} ميجا · أقدم ${qa.older.n} ملف ${mb(qa.older.bytes)} ميجا · أكبر الأنواع: ${exts}`);
      log(`طابور بالنوع: ${(qa.buckets || []).map((b) => `${b.label} ${b.n} ملف ${mb(b.bytes)} ميجا`).join(' · ')}`);
    } catch (err) { log(`طابور بالأعمار فشل: ${String(err?.message || err).slice(0, 80)}`); }
  } catch (err) {
    log(`عيّنة النص فشلت: ${String(err?.message || err).slice(0, 120)}`);
  }

  const seconds = Math.min(LOOP_SECONDS, HARD_CAP_SECONDS);
  const until = Date.now() + seconds * 1000;
  runDeadline = until;
  // الميزانية اللي التشغيل ده أخدها، على فرع الحالة: الحارس برّه بيقفل
  // التشغيل اللي عدّى ميزانيته بمرجح، ومش بيقفل حاجة من غير رقم مسجّل.
  try {
    if (process.env.GITHUB_RUN_ID) {
      writeFileSync(join(STATE_DIR, 'botrun.txt'),
        `${process.env.GITHUB_RUN_ID}\n${new Date().toISOString()}\n${Math.round(seconds)}\n`);
      git(['add', '-f', 'botrun.txt'], STATE_DIR);
    }
  } catch { /* مش قاتل */ }
  log(`هشتغل ${(seconds / 3600).toFixed(1)} ساعة، وبعدها أحفظ وأكمّل.`);
  {
    const gb = (b) => (b / 1073741824).toFixed(1);
    const cacheDir = process.env.TBA_HOST_DIR || '/tmp';
    log(`مساحة الديسك: فاضي ${gb(freeDiskBytes('/tmp'))} جيجا (كاش السيرفر على ${cacheDir})`);
  }

  // حفظ دوري: الـ job ممكن يتقتل في أي لحظة، وأسوأ حاجة نخسرها 15 دقيقة مش 6 ساعات.
  let saving = false;
  let lastSig = '';
  const saveTimer = setInterval(async () => {
    if (saving) return;
    saving = true;
    try {
      const st = await store.stats();
      const off = Number(await store.getSetting('tg_offset')) || 0;
      // مفيش تغيير؟ مش محتاجين كوميت كل دقيقة على الفاضي
      const sig = `${st.total}|${st.done}|${st.failed}|${st.pending}|${st.text.queued}|${st.text.done}|${off}`;
      if (sig === lastSig) return;
      if (await saveAll() !== false) {
        lastSig = sig;
        // بعد ما اتحفظ: التيليجرام يقدر يمسح اللي قبله، مش قبل كده
        rt.setDurableOffset(off);
      }
    } catch (err) {
      log(`حفظ دوري فشل: ${err.message}`);
    } finally {
      saving = false;
    }
  }, SAVE_EVERY_SECONDS * 1000);

  // ── دورة الشغل: تصنيف وبعدين استخراج، كل 30 ثانية ──
  // قبل كده كان التصنيف كل دقيقة والاستخراج كل 90 ثانية، ولو حصل خطأ
  // كان بيتاكل في صمت والبوت يفضل ساكت والملفات "مستني دورها".
  const extractLimit = Number(env.EXTRACT_LIMIT || 50);
  // 6 ملفات في نفس الوقت على الأقل: الكتب صغيرة (PDF/EPUB/ DOCX) وكل ملف
  // بياخد ثواني، والتزامن المنخفض كان بيخلي الطابور يمشي بملفين في المرة.
  // المالك طلب فهرسة أسرع: الفهرسة بتاخد ٣ عمّال. البناء بيمشي على القطع
  // اللي التحميل فتحها بس، فمش بينافسها على التنزيل.
  let extractConcurrency = String(env.CORPUS_BUILD_OPEN_ONLY || '') === '1'
    ? Math.max(1, Number(env.EXTRACT_CONCURRENCY || 3))
    : Math.max(1, Number(env.EXTRACT_CONCURRENCY || 2));
  // ⚠️ حارس الذاكرة: التشغيلات كانت بتموت لما الرام تقرب تخلص (١٢.٧ من ١٥.٧
  // جيجا). القاعدة من المالك: أول ما الذروة تعدّي ١١ جيجا ارجع لعامل واحد
  // على طول من غير سؤال. بنقيس RSS قبل كل لفّة استخراج وننزّل العدد.
  const MEM_LIMIT_MB = Math.max(1024, Number(env.MEM_LIMIT_MB || 11264));
  // ⚠️ الحد الصلب: بعد ما فهرس الكلمات كبر، لازم سقف يوقف التشغيل **بنفسه**
  // قبل ما النظام يقتله في نص كتابة (ده اللي بيسيب فهرس مقطوع). ١٣.٣ من
  // ١٥.٧ جيجا: تحتها بننزّل العامل، وفوقها بنخرج بالحالة اللي اتحفظت.
  const MEM_HARD_MB = Math.max(MEM_LIMIT_MB, Number(env.MEM_HARD_MB || 13312));
  let memPeakMb = 0;
  let memHalt = false;
  let lastPeakLog = 0;
  function guardMemory() {
    const rssMb = Math.round(process.memoryUsage().rss / 1048576);
    if (rssMb > memPeakMb) memPeakMb = rssMb;
    if (rssMb > MEM_LIMIT_MB && extractConcurrency > 1) {
      extractConcurrency = 1;
      log(`🧯 الذاكرة ${rssMb} ميجا عدّت السقف (${MEM_LIMIT_MB}) — نزّلت الاستخراج لعامل واحد · الذروة ${memPeakMb}`);
    }
    if (!memHalt && rssMb > MEM_HARD_MB) {
      memHalt = true;
      log(`🛑 الذاكرة ${rssMb} ميجا عدّت الحد الصلب (${MEM_HARD_MB}) — بوقف الشغل الجديد وبخرج بنفسي بدل ما اتقتل في نص كتابة · الذروة ${memPeakMb}`);
    }
    if (Date.now() - lastPeakLog > 10 * 60 * 1000) {
      lastPeakLog = Date.now();
      log(`🧠 الذروة: ${memPeakMb} ميجا · السقف اللين ${MEM_LIMIT_MB} · الصلب ${MEM_HARD_MB}`);
    }
    return rssMb;
  }
  const cycleEvery = Number(env.WORK_CYCLE_SECONDS || 30) * 1000;
  let cycling = false;
  let slicesLogged = false;
  let ocrSwept = false;
  let slicesCache = { at: 0, on: false };
  // فيه شرائح شغالة دلوقتي؟ (فرع state-slice-* موجود) — بنسأل كل 5 دقايق
  async function slicesActive() {
    if (Date.now() - slicesCache.at < 5 * 60 * 1000) return slicesCache.on;
    let on = false;
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/branches?per_page=100`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
      const list = await res.json();
      const names = (Array.isArray(list) ? list : [])
        .map((b) => b.name)
        .filter((n) => /^state-slice-/.test(n))
        .slice(0, 25);
      // وجود الفرع مش دليل إن الشريحة شغالة: الشرائح بتسيب فروعها وراها،
      // والبوابة كانت بتفضل مقفولة بعد ما كل الشرائح تموت (استخراج الشغلانة
      // الأساسية واقف للأبد). بنسأل عن عمر آخر كوميت على الفرع.
      for (const n of names) {
        try {
          const r2 = await fetch(`https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(n)}&per_page=1`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
          });
          const c = await r2.json();
          const when = Date.parse(c?.[0]?.commit?.committer?.date || 0);
          if (when && Date.now() - when < 8 * 60 * 1000) { on = true; break; }
        } catch { /* الفرع ده ما نعرفش — بنكمّل */ }
      }
    } catch { on = slicesCache.on; }
    slicesCache = { at: Date.now(), on };
    return on;
  }

  // وقت ترقية قارئ الأرشيف: كل أرشيف آخر معالجة ليه قبل الوقت ده بيتقرا تاني
  // بالكود الجديد اللي بيقرا كل مدخل. بيتحدد مرة واحدة في أول لفة وبعد كده
  // ثابت — عشان الأرشيف اللي اتعاد استخراجه ما يفضلش يرجع الطابور للأبد.
  let archCutover = 0;
  // وقت تصليح كتابة نص الأرشيف المتداخل على الديسك. أي أرشيف كبير اتقرا قبل
  // الوقت ده وطلع نصه شبه فاضي بيرجع الطابور مرة واحدة يتقري تاني. بالثواني
  // زي عمود updated_at، مش بالمللي.
  const THIN_CUTOFF = Math.floor(Date.parse('2026-12-09T12:35:00Z') / 1000);
  // مرة واحدة في التشغيل: نرجّع الأرشيفات اللي اتقصت عند سقف النص
  let uncapDone = false;

  // آخر لحظة اشتغل فيها شغل حقيقي. بيتستخدم عشان التشغيل يسيب الدور لغيره
  // بدل ما يقعد ساعات في لوب فاضي — التشغيل الفاضي بيمنع أي تشغيل تاني من
  // إنه يبدأ (المجموعة واحدة)، فالتشغيل اللي مستني بيفضل مستني للأبد.
  let lastWorkAt = Date.now();

  async function workCycle() {
    if (cycling) return;
    cycling = true;
    const cycleStart = Date.now();
    try {
      // مفيش نطاق = مفيش فهرسة خالص. البوت ما بيفهرسش قنوات تانية بالغلط.
      if (!String((await store.getSetting('scope_chat')) || '').trim()) {
        cycling = false;
        return;
      }
      if (!uncapDone) {
        uncapDone = true;
        try {
          const n = await store.requeueTruncated?.();
          if (n) log(`✂️ ${n} أرشيف كان مقصوص عند السقف رجع الطابور (قراية كاملة على الديسك)`);
        } catch { /* مش قاتل */ }
      }
      // مرة واحدة: الكتب اللي اتقصت عند 250 مليون حرف بتتقرا تاني كاملة
      try {
        if (!(await store.getSetting('uncap_full_done'))) {
          const n = await store.requeueCapped?.();
          await store.setSetting('uncap_full_done', '1');
          if (n) log(`✂️ ${n} كتاب كان مقصوص عند سقف الـ250 مليون — رجع يتقرا كامل`);
        }
      } catch { /* مش قاتل */ }
      // أرشيف كبير طلع منه نص شبه فاضي (نص الأرشيف المتداخل كان بيتعد وبيضيع):
      // بيرجع الطابور بالمسار اللي بيكتب كل النص على الديسك. دفعة صغيرة كل لفة.
      try {
        const r = await store.requeueThinText?.(THIN_CUTOFF, Number(env.THIN_REQUEUE_LIMIT || 6));
        if (r?.n) log(`🔎 ${r.n} أرشيف كبير نصه شبه فاضي رجع الطابور (نص الأرشيف المتداخل): ${(r.uids || []).join(' ')}`);
      } catch { /* مش قاتل */ }
      // مرة واحدة: مجموعات كان نوعها في الاسم غلط بترجع الطابور بالنوع الحقيقي
      try {
        if (!(await store.getSetting('sniff_requeue_done'))) {
          const n = await store.requeueArchiveFormatErrors?.();
          await store.setSetting('sniff_requeue_done', '1');
          if (n) log(`🩹 ${n} مجموعة كان نوعها غلط في الاسم رجعت الطابور`);
        }
      } catch { /* مش قاتل */ }
      if (!archCutover) {
        try {
          archCutover = Number((await store.getSetting('arch_v2_cutover')) || 0) || cycleStart;
          await store.setSetting('arch_v2_cutover', String(archCutover));
        } catch { archCutover = cycleStart; }
      }
      // الزرار بيرفع طلب؛ بنستجيب له في أقرب لفة، والباقي مرة كل 5 دقايق
      let indexReq = null;
      try {
        const asked = Number((await store.getSetting('index_requested')) || 0);
        const served = Number((await store.getSetting('index_served')) || 0);
        if (asked > served) {
          indexReq = {
            at: Date.now(),
            before: await store.lineTotal(scope).catch(() => null),
            // إيه اللي في القناة ولسه ما اتقراش لحظة الضغط. ده اللي بيتقال
            // للمستخدم، مش الفرق في عدّاد خلال دورة واحدة.
            pending: (await store.unreadForIndex(500, scope).catch(() => [])).length,
          };
          // الزرار بيمسح نافذة واسعة (لورا وقدام): أي ملف البوت ما شافهوش بيتلقط
          await recoverNow('زرار الفهرسة', true);
          await store.setSetting('index_served', String(asked));
        } else if (Date.now() - lastRecover > 5 * 60 * 1000) {
          await recoverNow();
        }
      } catch { /* الاسترجاع مش قاتل */ }
      // شغلانة OCR: بترجّع الأرشيفات المعلّمة للطابور كل دورة، عشان تلاقي شغل
      // بدل ما تستنى الطابور العادي يفضى.
      if (false && WORK_KIND === 'ocr') {
        try {
          if (!ocrSwept) {
            ocrSwept = true;
            const swept = await store.markOcrSweep(scope);
            if (swept) log(`🔎 OCR: ${swept} أرشيف قديم اتعلّم (نصه شبه فاضي)`);
          }
          const pend = await store.ocrPending(60, scope);
          if (pend.length) {
            await store.setSetting('ocr_mode', '1');
            await store.requeueCorpus(pend);
          }
        } catch { /* مش قاتل */ }
      }
      // التصنيف شغل محلي بحت: بنفضّي الطابور كله في لفة واحدة. السقف القديم
      // (8 ملفات في الدقيقة، جوه الكود نفسه) هو اللي كان بيخلي كل حاجة "مستني دورها".
      const deadline = Date.now() + Number(env.CLASSIFY_BUDGET_SECONDS || 25) * 1000;
      let total = 0;
      for (;;) {
        const tick = await app.handleTick();
        const n = (tick && tick.processed) || 0;
        total += n;
        if (!n) break;
        if (tick.state === 'error') { log('تصنيف: وقف على خطأ'); break; }
        if (Date.now() > deadline) { log(`تصنيف: وقفنا على ${total} — الباقي اللفة الجاية`); break; }
      }
      if (total) log(`تصنيف: خلّص ${total} ملف`);
      // ⚠️ لما يكون فيه شرائح شغالة، الشغلانة الأساسية ما بتستخرجش: هي بتسحب
      // وترد وتمسك الحالة بس. من غير كده الشغلانة الأساسية والشرائح بيعملوا
      // نفس الملفات مرتين، والقياس بيبقى مخلوط.
      const slicesOn = !SLICE && await slicesActive();
      if (slicesOn && !slicesLogged) { log('⏸ استخراج الشغلانة الأساسية واقف: الشرائح شغالة'); slicesLogged = true; }
      if (!slicesOn && slicesLogged) { log('▶️ استخراج الشغلانة الأساسية رجع'); slicesLogged = false; }
      // ⚠️ لو الطابور فاضي (مفيش مستني ولا شغال) وفيه ملفات نصها لسه مستني
      // استخراج وحالتها 'done' من نسخة قديمة، بنرجّعها بدل ما البوت يقعد
      // ساكت لحد آخر التشغيل. من غير ده الطابور بيفضى والبوت بيفضل واقف.
      if (!slicesOn) {
        try {
          const st0 = await store.stats();
          if (!st0.pending && !st0.working && store.requeueStranded) {
            const n = await store.requeueStranded(60);
            if (n) log(`♻️ ${n} ملف كان مركون بحالة خلص ونصه لسه مستني — رجع الطابور`);
          }
        } catch { /* مش قاتل */ }
      }
      // ⚠️ الملفات اللي اتعلّمت فاشلة بعدّاد اللفات بترجع الطابور مرة واحدة في
      // التشغيل: السبب اللي اتكتب («تجاوز حد اللفات») مش عطل في الملف، ده عدّاد
      // التصنيف بيزيد على ملف مستني دوره في الاستخراج.
      if (!slicesOn && !revivedTicks && store.reviveTickFailed) {
        revivedTicks = true;
        try {
          const n = await store.reviveTickFailed(500);
          if (n) log(`♻️ ${n} ملف كان متعلّم فاشل بعدّاد اللفات — رجع الطابور`);
        } catch { /* مش قاتل */ }
      }
      const exDeadline = Date.now() + Number(env.EXTRACT_BUDGET_SECONDS || 240) * 1000;
      let exTotal = 0;
      for (;;) {
        if (slicesOn) break;
        if (pauseIndex) break;
        // السقف هنا كمان: ما نبدأش ملف جديد بعد آخر اللحظات، عشان التشغيل
        // يقف في وقته ويبعت اللي بعده بدل ما يتقتل في نص الشغل.
        // الحد الصلب: بنخرج من عند نقطة آمنة (بين الملفات) والحالة محفوظة،
        // بدل ما النظام يقتل العملية في نص كتابة.
        if (memHalt) {
          log(`🛑 خروج عند الحد الصلب للذاكرة (الذروة ${memPeakMb} ميجا) — الشغل الجديد وقف، والحالة اللي اتحفظت سليمة`);
          process.exit(0);
        }
        guardMemory();
        const done = await extractionPass(extractLimit, extractConcurrency, { deadline: until });
        exTotal += done;
        if (!done) break;
        if (Date.now() > exDeadline) { log(`استخراج: وقفنا على ${exTotal} — الباقي اللفة الجاية`); break; }
      }
      if (exTotal) { lastWorkAt = Date.now(); log(`استخراج: خلّص ${exTotal} ملف`); }
      // ── المرحلة التانية: تغطية كل مدخلات الأرشيف ──
      // بتشتغل بس لما الطابور العادي يفضى، فالسرعة العادية ما بتتأثرش.
      if (!indexReq && !pauseIndex && WORK_KIND !== 'ocr') {
        try {
          const left = [];
          // الأرشيف اللي اتقري منه جزء بس (زي 1/2826 و200/12747) بيرجع الطابور
          // على طول، مش مستني الطابور يفضى — ده نص المكتبة نفسه.
          // مرتين في اللفة عشان ما نزحمش الشبكة، والقص عند وقت الترقية عشان
          // اللي اتعاد ما يرجعش تاني.
          if (archCutover) {
            const arch = await store.archiveLeftovers(2, scope, archCutover);
            if (arch.length) {
              const n = await store.requeueCorpus(arch, { coverage: true });
              if (n) log(`📦 أرشيف ناقص: ${n} رجع الطابور (قراءة كاملة بالكود الجديد)`);
            }
          }
          if (false) {
            // ── مرحلة الـ OCR: متوقفة بأمر صاحب البوت (نص بس، من غير OCR) ──
            if (false && !left.length) {
              const ocr = await store.ocrPending(10, scope);
              if (ocr.length) {
                await store.setSetting('ocr_mode', '1');
                const n = await store.requeueCorpus(ocr);
                if (n) log(`🔎 OCR: ${n} أرشيف ممسوح رجع الطابور`);
              } else if (String((await store.getSetting('ocr_mode')) || '') === '1') {
                await store.setSetting('ocr_mode', '0');
                log('🔎 OCR: خلص — رجعنا للوضع العادي');
              }
            }
          }
        } catch { /* المرحلة مش قاتلة */ }
      }
      // ── المرحلة التالتة: تعبئة خريطة «قطعة ← ملفات» ──
      // بتشتغل بس لما مفيش شغل تاني: مفيش بحث في آخر ٥ دقايق، ومفيش استخراج،
      // ومفيش فهرسة مطلوبة. الأكبر الأول (كتاب كبير = استعلامات أكتر)، وسقف
      // يومي ٤٠ جيجا — مش بتزاحم البحث ولا القراية.
      if (!indexReq && !pauseIndex && !SLICE && WORK_KIND !== 'ocr' && !memHalt
        && (Date.now() - lastWorkAt > 5 * 60 * 1000) && corpus.fillPieceNames) {
        try {
          const today = new Date().toISOString().slice(0, 10);
          let spent = { day: today, mb: 0 };
          try {
            const raw = await store.getSetting('name_fill_spend');
            const p = raw ? JSON.parse(raw) : null;
            if (p && p.day === today) spent = p;
          } catch { /* ابدأ من الصفر */ }
          // ⚠️ دمج العدّاد وحفظه بيحصل حتى لو ميزانية اليوم خلصت: من غير كده
          // عدّ الاستعلامات كان بيضيع في كل تشغيل بعد ما السقف يتستهلك،
          // والتعبئة اللي بعده تبدأ من غير أولوية.
          try {
            const now = corpus.pieceHits ? corpus.pieceHits() : new Map();
            for (const [n, c] of now) pieceHits[n] = (Number(pieceHits[n]) || 0) + Number(c || 0);
            const top = Object.entries(pieceHits).sort((a, b) => b[1] - a[1]).slice(0, 3000);
            pieceHits = Object.fromEntries(top);
            if (Date.now() - hitsSavedAt > 10 * 60 * 1000) {
              hitsSavedAt = Date.now();
              await store.setSetting('piece_hits', JSON.stringify(pieceHits));
            }
          } catch { /* العدّ مش قاتل */ }
          const leftMb = Math.max(0, NAME_FILL_DAILY_MB - (Number(spent.mb) || 0));
          if (leftMb > 0) {
            const priority = Object.entries(pieceHits).sort((a, b) => b[1] - a[1]).map(([n]) => Number(n));
            const r = await corpus.fillPieceNames({
              priority,
              hasName: (n) => namedPieces.has(Number(n)),
              // القطع الصغيرة كتير: السقف بالوقت والبايتات، مش بعدد ثابت صغير.
              maxPieces: Math.max(1, Math.min(600, Math.round(leftMb / 20))),
              maxBytes: leftMb * 1048576,
              parallel: 2,
              deadline: Date.now() + 4 * 60 * 1000,
            });
            const usedMb = Math.round((Number(r.bytes) || 0) / 1048576);
            if (usedMb > 0) {
              spent.mb = (Number(spent.mb) || 0) + usedMb;
              try { await store.setSetting('name_fill_spend', JSON.stringify(spent)); } catch { /* مش قاتل */ }
            }
            if (r.filled) {
              const total = (manifest || []).length;
              log(`🏷️ تعبئة الأسماء: ${r.filled} قطعة · ${usedMb} ميجا · بلا اسم ${Math.max(0, total - namedPieces.size)} من ${total} · استهلاك اليوم ${Math.round(spent.mb)} من ${NAME_FILL_DAILY_MB} ميجا`);
            }
          }
        } catch (err) {
          log(`⚠️ تعبئة الأسماء وقفت: ${String(err?.message || err).slice(0, 120)}`);
        }
      }
      // الشريحة بتكتب اللي خلصه في ملف على فرعها، والكاتب بيدمجه بعدين
      if (SLICE) {
        try {
          const since = Math.floor(cycleStart / 1000) - 5;
          const rows = await store.doneSince(scope, since);
          if (rows.length) {
            const f = join(STATE_DIR, `done-${branch}.jsonl`);
            const seen = new Set();
            if (existsSync(f)) {
              for (const line of readFileSync(f, 'utf8').split('\n')) {
                if (!line.trim()) continue;
                try { seen.add(JSON.parse(line).uid); } catch { /* سطر قديم وحش */ }
              }
            }
            const add = rows.filter((r) => !seen.has(r.uid)).map((r) => JSON.stringify(r)).join('\n');
            if (add) appendFileSync(f, `${add}\n`);
          }
        } catch (err) { log(`شريحة: تسجيل اللي خلص فشل — ${String(err?.message || err).slice(0, 100)}`); }
      }
      // الزرار: بنرد على القناة بالنتيجة نفسها (كام ملف، كام سطر، كام ثانية)
      if (indexReq) {
        try {
          const after = await store.lineTotal(scope).catch(() => null);
          const secs = ((Date.now() - indexReq.at) / 1000).toFixed(1);
          const df = after && indexReq.before ? Math.max(0, after.files - indexReq.before.files) : 0;
          const dl = after && indexReq.before ? Math.max(0, after.lines - indexReq.before.lines) : 0;
          const left = Number(indexReq.pending || 0);
          // الرد بيوصف اللي اتلقى فعلًا لحظة الضغط، مش فرق عدّاد دورة واحدة.
          const text = left
            ? `🧾 كان فيه ${left} ملف لسه ما اتفهرسش · خلص منهم ${df} في ${secs} ثانية · الباقي بيكمّل في الخلفية.`
            : (df || dl
              ? `✅ فهرست ${df} ملف · ${dl} سطر · في ${secs} ثانية.`
              : `✅ مفيش جديد يتفهرس · ${secs} ثانية. كل ملفات القناة متقرّية.`);
          await messenger.sendText(scope, text);
          log(`زرار: ${text}`);
        } catch (err) { log(`زرار: الرد فشل — ${String(err?.message || err).slice(0, 100)}`); }
      }
    } catch (err) {
      log(`دورة الشغل فشلت: ${String(err?.message || err).slice(0, 200)}`);
    } finally {
      cycling = false;
    }
  }

  // سطر تقدّم للمالك: أرقام بس. كل ساعتين ولسه في طابور كبير، ولما الطابور
  // يصغر: كل 12 ساعة. أول واحد بيطلع أول ما الرقم يزيد فعلاً.
  // رسايل التقدّم التلقائية متوقفة: المالك مش عايز أي رسالة منه غير لما
  // البحث يرجّع سطر من جوّه ملف. الأرقام بتتسجل في الداتابيز زي ما هي،
  // فمفيش حاجة بتضيع — بس مفيش رسالة بتتبعت.
  // (PROGRESS_PINGS=on بيرجّعها لو احتجناها تاني.)
  const progressTick = async () => {
    if (String(process.env.PROGRESS_PINGS || 'off').toLowerCase() !== 'on') {
      try {
        const total = await store.lineTotal(scope || null);
        await store.setSetting('progress_lines', String(total.lines));
        await store.setSetting('progress_at', String(Math.floor(Date.now() / 1000)));
      } catch { /* الأرقام مش قاتلة */ }
      return;
    }
    try {
      const owner = await store.getSetting('owner_id');
      if (!owner) return;
      const nowS = Math.floor(Date.now() / 1000);
      const lastAt = Number(await store.getSetting('progress_at')) || 0;
      const lastLines = Number(await store.getSetting('progress_lines')) || 0;
      const st = await store.stats();
      const queued = Number(st?.text?.queued || 0);
      const every = queued > 50 ? 2 * 3600 : 12 * 3600;
      if (nowS - lastAt < every) return;
      const total = await store.lineTotal(scope || null);
      if (!(Number(total.lines) > lastLines)) return;
      await messenger.sendText(owner, `📊 ${total.lines} سطر من ${total.files} ملف · ${queued} في الطابور`);
      await store.setSetting('progress_at', String(nowS));
      await store.setSetting('progress_lines', String(total.lines));
      log(`تقدّم: اتبعت للمالك (${total.lines} سطر · ${queued} في الطابور)`);
    } catch (err) {
      log(`سطر التقدّم فشل: ${String(err?.message || err).slice(0, 120)}`);
    }
  };

  // تعبئة الكوربس: كل ربع ساعة نرجّع دفعة من الملفات اللي نصها الكامل مش
  // محفوظ، بدل ما نستنى إعادة تشغيل. من غير كده الـ 214 ملف دول كانوا
  // هياخدوا أيام.
  let lastCorpusQueue = 0;
  const corpusTick = async () => {
    const nowS = Math.floor(Date.now() / 1000);
    if (nowS - lastCorpusQueue < 900) return;
    lastCorpusQueue = nowS;
    try {
      const need = await store.needCorpus(60, scope || null);
      const missing = [];
      for (const r of need) {
        // لو النص موجود في الكوربس فعلاً، العلامة بس اللي ضاعت — بنكتبها
        // بدل ما ننزّل الملف كله تاني
        if (corpus.has(r.uid)) { try { await store.markCorpus(r.uid); } catch { /* مش قاتل */ } }
        else missing.push(r);
      }
      if (missing.length) {
        const n = await store.requeueCorpus(missing.map((r) => r.uid));
        if (n) log(`♻️ ${n} ملف رجع للطابور عشان نصه الكامل يتحفظ`);
      }
    } catch { /* مش قاتل */ }
    await seedSmall(400);
    // نص اتجمع من غير ما يتثبت؟ بنقفل القطعة وبنرفعها لو عدّت 20 ميجا
    try { await corpus.flush(20 * 1024 * 1024); } catch { /* الرفع الجاي هياخده */ }
  };

  // نبضة حياة: بتتكتب كل دقيقتين وبتتحفظ، عشان الـ watchdog يعرف البوت حي
  // من غير ما يعتمد على إن فيه شغل بيحصل.
  // سطر قبل كل خطوة في النبضة: الصمت الطويل بعد ملف كبير كان بيبان كإن
  // العملية ماتت من غير سبب. السطر ده بيقول العملية كانت جوه أنهي خطوة
  // بالظبط، ووقت الخطوة بيتكتب لو عدّى 20 ثانية.
  // (بيبدأ بـ "نبضة" عشان حارس التعليق ما يعدّهوش شغل حقيقي.)
  const beatStep = async (name, fn) => {
    const t0 = Date.now();
    log(`نبضة/${name}: بدأ`);
    try { return await fn(); } finally {
      const d = (Date.now() - t0) / 1000;
      if (d >= 20) log(`نبضة/${name}: خلص بعد ${d.toFixed(1)} ث`);
    }
  };

  const beat = async () => {
    try {
      await store.setSetting('heartbeat', String(Math.floor(Date.now() / 1000)));
      await beatStep('حفظ', () => saveAll());
      await beatStep('عد', () => progressTick());
      await beatStep('كوربس', () => corpusTick());
      // دمج شرائح الشغل كل نبضة، مش بس عند البداية: الشغلانة الأساسية هي
      // الكاتب الوحيد، فنتيجة الشغلانات المتوازية بتوصل في دقيقتين
      if (!SLICE) {
        await beatStep('شرائح', async () => { try { await mergeSliceBranches(); } catch { /* مش قاتل */ } });
      }
    } catch (err) {
      log(`نبضة فشلت: ${String(err?.message || err).slice(0, 120)}`);
    }
  };
  await beat();
  setInterval(beat, 120 * 1000);

  // مسبار ذاكرة كل 30 ثانية، بس لما الذاكرة تبقى عالية: الموت الصامت كان
  // بيقع بين سطرين نبضة (دقيقتين)، فالرقم اللي قبل الموت كان بيضيع. السطر
  // ده بيبان وقت الضغط بس، فما بيزحمش اللوج في الحالة العادية.
  setInterval(() => {
    try {
      const rss = process.memoryUsage().rss;
      if (rss >= 3 * 1024 ** 3) {
        log(`ذاكرة عالية: ${memLine(process.memoryUsage(), { free: freemem(), total: totalmem() })}`);
      }
    } catch { /* مش قاتل */ }
  }, 30 * 1000);

  setInterval(workCycle, cycleEvery);
  await reconcileIfDue(rt);
  setInterval(() => reconcileIfDue(rt), 30 * 60 * 1000);
  // كل دقيقتين: نبضة بالطابور، عشان أي وقفة تبان في اللوج بدل ما تكون صامتة
  setInterval(async () => {
    try {
      const st = await store.stats();
      // ── زمن الرد اللي المستخدم بيحسه ──
      // مرة واحدة في التشغيل لما LATENCY_SELFTEST يتظبط. بيمشي على
      // searchAndReply نفسها: نفس سقف قطع الشات ونفس بناء ملف النتائج.
      // الإرسال على messenger وهمي، فمفيش رسالة بتتبعت لحد ومفيش اسم ملف
      // ولا كويري في اللوج (اللوج ده عام). جولة باردة وجولة دافية.
      if (!latencyTested && String(env.LATENCY_SELFTEST || '').trim()) {
        latencyTested = true;
        try {
          await awaitIndexes([ensureIndexes()], { log });
          // الكوربس نفسه لازم يكون اتحمّل: القياس على كوربس نصّه محمّل بيدي
          // رقم سريع وكدّاب — نفس الغلطة اللي مسبار البحث القديم عملها.
          try { await corpusLoading; } catch { /* الفشل بيتقال في اللوج */ }
          const owner = Number(await store.getSetting('owner_id')) || 0;
          // ⚠️ استعلام واحد بجولتين، مش ٣: الاستعلام البارد الواحد خد ٢٩ دقيقة
          // في التشغيل 49131162202 (٦٠ قطعة × ٢٩ ث)، ف٣ استعلامات باردة =
          // ٨٧ دقيقة والتشغيل يخلص قبل ما الدافي يتقاس. المطلوب: بارد واحد،
          // وبعده نفس الاستعلام دافي — الفرق بينهم هو الرقم المفيد.
          // كل رقم بيتكتب على فرع الحالة لحظة ما يتقاس: التشغيل ممكن يخلص
          // في نص القياس والاستعلام البارد لوحده ٢٩ دقيقة.
          const latLines = [];
          const persist = async (r) => {
            // السطر لازم يقول السقف: «جولة null» مش رقم حد يفهمه بعدين.
            const tag = r.capMb ? `سقف ${r.capMb} ميجا` : `جولة ${r.round}`;
            latLines.push(`${tag} · استعلام ${r.i} · ${r.ms} مللي · ${r.total === null ? '؟' : r.total} نتيجة · ${r.bytes} بايت${r.err ? ` · فشل: ${r.err}` : ''}`);
            try {
              writeFileSync(join(STATE_DIR, 'latency.txt'), `${new Date().toISOString()}\n${latLines.join('\n')}\n`);
              git(['add', '-f', 'latency.txt'], STATE_DIR);
            } catch { /* مش قاتل */ }
          };
          // ٥٠٠ مرتين (بارد ثم دافي: إثبات إن القطع بتتستخدم من الديسك)،
          // وبعدين ١٥٠ و٦٤ على نفس الاستعلام (جدول السقف ← الزمن ← النتايج).
          const lat = await measureChatLatency({ store, searchAndReply, chatId: owner, scope, n: 1, caps: [500, 500, 150, 64], log, onResult: persist });
          if (!lat.ok) log(`⏱ زمن الرد: اتوقف — ${lat.reason}`);

        } catch (err) {
          log(`⏱ زمن الرد فشل: ${String(err?.message || err).slice(0, 120)}`);
        }
      }
      // ── اختبار بحث حقيقي على الفهرس اللي اتحمّل ──
      // بيدور بنفس محرك البحث بتاع البوت، وبيسجّل عدد النتايج ومقتطف من أول
      // نتيجة. من غير أي اسم ملف (أسماء كتبه مش بتتحط في اللوج).
      if (!searchSelfTested && String(env.SEARCH_SELFTEST || '').trim()) {
        searchSelfTested = true;
        try {
          const q = String(env.SEARCH_SELFTEST).trim();
          // reltest:N = قياس استرجاع ذاتي: بناخد N ملف من الفهرس، بنكتب أول
          // ٣ كلمات من اسمه ككويري، وبنشوف الملف نفسه طلع رقم كام. أرقام بس
          // في اللوج (مفيش أسماء)، وبنقيس الترتيب القديم والجديد على نفس
          // الاستعلامات عشان الفرق يبقى مقاس مش مظنون.
          // ── ctest:N — استعلام من جوه الكتاب ──
          // reltest بيسأل باسم الملف، والاسم في الكوربس ده ملتبس (وسيط ٦
          // ملفات بنفس أول ٣ كلمات)، فمش بيقيس اللي صاحب البوت بيشتكي منه.
          // هنا الاستعلام جملة من جوه النص نفسه: إجابة واحدة صح ومفيش توأم.
          if (q.startsWith('ctest:')) {
            const n = Math.max(1, Math.min(30, Number(q.split(':')[1]) || 10));
            const rows = (await store.recent(600, scope ? { chat_id: scope } : {}))
              .filter((r) => r.text_status === 'done' && String(r.text_excerpt || '').trim().length > 400);
            const step = Math.max(1, Math.floor(rows.length / n));
            const sample = [];
            for (let i = 0; i < rows.length && sample.length < n; i += step) sample.push(rows[i]);
            const pos = [];
            let mapHitN = 0;
            for (const it of sample) {
              const title = normalizeForSearch(it.clean_title || it.title || '');
              const body = String(it.text_excerpt || '');
              const words = body.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean);
              // جملة ٤ كلمات، أطول كلمة فيها ٥ حروف على الأقل، ومش موجودة في الاسم
              let phrase = '';
              for (let i = 0; i + 4 <= words.length && i < 200; i += 1) {
                const cand = words.slice(i, i + 4);
                if (cand.some((w) => w.length < 5)) continue;
                const ph = cand.join(' ');
                if (title && title.includes(normalizeForSearch(ph))) continue;
                phrase = ph;
                if (cand.some((w) => w.length >= 7)) break;
              }
              if (!phrase) { pos.push(-1); continue; }
              let p3 = -1;
              try {
                const r4 = await smartSearch(store, phrase, { limit: 50, filters: scope ? { chat_id: scope } : {}, rankV2: true });
                const toks4 = r4.tokens || [];
                const c4 = corpusRef && corpusRef.value;
                let map4 = null;
                try {
                  const resolveUids4 = async (pieces) => {
                    if (typeof store.settingsByKeys !== 'function') return [];
                    const rr = await store.settingsByKeys((pieces || []).map((x) => `piece_uids_${x}`));
                    const out = [];
                    for (const r5 of rr || []) for (const u of String(r5.value || '').split(' ')) if (u) out.push(u);
                    return out;
                  };
                  map4 = c4 && c4.mapMatches ? await c4.mapMatches(toks4.length ? toks4 : [phrase], { resolveUids: resolveUids4 }) : null;
                } catch { map4 = null; }
                if (map4 && (map4.uids || []).some((u) => String(u) === String(it.uid))) mapHitN += 1;
                let mapItems4 = [];
                try {
                  const pool4 = (map4 && map4.uids ? map4.uids.map(String) : []).slice(0, 300);
                  const rows4 = typeof store.itemsByUids === 'function' ? await store.itemsByUids(pool4) : [];
                  mapItems4 = (rows4 || []).map((r6) => ({ uid: r6.uid, title: r6.clean_title || r6.title, clean_title: r6.clean_title || r6.title }));
                } catch { mapItems4 = []; }
                const hits4 = c4 && c4.search ? c4.search(toks4.length ? toks4 : [phrase], { limit: 8 }) : [];
                const order4 = orderResults({ phrase, tokens: toks4.length ? toks4 : [phrase], ranked: r4.items || [], map: mapItems4, hits: hits4 }).map((o) => String(o.uid));
                p3 = order4.indexOf(String(it.uid)) + 1;
              } catch { p3 = -1; }
              pos.push(p3);
            }
            const got = pos.filter((x) => x > 0);
            const first = pos.filter((x) => x === 1).length;
            const top3 = pos.filter((x) => x > 0 && x <= 3).length;
            const mean = got.length ? (got.reduce((a, b) => a + b, 0) / got.length).toFixed(1) : '-';
            log(`ctest: ${pos.length} استعلام · جملة من جوه النص`);
            log(`ctest v3: أول واحد صح ${first}/${pos.length} · أول ٣ ${top3} · اتلقى ${got.length} · متوسط الرتبة ${mean}`);
            log(`ctest محتوى: الخريطة عرفت الهدف في ${mapHitN}/${pos.length}`);
          // ── covtest:N — التغطية ولا الترتيب؟ ──
          // نفس الجمل الداخلية بتاعة ctest، بس السؤال مختلف: كلمات الجملة
          // معروفة لفهرس الكلمات أصلاً؟ قطع الهدف مسجّلة عليها؟ والهدف جوه
          // تقاطع الكلمات؟ لو الهدف جوه التقاطع والبحث ما لقاهوش → ترتيب.
          // لو مش جوه التقاطع (أو كلماته مش في الفهرس) → تغطية. أرقام بس.
          } else if (q.startsWith('covtest:')) {
            const n = Math.max(1, Math.min(40, Number(q.split(':')[1]) || 12));
            const all = await store.recent(2000, scope ? { chat_id: scope } : {});
            const done = (all || []).filter((r) => r.text_status === 'done' && String(r.text_excerpt || '').trim().length > 400);
            const step = Math.max(1, Math.floor(done.length / n));
            const sample = [];
            for (let i = 0; i < done.length && sample.length < n; i += step) sample.push(done[i]);
            // خريطة «ملف ← قطعه» من الحالة: مفيش أي تنزيل في القياس ده.
            const piecesByUid = new Map();
            try {
              const pr = store.settingsPrefix ? await store.settingsPrefix('piece_uids_') : [];
              for (const r0 of pr || []) {
                const p0 = Number(String(r0.key || '').replace('piece_uids_', ''));
                if (!Number.isFinite(p0)) continue;
                for (const u of String(r0.value || '').split(' ')) {
                  if (!u) continue;
                  if (!piecesByUid.has(u)) piecesByUid.set(u, new Set());
                  piecesByUid.get(u).add(p0);
                }
              }
            } catch { /* القياس بيكمل بأرقام أقل */ }
            // تغطية المكتبة كلها: كام ملف متقرا نصّه داخل فهرس الكلمات.
            let libDone = 0;
            let libNamed = 0;
            let libIdx = 0;
            for (const r0 of (all || [])) {
              if (r0.text_status !== 'done') continue;
              libDone += 1;
              const ps = piecesByUid.get(String(r0.uid));
              if (!ps || !ps.size) continue;
              libNamed += 1;
              for (const p0 of ps) { if (wiStore && wiStore.has && wiStore.has(p0)) { libIdx += 1; break; } }
            }
            const alt = (t) => (t.startsWith('\u0627\u0644') && t.length > 4 ? [t, t.slice(2)] : [t, `\u0627\u0644${t}`]);
            const piecesOfWord = (w) => {
              for (const v of alt(w)) {
                const s0 = wiStore && wiStore.piecesFor ? wiStore.piecesFor(v) : null;
                if (s0 && s0.size) return s0;
              }
              return null;
            };
            const tally = { noPiece: 0, pieceOut: 0, wordMiss: 0, allWords: 0, onTarget: 0, inInter: 0, found: 0, first: 0, top3: 0 };
            const qms = [];
            const interSizes = [];
            let causeCov = 0;
            let causeRank = 0;
            for (const it of sample) {
              const title = normalizeForSearch(it.clean_title || it.title || '');
              const body = String(it.text_excerpt || '');
              const words = body.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}_]/gu, '')).filter(Boolean);
              let phrase = '';
              for (let i = 0; i + 4 <= words.length && i < 200; i += 1) {
                const cand = words.slice(i, i + 4);
                if (cand.some((w) => w.length < 5)) continue;
                const ph = cand.join(' ');
                if (title && title.includes(normalizeForSearch(ph))) continue;
                phrase = ph;
                if (cand.some((w) => w.length >= 7)) break;
              }
              if (!phrase) continue;
              const toks = normalizeForSearch(phrase).split(' ').filter(Boolean);
              const tps = piecesByUid.get(String(it.uid)) || new Set();
              if (!tps.size) tally.noPiece += 1;
              // ⚠️ الرقم اللي بيفصل «متشافش أصلاً» عن «اتقصّ بالسقف»: قطعة
              // الهدف موجودة في الفهرس (ليها بلوك) ولا لأ. الأول تنزيل،
              // والتاني سقف.
              if (tps.size && ![...tps].some((p0) => wiStore && wiStore.has && wiStore.has(p0))) tally.pieceOut += 1;
              const per = toks.map(piecesOfWord);
              const knownAll = per.every(Boolean);
              if (knownAll) tally.allWords += 1; else tally.wordMiss += 1;
              if (knownAll && per.every((s0) => [...tps].some((p0) => s0.has(p0)))) tally.onTarget += 1;
              let inter = null;
              for (const s0 of per.filter(Boolean)) inter = inter ? new Set([...inter].filter((x) => s0.has(x))) : new Set(s0);
              interSizes.push(inter ? inter.size : 0);
              const inInter = !!(inter && [...tps].some((p0) => inter.has(p0)));
              if (inInter) tally.inInter += 1;
              let p3 = -1;
              const t1 = Date.now();
              try {
                const r4 = await smartSearch(store, phrase, { limit: 50, filters: scope ? { chat_id: scope } : {}, rankV2: true });
                const toks4 = r4.tokens || [];
                const c4 = corpusRef && corpusRef.value;
                let map4 = null;
                try {
                  const resolveUids4 = async (pieces) => {
                    if (typeof store.settingsByKeys !== 'function') return [];
                    const rr = await store.settingsByKeys((pieces || []).map((x) => `piece_uids_${x}`));
                    const out = [];
                    for (const r5 of rr || []) for (const u of String(r5.value || '').split(' ')) if (u) out.push(u);
                    return out;
                  };
                  map4 = c4 && c4.mapMatches ? await c4.mapMatches(toks4.length ? toks4 : [phrase], { resolveUids: resolveUids4 }) : null;
                } catch { map4 = null; }
                let mapItems4 = [];
                try {
                  const pool4 = (map4 && map4.uids ? map4.uids.map(String) : []).slice(0, 300);
                  const rows4 = typeof store.itemsByUids === 'function' ? await store.itemsByUids(pool4) : [];
                  mapItems4 = (rows4 || []).map((r6) => ({ uid: r6.uid, title: r6.clean_title || r6.title, clean_title: r6.clean_title || r6.title }));
                } catch { mapItems4 = []; }
                const hits4 = c4 && c4.search ? c4.search(toks4.length ? toks4 : [phrase], { limit: 8 }) : [];
                const order4 = orderResults({ phrase, tokens: toks4.length ? toks4 : [phrase], ranked: r4.items || [], map: mapItems4, hits: hits4 }).map((o) => String(o.uid));
                p3 = order4.indexOf(String(it.uid)) + 1;
              } catch { p3 = -1; }
              qms.push(Date.now() - t1);
              if (p3 > 0) tally.found += 1;
              if (p3 === 1) tally.first += 1;
              if (p3 > 0 && p3 <= 3) tally.top3 += 1;
              if (p3 === 1) continue;
              if (inInter) causeRank += 1; else causeCov += 1;
            }
            interSizes.sort((a, b) => a - b);
            const med = interSizes.length ? interSizes[Math.floor(interSizes.length / 2)] : 0;
            // تكلفة التغطية الحقيقية: حجم القطع اللي مش في الفهرس خالص.
            // ده اللي بيتنزّل لو قررنا نكمّل الفهرسة، مش متوسط تقديري.
            try {
              let outBytes = 0; let outN = 0; let inBytes = 0; let inN = 0;
              for (const m of manifest || []) {
                const n0 = Number(m.n);
                const bb = Number(m.bytes || 0);
                if (wiStore && wiStore.has && wiStore.has(n0)) { inN += 1; inBytes += bb; } else { outN += 1; outBytes += bb; }
              }
              log(`cov ط: قطع مش في الفهرس ${outN} · ${Math.round(outBytes / 1073741824)} جيجا · في الفهرس ${inN} · ${Math.round(inBytes / 1073741824)} جيجا`);
            } catch { /* القياس بيكمل */ }
            log(`cov: ${sample.length} استعلام · قراية ${(all || []).length} ملف`);
            log(`cov فهرس المكتبة: ${libIdx}/${libDone} ملف نصّه داخل فهرس الكلمات · ${libNamed} منهم عندهم خريطة قطع`);
            log(`cov أ: الهدف من غير قطع معروفة ${tally.noPiece} · قطعة الهدف مش في الفهرس ${tally.pieceOut} · كلمات ناقصة من الفهرس ${tally.wordMiss}`);
            log(`cov ب: كل الكلمات معروفة ${tally.allWords} · وكلها مسجّلة على قطع الهدف ${tally.onTarget}`);
            log(`cov ج: الهدف جوه التقاطع ${tally.inInter} · وسيط التقاطع ${med} قطعة`);
            log(`cov د: أول واحد ${tally.first} · أول ٣ ${tally.top3} · اتلقى ${tally.found}`);
            log(`cov هـ: سبب الضياع — تغطية ${causeCov} · ترتيب ${causeRank}`);
            log(`cov و: فهرس الكلمات ${wiStore ? wiStore.words() : 0} مدخل · ${wiStore ? wiStore.size() : 0} قطعة · مقطوع ${wiStore && wiStore.truncated ? wiStore.truncated() : '?'}`);
            qms.sort((x, y) => x - y);
            log(`cov ز: زمن الاستعلام — وسيط ${qms.length ? qms[Math.floor(qms.length / 2)] : '?'} مللي · أقصى ${qms.length ? qms[qms.length - 1] : '?'} مللي`);
          } else if (q.startsWith('reltest:')) {
            const n = Math.max(1, Math.min(40, Number(q.split(':')[1]) || 10));
            const rows = (await store.recent(600, scope ? { chat_id: scope } : {}))
              .filter((r) => r.text_status === 'done' && String(r.clean_title || r.title || '').trim().length > 8);
            const step = Math.max(1, Math.floor(rows.length / n));
            const sample = [];
            for (let i = 0; i < rows.length && sample.length < n; i += step) sample.push(rows[i]);
            const acc = { v1: [], v2: [], v3: [] };
            const diag = { inCand: 0, titleAll: 0, rivals: [], crowded: 0, map: [], content: 0, strong: [], ahead: [], inTop5: 0, ph: 0, phFirst: 0, phN: [] };
            const searchTokensOf = (t) => normalizeForSearch(t).split(' ').filter(Boolean);
            for (const it of sample) {
              const words = String(it.clean_title || it.title || '').replace(/\.[A-Za-z0-9]{2,5}$/, '').split(/\s+/).filter(Boolean).slice(0, 3);
              if (!words.length) continue;
              for (const useV2 of [false, true]) {
                let pos = -1;
                try {
                  const r = await smartSearch(store, words.join(' '), { limit: 50, filters: scope ? { chat_id: scope } : {}, rankV2: useV2 });
                  pos = (r.items || []).map((x) => String(x.uid)).indexOf(String(it.uid)) + 1;
                } catch { pos = -1; }
                acc[useV2 ? 'v2' : 'v1'].push(pos);
              }
              // v3 = المسار اللي المستخدم بيشوفه فعلاً: أقرب ملف بالاسم فوق،
              // وبعده سطور المحتوى — بنفس ترتيب الرد.
              let pos3 = -1;
              try {
                const qtext = words.join(' ');
                // نفس سقف الرد (1000) مش ٥٠: الرد بيبني ترتيبه من القايمة
                // الكاملة، فقياس بسقف أصغر بيقيس حاجة أضيق من اللي المستخدم
                // بيشوفها ويطلّع رتبة أسوأ من الحقيقة.
                const r3 = await smartSearch(store, qtext, { limit: 1000, filters: scope ? { chat_id: scope } : {}, rankV2: true });
                const ph = normalizeForSearch(qtext);
                const toks3 = r3.tokens || [];
                const strong3 = (r3.items || []).filter((x) => {
                  const t = normalizeForSearch(x.clean_title || x.title || '');
                  if (!t) return false;
                  return (ph && t.includes(ph)) || (toks3.length && toks3.every((q) => t.includes(q)));
                }).slice(0, 5);
                // تشخيص ترتيب الاسم: كام ملف بيطابق الاسم، وكام واحد
                // قبل الهدف، وهل اللي قبله فيه الاستعلام نفسه في اسمه.
                try {
                  // سقف الاستعلام: كام ملف اسمه فيه الاستعلام نفسه، والهدف
                  // في أي مكان بينهم. لو الاسم ملتبس، الترتيب مش هو المشكلة.
                  const phList = (r3.items || [])
                    .filter((x) => {
                      const t = normalizeForSearch(x.clean_title || x.title || '');
                      return t && ph && t.includes(ph);
                    })
                    .map((x) => String(x.uid));
                  diag.phN.push(phList.length);
                  const pi = phList.indexOf(String(it.uid));
                  if (pi >= 0) { diag.ph += 1; if (pi === 0) diag.phFirst += 1; }
                } catch { /* مش قاتل */ }
                try {
                  diag.strong.push(strong3.length);
                  const ti = strong3.indexOf(String(it.uid));
                  if (ti >= 0 && ti < 5) diag.inTop5 += 1;
                  if (ti > 0) {
                    let ahead = 0;
                    for (let k = 0; k < ti; k += 1) {
                      const rk = (r3.items || []).find((x) => String(x.uid) === String(strong3[k]));
                      const t2 = normalizeForSearch(rk?.clean_title || rk?.title || '');
                      if (t2 && ph && t2.includes(ph)) ahead += 1;
                    }
                    diag.ahead.push(ahead);
                  } else if (ti === -1) diag.ahead.push(-1);
                } catch { /* التشخيص مش قاتل */ }
                const c = corpusRef && corpusRef.value;
                const toksA = toks3.length ? toks3 : words;
                // المسار الجديد: الخريطة بترد بالكتب اللي فيها الكلمات من غير
                // تنزيل. v3 لازم يقيسه، وإلا القياس بيقيس حاجة تانية خالص.
                let map3 = null;
                try {
                  const resolveUids3 = async (pieces) => {
                    if (typeof store.settingsByKeys !== 'function') return [];
                    const rows = await store.settingsByKeys((pieces || []).map((n) => `piece_uids_${n}`));
                    const out = [];
                    for (const r of rows || []) for (const u of String(r.value || '').split(' ')) if (u) out.push(u);
                    return out;
                  };
                  map3 = c && c.mapMatches ? await c.mapMatches(toksA, { resolveUids: resolveUids3 }) : null;
                } catch { map3 = null; }
                if (map3) diag.map.push({ g: map3.groups, p: map3.pieces.length, u: map3.uids.length, c: map3.complete });
                // هل مسار المحتوى نفسه لقى الهدف؟ ده مقياس مستقل عن ترتيب
                // الرد: الترتيب بيحط مطابقات الاسم الأول، فمطابقة المحتوى
                // عمرها ما تظهر في أول الرد — والرقم ده بيقول إذا كان
                // المحتوى قادر يوصل للكتاب أصلاً، بغض النظر عن مكانه.
                if (map3 && (map3.uids || []).some((u) => String(u) === String(it.uid))) diag.content = (diag.content || 0) + 1;
                // مطابقات المحتوى بتترتب بالاسم الأول (كلمات الاستعلام في
                // العنوان)، زي مسار الرد نفسه — وإلا الهدف بيتحسب في آخر
                // القايمة والمتوسط بيطلع ٧٠.
                // مطابقات الخريطة كأوبچكتات (اسم + uid) عشان تدخل نفس دالة
                // الترتيب اللي الرد بيستخدمها — مفيش ترتيب مكتوب مرتين.
                let mapItems3 = [];
                try {
                  const pool = (map3 && map3.uids ? map3.uids.map(String) : []).slice(0, 300);
                  const rows3 = typeof store.itemsByUids === 'function' ? await store.itemsByUids(pool) : [];
                  mapItems3 = (rows3 || []).map((r4) => ({ uid: r4.uid, title: r4.clean_title || r4.title, clean_title: r4.clean_title || r4.title }));
                } catch { mapItems3 = (map3 && map3.uids ? map3.uids.map((u) => ({ uid: u })) : []); }
                const hits3 = c && c.search ? c.search(toksA, { limit: 8 }) : [];
                const order3 = orderResults({
                  phrase: qtext,
                  tokens: toksA,
                  ranked: r3.items || [],
                  map: mapItems3,
                  hits: hits3,
                }).map((o) => String(o.uid));
                pos3 = order3.indexOf(String(it.uid)) + 1;
              } catch { pos3 = -1; }
              acc.v3.push(pos3);
              // تشخيص الفشل: الهدف في مرشحي البحث أصلاً؟ واسمه فيه كل الكلمات؟
              try {
                const toksD = searchTokensOf(words.join(' '));
                const candsD = await store.searchCandidates({ tokens: toksD, mode: 'all', filters: scope ? { chat_id: scope } : {}, limit: 100 });
                if (candsD.some((r2) => String(r2.uid) === String(it.uid))) diag.inCand += 1;
                const tD = normalizeForSearch(it.clean_title || it.title || '');
                if (toksD.length && toksD.every((q) => tD.includes(q))) diag.titleAll += 1;
                // كام ملف تاني اسمه فيه نفس الكلمات؟ لو كتير، الاستعلام ملتبس
                // والملف الصح بيتقص مش لأنه مش مطابق.
                const rivals = (candsD || []).filter((r2) => {
                  const t2 = normalizeForSearch(r2.clean_title || r2.title || '');
                  return toksD.length && toksD.every((q) => t2.includes(q));
                }).length;
                diag.rivals.push(rivals);
                if (rivals >= 6) diag.crowded += 1;
              } catch { /* التشخيص مش قاتل */ }
            }
            const sum = (a) => {
              const got = a.filter((x) => x > 0);
              return {
                n: a.length,
                first: a.filter((x) => x === 1).length,
                top3: a.filter((x) => x > 0 && x <= 3).length,
                found: got.length,
                mean: got.length ? (got.reduce((x, y) => x + y, 0) / got.length).toFixed(1) : '-',
              };
            };
            const a1 = sum(acc.v1);
            const a2 = sum(acc.v2);
            const a3 = sum(acc.v3);
            log(`reltest: ${a1.n} استعلام · اسم الملف ككويري`);
            log(`reltest v1: أول واحد صح ${a1.first}/${a1.n} · أول ٣ ${a1.top3} · اتلقى ${a1.found} · متوسط الرتبة ${a1.mean}`);
            log(`reltest v2: أول واحد صح ${a2.first}/${a2.n} · أول ٣ ${a2.top3} · اتلقى ${a2.found} · متوسط الرتبة ${a2.mean}`);
            log(`reltest v3 (اللي بيشوفه المستخدم): أول واحد صح ${a3.first}/${a3.n} · أول ٣ ${a3.top3} · اتلقى ${a3.found} · متوسط الرتبة ${a3.mean}`);
            log(`reltest تشخيص: الهدف في المرشحين ${diag.inCand}/${a1.n} · اسمه فيه كل الكلمات ${diag.titleAll}/${a1.n}`);
            try {
              const mv = diag.map;
              if (mv.length) {
                const withMap = mv.filter((x) => x.u > 0).length;
                const avgG = Math.round(mv.reduce((a, x) => a + x.g, 0) / mv.length);
                const maxP = mv.reduce((a, x) => Math.max(a, x.p), 0);
                const skipped = mv.filter((x) => x.p > 50).length;
                log(`reltest خريطة: عرفت الكلمات ${withMap}/${mv.length} · وسيط الملفات ${avgG} · أقصى قطع ${maxP} · تنزيل اتخطى ${skipped}`);
                log(`reltest محتوى: الخريطة عرفت الهدف في ${diag.content || 0}/${mv.length}`);
                try {
                  const sv = (diag.strong || []).slice().sort((a, b) => a - b);
                  const med = sv.length ? sv[Math.floor(sv.length / 2)] : 0;
                  const ah = (diag.ahead || []).filter((x) => x >= 0);
                  const meanAhead = ah.length ? (ah.reduce((a, b) => a + b, 0) / ah.length).toFixed(1) : '-';
                  log(`reltest اسم: الهدف في أول ٥ ${diag.inTop5 || 0}/${mv.length} · وسيط مطابقات الاسم ${med} · متوسط اللي قبله ${meanAhead}`);
                  const pn = (diag.phN || []).slice().sort((a, b) => a - b);
                  const pmed = pn.length ? pn[Math.floor(pn.length / 2)] : 0;
                  log(`reltest سقف: اسمه فيه الاستعلام ${diag.ph || 0}/${mv.length} · وأول واحد بينهم ${diag.phFirst || 0}/${mv.length} · وسيط اللي اسمه فيه الاستعلام ${pmed}`);
                } catch { /* مش قاتل */ }
              }
            } catch { /* مش قاتل */ }
            try {
              const rv = diag.rivals.slice().sort((x, y) => x - y);
              const med = rv.length ? rv[Math.floor(rv.length / 2)] : 0;
              const mx = rv.length ? rv[rv.length - 1] : 0;
              log(`reltest زحمة: استعلامات فيها ٦ منافسين أو أكتر ${diag.crowded}/${a1.n} · وسيط المنافسين ${med} · أقصى ${mx}`);
            } catch { /* مش قاتل */ }
          } else {
          // كذا استعلام بفاصل | — بنطبع أرقام بس: الكود والامتداد وعدد النتايج.
          // ممنوع نص من الملفات هنا: لوج Actions عام وأي حد بيقراه.
          // ⚠️ المسبار بيفتح القطع اللي فيها الكلمة الأول (ensurePiecesFor) قبل
          // ما يقيس. النسخة القديمة كانت بتقيس على القطع اللي اتحمّلت صدفة،
          // فطلعت صفر على كلمة موجودة في الفهرس، والرقم كان بيوصف المسبار.
          // القياس يستنى فهارس الكلمات والبصمات: من غير كده بيقيس فهرس فاضي.
          await awaitIndexes([ensureIndexes()], { log });
          await probeSearch(store.corpus, q, { log });
          }
        } catch (err) {
          log(`بحث اختبار فشل: ${String(err?.message || err).slice(0, 120)}`);
        }
      }
      log(`نبضة: ${st.total} ملف · مستني ${st.pending} · شغال ${st.working} · نص في الطابور ${st.text.queued} · ${memLine(process.memoryUsage(), { free: freemem(), total: totalmem() })}`);
      // كل ١٠ دقايق: رقم القراية الكاملة مع الفرق عن آخر طبع. من غير كده
      // الرقم بيطلع مرة واحدة عند البداية، وأي متابعة لازم تستنتجه.
      if (Date.now() - lastFullPrintAt >= 10 * 60 * 1000) {
        lastFullPrintAt = Date.now();
        try {
          const rq2 = await store.realQueue(scope);
          const nowFull = Number(rq2?.readFull?.n || 0);
          log(fullTextLine({ now: nowFull, prev: lastFullCount, listed: rq2?.listed?.n || 0, pending: rq2?.pending?.n || 0 }));
          lastFullCount = nowFull;
          // حالات الملفات كلها على سطر واحد: عشان أي حد يسأل «فين باقي الملفات»
          // يلاقي إجابة من اللوج بدل ما يستنتجها. أرقام بس، مفيش أسماء.
          // ⚠️ ذروة الذاكرة على سطر stats: اللوج مش بيتقرا غير بعد ما التشغيل
          // يخلص، والذاكرة هي اللي بتقتل التشغيلات — فالرقم لازم يبان في نص
          // التشغيل، مش بعده.
          let partial = 0;
          try { partial = await store.partialCount(); } catch { partial = 0; }
          // بلوكات فهرس فشل تحميلها: البحث ناقص في التشغيل ده، والرقم لازم
          // يبان على سطر stats بدل ما يبقى فقدان صامت في اللوج.
          let idxMissing = 0;
          try { idxMissing = (wiStore.missingBlocks?.() || 0) + (fpStore.missingBlocks?.() || 0); } catch { idxMissing = 0; }
          let chars = null;
          try { chars = await store.totalChars?.(scope); } catch { chars = null; }
          setStatsLine(`${queueStatesLine(st, chars)} · نص ناقص ${partial} · ذاكرة ${memPeakMb} ميجا · عوامل ${extractConcurrency}${idxMissing ? ` · فهرس ناقص ${idxMissing}` : ''}`);
          log(queueStatesLine(st));
          // مرة واحدة في التشغيل: تقاطع (حالة الاستخراج × حالة النص) وأسباب
          // الفشل مجمّعة. السؤال اللي بيجاوبوا عليه: الـ«خلص» دي نص مقروء
          // ولا مرحلة أسماء خلصت؟ والفشل سببه إيه، بالعدد مش بالحكاية.
          if (!statesDetailed) {
            statesDetailed = true;
            try { log(crossTabLine(await store.statusCrossTab(scope), 8)); } catch { /* مش قاتل */ }
            try { log(failuresLine(await store.failedItems(scope), errorTag)); } catch { /* مش قاتل */ }
            // عيّنة من نص الخطأ الحقيقي للحالات غير المصنفة: التجميع لوحده
            // بيقول «سبب تاني» ومش بيقول السبب. النص بيتنضّف من أسماء الملفات
            // والتوكنات قبل ما يطلع، لأن اللوج عام.
            try {
              const bad = (await store.failedItems(scope)).filter((r) => errorTag(r.extract_error) === 'سبب تاني — التفاصيل في الداتابيز');
              log(failureSamples(bad.map((r) => redactToken(String(r.extract_error || ''))), 6));
            } catch { /* مش قاتل */ }
          }
          // الرقم اللي بيتابع منه إن الفهرس بيمتلي: كام ملف نصه جوه الكوربس
          // فعلًا. عدّاد «اتقرا» بينزل لما دفعة ترجع تتقرا تاني (وده مقصود)،
          // فمش هو المقياس — ده.
          log(`الكوربس: ${Number(rq2?.inCorpus?.n || 0)} ملف جواه · ${Number(rq2?.textNotInCorpus?.n || 0)} ملف نصه برّه (${Math.round(Number(rq2?.textNotInCorpus?.bytes || 0) / 1048576)} ميجا)`);
        } catch { /* السطر مش قاتل */ }
      }
      // أرقام النطاق بس (مفيش أسماء ملفات: اللوج بيقراه أي حد)
      if (scope) {
        const t = await store.lineTotal(scope);
        const ex = await store.extBreakdown(scope, 8);
        const kinds = ex.map((r) => `${r.ext} ${r.n}`).join(' · ');
        log(`نطاق: ${t.files} ملف بنص · ${t.lines} سطر${kinds ? ` · ${kinds}` : ''}`);
        // توزيع الحجم بالميجا على الأنواع: ده اللي بيحدد التكلفة الحقيقية،
        // مش عدد الملفات. (أسماء مفيش، أرقام بس)
        const mb = (b) => Math.round(Number(b || 0) / 1048576);
        const sizes = ex.map((r) => `${r.ext} ${mb(r.bytes)}`).join(' · ');
        log(`حجم بالميجا: ${sizes}`);
        log(`إجمالي الحجم: ${(Number(st.bytes || 0) / 1073741824).toFixed(1)} جيجا`);
      }
    } catch (err) {
      log(`النبضة فشلت: ${err.message}`);
    }
    // جدول الامتدادات كل ١٠ دقايق على فرع الحالة: عدد وميجا لكل امتداد.
    // من غير ده مفيش طريقة نعرف بيها نسبة الفيديو/الأرشيف/الـpdf في المكتبة
    // من برّه (اللوج محتاج صلاحية، والداتابيز مشفّرة). أرقام بس.
    if (Date.now() - lastExtAt >= 10 * 60 * 1000) {
      lastExtAt = Date.now();
      try {
        const ex = await store.extBreakdown(scope, 200);
        const mb = (b) => Math.round(Number(b || 0) / 1048576);
        const rows = ex.map((r) => `${r.ext || '?'} ${Number(r.n || 0)} ${mb(r.bytes)}`);
        const nAll = ex.reduce((a, r) => a + Number(r.n || 0), 0);
        const bAll = ex.reduce((a, r) => a + Number(r.bytes || 0), 0);
        setExtLine(`${rows.join(' · ')} · المجموع ${nAll} ملف · ${(bAll / 1073741824).toFixed(1)} جيجا`);
        const a = avTotals();
        setAvLine(`أرشيف ${a.archives} · مداخل صوت/فيديو ${a.members} · ${Math.round(a.bytes / 1048576)} ميجا · اتحول ${a.transcribed} · ${a.minutes.toFixed(1)} دقيقة`);
      } catch { /* المرة الجاية */ }
    }
  }, 120_000);

  // لو التشغيل اللي فات مقدرش يبعت اللي بعده، أول تشغيل جديد (من الـ cron) بيقول للمالك إنه رجع
  let recoveryTold = false;
  try {
    const brokenAt = Number(await store.getSetting('chain_broken_at')) || 0;
    if (brokenAt) {
      recoveryTold = true;
      await store.setSetting('chain_broken_at', '0');
      const mins = Math.max(1, Math.round((Math.floor(Date.now() / 1000) - brokenAt) / 60));
      const owner = await store.getSetting('owner_id');
      if (owner) {
        await messenger.sendText(owner, `رجعت أشتغل تاني بعد وقفة حوالي ${mins} دقيقة. كل حاجة زي ما هي.`);
      }
      log(`استرجاع بعد وقفة ${mins} دقيقة`);
    }
  } catch (err) {
    log(`فحص الاسترجاع فشل: ${String(err?.message || err).slice(0, 120)}`);
  }

  // وقفة طويلة من غير كسر في السلسلة = الحارس أو الـ cron هو اللي رجّعنا.
  // بنقول للمالك سطر واحد، عشان الاسترجاع ما يبقاش صامت.
  try {
    if (!recoveryTold && shouldAnnounceRecovery(prevBeat, Math.floor(Date.now() / 1000))) {
      const mins = recoveryMinutes(prevBeat, Math.floor(Date.now() / 1000));
      const owner = await store.getSetting('owner_id');
      if (owner) await messenger.sendText(owner, recoveryMessage(mins));
      log(`وقفة ${mins} دقيقة — اتبعت للمالك إننا رجعنا`);
    }
  } catch (err) {
    log(`رسالة الاسترجاع فشلت: ${String(err?.message || err).slice(0, 120)}`);
  }

  try {
    const healed = await store.requeueFloodSkipped();
    if (healed) log(`ملفات رجعت الطابور بعد 429: ${healed}`);
  } catch (err) {
    log(`إرجاع ملفات الـ 429 فشل: ${String(err?.message || err).slice(0, 120)}`);
  }

  // ── إرجاع الملفات اللي نصها قايمة أسماء ──
  // الكوربس اتبنى على قوايم مداخل الأرشيف بدل المحتوى (اتقاس ٢٠ ديسمبر:
  // ٠.٠٤٪ عربي في الفهرس كله). المرور الكامل ما بيلحقهاش لأنها متعلّمة
  // 'done'، فبتفضل في الطابور للأبد. ده بيرجّعها مرة واحدة بس (مفتاح
  // names_requeue_at)، وبيسجّل الـ uids عشان الرجوع عنها يبقى ممكن.
  try {
    const done = String((await store.getSetting('names_requeue_at')) || '');
    // الإرجاع التاني: الملفات اللي رجعت بالمفتاح القديم من غير corpus_at = 0
    // اتعملها skip في الكوربس، فمحتاجة تتعلّم تاني. بيتفعّل بمدخل requeue=1.
    const forceRequeue = String(env.REQUEUE_TEXT || '') === '1';
    if (!done || forceRequeue) {
      const r = await store.requeueNamesOnlyText(5000, ARCHIVE_EXT);
      await store.setSetting('names_requeue_at', String(Math.floor(Date.now() / 1000)));
      // ⚠️ بس لو رجّع حاجة: التشغيل التاني بيرجّع صفر، وكان بيمسح الـ uids
      // المحفوظة، والخطوة اللي بعدها (تحويل الأرشيف لـ'listed') بتحتاجهم.
      if (r.count) await store.setSetting('names_requeue_uids', (r.uids || []).slice(0, 5000).join(' '));
      log(`📄 ${r.count} ملف نصه قايمة أسماء رجع الطابور عشان يتقرا محتواه · ${r.listed || 0} أرشيف على طول القراية (من غير مرحلة أسماء) · ${r.queued || 0} محتاج أسماء الأول (الـ uids محفوظة في names_requeue_uids)`);
    }
  } catch (err) {
    log(`إرجاع قوايم الأسماء فشل: ${String(err?.message || err).slice(0, 120)}`);
  }

  // ── الأرشيف في دفعة الأسماء: على طول القراية ──
  // الأرشيف اللي رجع الطابور 'queued' كان بيتنزّل مرتين (مرحلة الأسماء ثم
  // القراية). بيتحوّل 'listed' مرة واحدة، والـ uids بتتسجل عشان الرجوع عنه
  // يبقى UPDATE واحد على names_backlog_listed_uids.
  // ⚠️ مش مربوط بـ requeue=1. الموزّعات الأوتوماتيكية (الحارس وrevive) بتبعت
  // الـworkflow من غير أي input، فالبوابة دي كانت بتخلي التحويل مستحيل في أي
  // تشغيل هما بيعملوه — والتحويل اتحرم مرتين. البوابة دلوقتي هي مفتاح
  // التشغيل الواحد بس: أول تشغيل بعد النشر بيحوّل ويكتب المفتاح، وما بيتكررش.
  // الخطوة مستقلة: بتقرأ الداتابيز على طول (queued + امتداد أرشيف + نص قايمة)،
  // مش بتعتمد على أي حاجة بتتظبط في بلوك الإرجاع اللي قبلها.
  try {
    const listedAt = String((await store.getSetting('names_backlog_listed_at')) || '');
    if (!listedAt) {
      const r = await store.markArchivesListed(ARCHIVE_EXT, 5000);
      await store.setSetting('names_backlog_listed_at', String(Math.floor(Date.now() / 1000)));
      await store.setSetting('names_backlog_listed_uids', (r.uids || []).join(' '));
      log(`📇 ${r.count} أرشيف من دفعة الأسماء اتحوّل لمرحلة القراية — مش هيتنزّل تاني لتسجيل أسماء (الـ uids في names_backlog_listed_uids)`);
    }
  } catch (err) {
    log(`تحويل أرشيفات دفعة الأسماء فشل: ${String(err?.message || err).slice(0, 120)}`);
  }

  // مجموعات الأجزاء: النص بيتحسب مرة واحدة. لو مجموعة فيها جزء خلص، باقي
  // الأجزاء بتتعلّم مضمومة — عشان ما تتنزّلش تاني (المجموعة كلها بتتنزّل مع كل
  // جزء) وما تضاعفش عدّاد السطور. بتشتغل على الحالة القديمة كمان.
  try {
    const n = await store.markJoinedPartsAll();
    if (n) log(`أجزاء اتعلّمت مضمومة: ${n} (النص اتحسب مرة واحدة)`);
  } catch (err) {
    log(`تعليم الأجزاء المضمومة فشل: ${String(err?.message || err).slice(0, 120)}`);
  }

  // أثر التوكن في رسايل الأخطاء القديمة: بيتشال مرة واحدة
  try {
    const n = await store.scrubErrorTokens(redactToken);
    if (n) log(`تنضيف رسايل الأخطاء: ${n} صف اتشال منه أثر التوكن`);
  } catch (err) {
    log(`تنضيف رسايل الأخطاء فشل: ${String(err?.message || err).slice(0, 100)}`);
  }

  // ملفات اتخطّت زمان لأن نوعها ما كانش مدعوم (زي الأرشيفات): بنعيد السؤال
  // مع كل تشغيل. اللي بقى ينفع يتستخرج بيرجع الطابور، والباقي بيقول السبب.
  try {
    const cands = await store.listUnsupportedSkipped();
    const plan = replanUnsupported(cands, Infinity);
    const n = plan.uids.length ? await store.queueExtraction(plan.uids) : 0;
    if (n) log(`إعادة تخطيط: ${n} ملف كانوا متخطّين بقوا في الطابور (${(plan.bytes / 1e9).toFixed(1)} جيجا)`);
  } catch (err) {
    log(`إعادة التخطيط فشلت: ${String(err?.message || err).slice(0, 120)}`);
  }

  if (String(env.REQUEUE_TEXT || '') === '1') {
    const n = await store.queueAllDone();
    log(`إعادة استخراج: ${n} ملف اتحطوا في الطابور من جديد`);
  }

  // ── بروب التحويل: ٢٠ أرشيف بالكتير، الأصغر فوق ٥٠ ميجا الأول ──
  // السقف مقصود: إرجاع كل الأرشيف معناه تنزيل ٤٥٠ جيجا عشان نعرف إذا كان
  // المحلي بيطلّع عربي ولا لأ. الأرشيف بس — txt/csv/json مقروءة خلاص.
  if (String(env.ARCHIVE_AV_PROBE || '') === '1') {
    try {
      const r = await store.requeueArchiveProbe?.(5, 500 * 1024 * 1024, ARCHIVE_EXT);
      log(`🔉 بروب التحويل: ${r?.count ?? 0} أرشيف رجعوا الطابور (الأصغر فوق ٥٠٠ ميجا)`);
    } catch (err) {
      log(`بروب التحويل فشل: ${String(err?.message || err).slice(0, 120)}`);
    }
  }

  process.on('SIGTERM', requestStop);
  process.on('SIGINT', requestStop);

  // ── مش بنموت في صمت ──
  // أي انهيار غير متوقع: بنكتب السبب في die.json (بيتحفظ على فرع state)،
  // وبنبعت التشغيل اللي بعده فورًا. من غير كده العملية كانت بتخرج والسلسلة
  // تقف لحد الكرون (5 ساعات)، والبوت يبقى ميت من غير ما حد يعرف ليه.
  let crashing = false;
  const crash = async (where, err) => {
    if (crashing) return;
    crashing = true;
    const why = `${where}: ${String((err && err.stack) || err).slice(0, 800)}`;
    try { log(`💥 انهيار — ${why}`); } catch { /* مش قاتل */ }
    try { writeFileSync(join(STATE_DIR, 'die.json'), JSON.stringify({ at: new Date().toISOString(), why })); } catch { /* مش قاتل */ }
    try { await saveAll(); } catch { /* مش قاتل */ }
    try {
      const ch = await chainNextRun();
      log(ch.ok ? `بعد الانهيار: التشغيل اللي بعده اتبعت (${ch.runId || '؟'})` : 'بعد الانهيار: الإرسال فشل — الحارس هو اللي هيقوّم');
    } catch { /* الحارس بره */ }
    process.exit(0);
  };
  process.on('uncaughtException', (err) => { void crash('uncaughtException', err); });
  process.on('unhandledRejection', (err) => { void crash('unhandledRejection', err); });

  // السحب بيبدأ قبل أول دورة شغل، عشان الرد ما يستناش فهرسة ولا تحميل كوربس.
  // ⚠️ شريحة الشغل ما بتسحبش أبداً: كذا شغلانة بتسحب في نفس الوقت = تعارض
  // 409 وردود مكررة. الشريحة بتفهرس بس، والسحب للشغلانة الأساسية وحدها.
  // ── حيّ بس مش بيسمع: الإشارة اللي النبضة لوحدها ما بتقولهاش ──
  // حارس جوه runtime بيعيد تشغيل السيرفر المحلي لو السحب وقف. اللي ناقص:
  // (١) إشارة برّه تقول «ساكت» ولا «أطرش»، (٢) خروج وتشغيل جديد لو إعادة
  // السيرفر ما نفعتش. poll.json بيتكتب على فرع الحالة (أرقام بس).
  const pollStats = {
    startedAt: Math.floor(Date.now() / 1000),
    lastCycle: 0,
    lastUpdate: 0,
    lastProbe: 0,
    pending: null,
  };

  async function pendingUpdates() {
    const token = String(process.env.TELEGRAM_BOT_TOKEN || '');
    if (!token) return null;
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`, { method: 'POST', signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      return j && j.ok ? Number(j.result.pending_update_count) || 0 : null;
    } catch { return null; }
  }

  async function pollTick(s = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    pollStats.lastCycle = nowSec;
    if (Number(s.progressed) > 0) pollStats.lastUpdate = nowSec;
    if (nowSec - pollStats.lastProbe < 60) return;
    pollStats.lastProbe = nowSec;
    pollStats.pending = await pendingUpdates();
    // عدد الملفات الشغالة دلوقتي: بيفرّق بين «مش بيسحب» و«مشغول بيوصّل ملف
    // كبير والسيرفر المحلي مشغول».
    let busy = 0;
    try { busy = Number(rt.extractionActive && rt.extractionActive()) || 0; } catch { busy = 0; }
    pollStats.busy = busy;
    const v = pollVerdict({
      nowSec,
      lastCycleSec: pollStats.lastCycle,
      lastUpdateSec: pollStats.lastUpdate || pollStats.startedAt,
      pending: pollStats.pending,
      busy,
    });
    try {
      writeFileSync(join(STATE_DIR, 'poll.json'), JSON.stringify({
        at: new Date().toISOString(),
        state: v.state,
        why: v.why,
        pending: pollStats.pending,
        busy: Number(pollStats.busy) || 0,
        last_update: pollStats.lastUpdate,
        started: pollStats.startedAt,
      }));
    } catch { /* مش قاتل */ }
    if (v.state !== 'deaf') return;

    const silent = nowSec - (pollStats.lastUpdate || pollStats.startedAt);
    // إعادة السيرفر المحلي بتحصل جوه حلقة السحب كل ١٠ دقايق. لو لسه مفيش
    // ولا تحديث بعد نص ساعة، المشكلة مش في السيرفر: تشغيل جديد هو الحل.
    if (silent > 1800) {
      log(`💀 السحب واقف ${Math.round(silent / 60)} دقيقة حتى بعد إعادة السيرفر — بخروج وتشغيل جديد`);
      try { writeFileSync(join(STATE_DIR, 'die.json'), JSON.stringify({ at: new Date().toISOString(), why: `poller deaf: ${v.why}` })); } catch { /* مش قاتل */ }
      try {
        const owner = await store.getSetting('owner_id');
        if (owner) await messenger.sendText(owner, 'كنت شغّال بس مش بستقبل رسايل من تيليجرام، فعملت تشغيل جديد بنفسي.');
      } catch { /* مش قاتل */ }
      try { await saveAll(); } catch { /* مش قاتل */ }
      try { await chainNextRun(); } catch { /* الحارس برّه */ }
      process.exit(0);
    }
  }

  // ── تسليم الدور: تشغيل مستني + طابور فاضي + مفيش شغل من ١٠ دقايق ──
  // بنسلّم الدور ونخرج من غير ما نبعت خليفة (المستني هو اللي بيكمّل السلسلة).
  const YIELD_IDLE_MS = Math.max(60, Number(env.YIELD_IDLE_SECONDS || 600)) * 1000;
  let yielded = false;
  const yieldTimer = setInterval(async () => {
    if (yielded) return;
    // ⚠️ التشغيل اللي جاي عشان يقيس (reltest) ما يسلّمش الدور قبل ما يقيس:
    // حصل فعلًا (٢٥ ديسمبر) — التشغيل خرج بعد ١٠ دقايق «الطابور فاضي» وطلع
    // من غير ما يطبع ولا رقم، والقياس اتأجل لفة كاملة.
    if (String(env.SEARCH_SELFTEST || '').trim()) return;
    try {
      if (Date.now() - lastWorkAt < YIELD_IDLE_MS) return;
      const st = await store.stats().catch(() => null);
      const t = st && st.text ? st.text : null;
      const busy = Number(st?.pending || 0) + Number(t?.queued || 0) + Number(t?.listed || 0);
      if (busy > 0) return;
      if (!repo || !token) return;
      const lr = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflowFile()}/runs?per_page=15`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'reven-archive-bot' },
      });
      if (!lr.ok) return;
      const lj = await lr.json();
      const w = waitingRun(lj?.workflow_runs || [], process.env.GITHUB_RUN_ID);
      if (!w) return;
      yielded = true;
      log(`⏭️ الطابور فاضي ومفيش شغل من ${Math.round(YIELD_IDLE_MS / 60000)} دقيقة، وفيه تشغيل مستني الدور (${w.id}) — بسلّمله وأخرج (مش انهيار)`);
      try { await saveAll(); } catch { /* مش قاتل */ }
      process.exit(0);
    } catch { /* مش قاتل */ }
  }, 120 * 1000);
  if (yieldTimer.unref) yieldTimer.unref();

  const polling = (SLICE && !POLL) ? null : pollLoop({ until, durable: true, onCycle: pollTick });

  await workCycle();
  if (polling) await polling;
  else {
    // ⚠️ الشريحة ما بتسحبش، فمفيش pollLoop يخليها عايشة: من غيره العملية كانت
    // بتقفل بعد أول دورة، فكل شغلانة كانت بتعمل دورة واحدة وتخرج.
    // setInterval(workCycle) فوق شغال، فبنفضل مستنيين لحد آخر الوقت.
    await new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())));
  }
  clearInterval(saveTimer);

  try {
    store._db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    store._db.raw.exec('VACUUM');
  } catch { /* مش مهم */ }
  // ── حفظ الفهرس قبل الخروج ──
  // التشغيل بيتوقف كتير (إلغاء أو نهاية وقت)، وأي قطعة في فهرس الكلمات لسه
  // ما اتحفظتش كانت بتضيع. بنحفظها هنا وبنقول كام كانت وكام الوقت خد.
  try {
    const pend = corpus.pendingSave ? corpus.pendingSave() : null;
    if (pend && (pend.wi || pend.fp)) {
      const t0 = Date.now();
      await corpus.flushIndexes();
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      log(`💾 إغلاق: حفظ فهرس ${pend.wi} قطعة كلمات و${pend.fp} بصمة في ${sec} ث`);
    } else {
      log('💾 إغلاق: مفيش قطع فهرس مستنية حفظ');
    }
  } catch (err) {
    log(`⚠️ حفظ الفهرس عند الإغلاق فشل: ${String(err?.message || err).slice(0, 120)}`);
  }
  await saveAll();
  rt.setDurableOffset(Number(await store.getSetting('tg_offset')) || 0);
  const chained = await chainNextRun();
  if (!chained.ok) {
    try { await store.setSetting('chain_broken_at', String(Math.floor(Date.now() / 1000))); } catch { /* مش مهم */ }
    // فشل الإرسال مش بيعدي في صمت: المالك لازم يعرف إن البوت ممكن يقف
    try {
      const owner = await store.getSetting('owner_id');
      if (owner) {
        await messenger.sendText(owner, 'مش عارف أشغّل نفسي من جديد دلوقتي. لو لقيتني واقف، شغّلني من صفحة Actions في الريبو مرة واحدة.');
      }
    } catch { /* لو حتى الرسالة فشلت، اللوج فيه السبب */ }
  }
  process.exit(0);
}

// بيتشغّل لو اتنفّذ كسكربت، مش لما حد يعمله import في الاختبارات
const isDirectRun = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isDirectRun) {
  main().catch((err) => {
    console.error('CRASH', err);
    process.exit(1);
  });
}
