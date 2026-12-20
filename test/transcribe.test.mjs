// تحويل الصوت لنص: مقفول افتراضيًا، وبيصرف فلوس، فالسقف هو اللي بيتختبر هنا.
// مفيش شبكة في الاختبار: الرفع بيتستبدل بدالة.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribeEnabled, minutesCap, takeBudget, transcribeChunks, splitAudio, transcribeAudio } from '../extractor/transcribe.mjs';
import { extractText } from '../extractor/extract-text.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'reven-stt-test-'));
const budget = join(dir, 'budget.json');

// ── مقفول افتراضيًا ──
check('مقفول من غير مفتاح', transcribeEnabled({}) === false, 'اتفتح لوحده');
check('مقفول بمفتاح من غير حساب', transcribeEnabled({ TRANSCRIBE: '1' }) === false, 'اتفتح');
check('مفتوح بالمفتاح والحساب', transcribeEnabled({ TRANSCRIBE: '1', CF_ACCOUNT_ID: 'a', CF_API_TOKEN: 't' }) === true, 'فضل مقفول');
check('سقف افتراضي صغير', minutesCap({}) === 30, minutesCap({}));
check('السقف بيتظبط من البيئة', minutesCap({ TRANSCRIBE_MINUTES_PER_DAY: '90' }) === 90, 'مش بيتظبط');
check('السقف بيتقص عند ٦٠٠', minutesCap({ TRANSCRIBE_MINUTES_PER_DAY: '99999' }) === 600, 'مفيش حد أقصى');

// ── السقف اليومي ──
rmSync(budget, { force: true });
const d1 = '2026-12-20';
check('أول صرف مسموح', takeBudget({ minutes: 10, cap: 30, file: budget, today: d1 }).ok === true, 'اتمنع');
check('التاني مسموح (٢٠ من ٣٠)', takeBudget({ minutes: 10, cap: 30, file: budget, today: d1 }).ok === true, 'اتمنع');
const third = takeBudget({ minutes: 15, cap: 30, file: budget, today: d1 });
check('اللي هيعدي السقف ممنوع', third.ok === false && third.remaining === 10, JSON.stringify(third));
check('الفاضي بيتحسب صح', takeBudget({ minutes: 10, cap: 30, file: budget, today: d1 }).ok === true, 'الحد بالظبط اتمنع');
check('بعد الحد مفيش فاضي', takeBudget({ minutes: 1, cap: 30, file: budget, today: d1 }).ok === false, 'سمح بالزيادة');
check('يوم جديد بيصفّر', takeBudget({ minutes: 25, cap: 30, file: budget, today: '2026-12-21' }).ok === true, 'اليوم الجديد ما صفّرش');

// ── المقاطع: يتوقف عند السقف ──
const audio = join(dir, 'tone.wav');
try {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', audio], { timeout: 60_000 });
} catch { /* لو ffmpeg مش موجود الاختبار اللي بعده بيتخطى */ }
const chunks = (() => { try { return splitAudio(audio, { dir: join(dir, 'split'), chunkSeconds: 30 }); } catch { return []; } })();
check('التقسيم طلّع مقطع واحد لملف ٨ ثواني', chunks.length === 1, `${chunks.length}`);

const seen = [];
const fakeUpload = (p) => { seen.push(p); return { text: `مقطع ${seen.length}` }; };
rmSync(budget, { force: true });
const r1 = transcribeChunks([...chunks, ...chunks, ...chunks], { cap: 30, file: budget, today: d1, upload: fakeUpload });
check('كل المقاطع اتحولت والسقف فاضي', r1.chunks === 3 && r1.truncated === false, JSON.stringify(r1));
check('النص متجمّع بالترتيب', r1.text.split('\n').length === 3, r1.text);

rmSync(budget, { force: true });
const r2 = transcribeChunks([...chunks, ...chunks, ...chunks], { cap: 0.2, file: budget, today: d1, upload: fakeUpload });
check('السقف الصغير بيوقف بعد مقطع واحد', r2.chunks === 1 && r2.truncated === true, JSON.stringify(r2));

// ── الملف الصوتي في الاستخراج: مقفول = رسالة واضحة ──
let msg = '';
try { extractText({ buffer: Buffer.from('RIFF0000WAVE'), ext: 'mp3' }); } catch (e) { msg = String(e.message || e); }
check('ملف صوتي من غير تفعيل بيفضل زي الأول (مش بيرمي تحويل)', !/تحويل الصوت/.test(msg), msg);

// ── التحويل الكامل (ffmpeg حقيقي، رفع مزيّف) ──
try {
  rmSync(budget, { force: true });
  const buf = execFileSync('cat', [audio], { maxBuffer: 64 * 1024 * 1024 });
  const full = transcribeAudio(buf, {
    ext: 'wav',
    env: { TRANSCRIBE: '1', CF_ACCOUNT_ID: 'a', CF_API_TOKEN: 't', TRANSCRIBE_BUDGET: budget, TRANSCRIBE_CHUNK_SECONDS: '30' },
    upload: () => ({ text: 'محاضرة تجريبية' }),
  });
  check('التحويل رجّع نص', /محاضرة/.test(full.text), full.text);
  check('الطريقة مكتوبة في النتيجة', /^whisper\(/.test(full.method), full.method);
  check('الدقايق محسوبة', full.minutes > 0 && full.minutes < 1, `${full.minutes}`);
} catch (err) {
  check('التحويل الكامل اشتغل', false, String(err.message || err).slice(0, 120));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
