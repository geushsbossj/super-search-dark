// ═══════════════════════════════════════════════════════════════════════
//  تحويل الصوت لنص (Whisper) — اختياري، ومقفول افتراضيًا.
//
//  ليه: المحتوى العربي في المكتبة جوه الصوت. الفيديو في الاستخراج بيتقرا
//  بس لو فيه ترجمة مدمجة (extract-text.mjs: videoSubtitles)، والملفات
//  الصوتية مالهاش أي مسار خالص. يعني المحاضرات مش في الفهرس ومش هتدخله
//  بأي إعادة بناء.
//
//  ⚠️ ده بيصرف فلوس، فالقاعدة: مش بيشتغل غير لما TRANSCRIBE=1، ومعاه سقف
//  دقايق في اليوم (TRANSCRIBE_MINUTES_PER_DAY، افتراضي ٣٠) بيتحسب قبل كل
//  مقطع، والسقف بيتوقف عنده حتى لو الملف لسه فيه صوت.
//
//  المزوّد الأول: Cloudflare Workers AI (الحساب موجود أصلاً، وفيه ١٠ آلاف
//  نيرون مجانًا في اليوم ≈ ٢١٤ دقيقة صوت ≈ ٣.٦ ساعة).
//  الطريقة: REST ببث البايتات كما هي (--data-binary) لأن الصيغة دي هي اللي
//  بتقبل ملفات أكبر. الحد العملي على الجسم ~٢ ميجا، فبنقسّم ٥ دقايق للمقطع
//  (mono 16 kHz 32 kbps ≈ ١.٢ ميجا للمقطع).
//
//  ⚠️ عيب معروف في المسار ده: البث الخام مش بيسمح بتمرير language، فالموديل
//  بيكتشف اللغة لوحده لكل مقطع. لو طلع إن الاكتشاف بيغلط على العربي، البديل
//  JSON فيه مصفوفة البايتات + language:'ar' (بيضخّم الجسم ٣-٤ مرات، فالمقطع
//  لازم يصغر لحوالي دقيقة ونص)، أو Groq (بيدعم language في multipart،
//  وwhisper-large-v3 بتاعه أحسن في العربي من turbo، بس ده حساب تاني).
// ═══════════════════════════════════════════════════════════════════════

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CF_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const CHUNK_SECONDS = Number(process.env.TRANSCRIBE_CHUNK_SECONDS || 300);
export const DEFAULT_MINUTES_PER_DAY = 30;
const AUDIO_KBPS = 32;

/** مقفول افتراضيًا: لازم المفتاح والحساب مع بعض. */
export function transcribeEnabled(env = process.env) {
  return String(env.TRANSCRIBE || '') === '1'
    && Boolean(env.CF_ACCOUNT_ID) && Boolean(env.CF_API_TOKEN);
}

/** سقف الدقايق في اليوم. افتراضي صغير عن قصد. */
export function minutesCap(env = process.env) {
  const n = Number(env.TRANSCRIBE_MINUTES_PER_DAY || DEFAULT_MINUTES_PER_DAY);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MINUTES_PER_DAY;
  return Math.min(600, Math.max(1, Math.round(n)));
}

export function budgetPath(env = process.env) {
  return String(env.TRANSCRIBE_BUDGET || join(tmpdir(), 'reven-transcribe-budget.json'));
}

/**
 * يصرف دقايق من سقف اليوم. بيرجّع ok=false لو الطلب هيعدّي السقف —
 * والفلوس ما بتتصرفش قبل الموافقة دي.
 */
export function takeBudget({ minutes, cap, file, today = new Date().toISOString().slice(0, 10) }) {
  let state = { day: today, minutes: 0 };
  try {
    if (existsSync(file)) {
      const got = JSON.parse(readFileSync(file, 'utf8'));
      if (got && got.day === today && Number.isFinite(Number(got.minutes))) {
        state = { day: today, minutes: Number(got.minutes) };
      }
    }
  } catch { /* ملف تالف: بنبدأ يوم جديد */ }
  const want = Math.max(0, Number(minutes) || 0);
  if (state.minutes + want > cap) {
    return { ok: false, used: state.minutes, cap, remaining: Math.max(0, cap - state.minutes) };
  }
  const next = { day: today, minutes: Number((state.minutes + want).toFixed(3)) };
  try { writeFileSync(file, JSON.stringify(next)); } catch { /* مش قاتل: السقف بيتحسب في الذاكرة */ }
  return { ok: true, used: next.minutes, cap, remaining: Math.max(0, cap - next.minutes) };
}

/** مدة المقطع بالثواني من ffprobe، وبالحساب من الحجم لو ffprobe مش موجود. */
export function chunkSeconds(path) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], { timeout: 60_000 }).toString().trim();
    const n = Number(out);
    if (Number.isFinite(n) && n > 0) return n;
  } catch { /* نحسب من الحجم */ }
  try {
    const bytes = readFileSync(path).length;
    return bytes / ((AUDIO_KBPS * 1000) / 8);
  } catch { return 0; }
}

/** يقسّم ملف صوت/فيديو لمقاطع mono 16 kHz mp3 صغيرة. */
export function splitAudio(inputPath, { dir, chunkSeconds = CHUNK_SECONDS } = {}) {
  const work = dir || mkdtempSync(join(tmpdir(), 'reven-stt-'));
  // ffmpeg مش بيعمل الفولدر، ولو مش موجود الـ segment muxer بيفشل برسالة
  // مش مفهومة. بنعمله هنا.
  try { mkdirSync(work, { recursive: true }); } catch { /* موجود */ }
  const pattern = join(work, 'chunk-%03d.mp3');
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-i', inputPath,
    '-vn', '-ac', '1', '-ar', '16000', '-b:a', `${AUDIO_KBPS}k`,
    '-f', 'segment', '-segment_time', String(Math.max(30, chunkSeconds)), '-reset_timestamps', '1',
    pattern,
  ], { timeout: 600_000, maxBuffer: 16 * 1024 * 1024 });
  return readdirSync(work).filter((f) => f.startsWith('chunk-') && f.endsWith('.mp3')).sort().map((f) => join(work, f));
}

/** رفع مقطع واحد على Cloudflare. البايتات خام، والتوكن في ملف إعداد مش في argv. */
export function uploadChunk(path, { env = process.env, timeout = 600 } = {}) {
  const account = String(env.CF_ACCOUNT_ID || '');
  const token = String(env.CF_API_TOKEN || '');
  if (!account || !token) throw new Error('مفيش CF_ACCOUNT_ID أو CF_API_TOKEN');
  const cfg = join(tmpdir(), `reven-cf-${process.pid}.cfg`);
  // التوكن في ملف الإعداد: الأمر نفسه بيبان في ps، والملف بيتشال بعد النداء.
  writeFileSync(cfg, `header = "Authorization: Bearer ${token}"\n`, { mode: 0o600 });
  try {
    const out = execFileSync('curl', [
      '-s', '-S', '--max-time', String(timeout),
      '-X', 'POST',
      '-K', cfg,
      '-H', 'Content-Type: application/octet-stream',
      '--data-binary', `@${path}`,
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${CF_MODEL}`,
    ], { timeout: (timeout + 30) * 1000, maxBuffer: 32 * 1024 * 1024 }).toString('utf8');
    let json = null;
    try { json = JSON.parse(out); } catch { throw new Error(`رد مش مفهوم من Cloudflare: ${out.slice(0, 120)}`); }
    if (json.success === false || (json.errors && json.errors.length)) {
      throw new Error(`Cloudflare رفض: ${String(json.errors?.[0]?.message || 'سبب مش معروف').slice(0, 160)}`);
    }
    const text = String(json.result?.text || '');
    return { text, words: Number(json.result?.word_count || 0) };
  } finally {
    try { rmSync(cfg, { force: true }); } catch { /* مش قاتل */ }
  }
}

/**
 * يحوّل مقاطع لمقاطع نص، ويقف عند السقف.
 * upload قابل للاستبدال عشان الاختبارات ما تكلّمش الشبكة.
 */
export function transcribeChunks(paths, { cap, file, today, upload = uploadChunk, log = () => {} } = {}) {
  const parts = [];
  let minutes = 0;
  let spent = 0;
  let truncated = false;
  for (const p of paths) {
    const sec = chunkSeconds(p);
    const mins = sec / 60;
    const ok = takeBudget({ minutes: mins, cap, file, today });
    if (!ok.ok) {
      truncated = true;
      log(`⏸️ تحويل الصوت: السقف اليومي ${cap} دقيقة — وقفت عند ${ok.used.toFixed(1)} دقيقة (فاضل ${ok.remaining.toFixed(1)})`);
      break;
    }
    const r = upload(p);
    spent += 1;
    minutes += mins;
    const t = String(r?.text || '').trim();
    if (t) parts.push(t);
  }
  return { text: parts.join('\n'), chunks: spent, minutes: Number(minutes.toFixed(2)), truncated };
}

/**
 * المدخل الرئيسي: بايتات فيديو/صوت -> نص.
 * بيرمي لو التحويل مقفول أو المزوّد مش مضبوط — النداء هو اللي بيقرر.
 */
export function transcribeAudio(buffer, { ext = 'mp4', env = process.env, log = () => {}, upload, today } = {}) {
  if (!transcribeEnabled(env)) throw new Error('تحويل الصوت مقفول (TRANSCRIBE مش مفعّل)');
  const dir = mkdtempSync(join(tmpdir(), 'reven-stt-'));
  const input = join(dir, `in.${String(ext || 'mp4').toLowerCase()}`);
  try {
    writeFileSync(input, buffer);
    return runTranscribe(input, { env, log, upload, today, dir });
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* مش قاتل */ }
  }
}

/** نفس الحاجة لملف على الديسك: الفيديوهات الكبيرة (جيجا) ما تتحمّلش في الرام. */
export function transcribePath(inputPath, { env = process.env, log = () => {}, upload, today } = {}) {
  if (!transcribeEnabled(env)) throw new Error('تحويل الصوت مقفول (TRANSCRIBE مش مفعّل)');
  return runTranscribe(inputPath, { env, log, upload, today });
}

function runTranscribe(inputPath, { env = process.env, log = () => {}, upload, today, dir = null } = {}) {
  const cap = minutesCap(env);
  const file = budgetPath(env);
  const work = dir || mkdtempSync(join(tmpdir(), 'reven-stt-'));
  try {
    const chunks = splitAudio(inputPath, { dir: work });
    if (!chunks.length) throw new Error('مفيش صوت في الملف');
    const r = transcribeChunks(chunks, { cap, file, today, upload, log });
    if (!r.text) throw new Error(r.truncated ? `السقف اليومي (${cap} دقيقة) خلص قبل أي مقطع` : 'مفيش كلام مفهوم في الصوت');
    return { ...r, method: `whisper(${CF_MODEL.split('/').pop()})` };
  } finally {
    if (!dir) { try { rmSync(work, { recursive: true, force: true }); } catch { /* مش قاتل */ } }
  }
}
