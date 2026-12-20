// سقف المحاولات للأخطاء اللي مش هتتحل بالتكرار.
//
// نسخة ناقصة على السيرفر المحلي (EMPTY_PART/SHORT) بترجع بنفس الحجم كل مرة.
// قبل كده كانت بتاخد ٤٨ محاولة × ١٥ ثانية = ١٢ دقيقة على الأقل لكل جزء،
// وده اللي وقّف الطابور. السقف هنا ٤.
import { withRetry } from '../src/adapters/tg-download.mjs';
import { errorTag } from '../runner/runtime.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const fast = { attempts: 48, delayMs: 1, fixedDelay: true };

async function countCalls(fn) {
  let calls = 0;
  let err = null;
  try {
    await withRetry(async () => { calls += 1; return fn(calls); }, fast);
  } catch (e) { err = e; }
  return { calls, err };
}

const empty = await countCalls(() => { throw new Error('الجزء 1 نزل 15.5 من 4194 ميجا EMPTY_PART'); });
check('EMPTY_PART بيتوقف بعد ٤ محاولات', empty.calls === 4 && /EMPTY_PART/.test(String(empty.err?.message)), `${empty.calls}`);

const short = await countCalls(() => { throw new Error('تنزيل ناقص SHORT 15/4194'); });
check('SHORT بيتوقف بعد ٤ محاولات', short.calls === 4, `${short.calls}`);

const idle = await countCalls(() => { throw new Error('IDLE التنزيل ساكت'); });
check('IDLE لسه بيتوقف بعد ٢ (زي الأول)', idle.calls === 2, `${idle.calls}`);

const wrong = await countCalls(() => { throw new Error('Bad Request: wrong file_id'); });
check('wrong file_id بيتوقف بعد ٣ (زي الأول)', wrong.calls === 3, `${wrong.calls}`);

const net = await countCalls((n) => { if (n < 6) throw new Error('ECONNRESET'); return 'ok'; });
check('عطل شبكة عادي بيكمّل لحد ما ينجح', net.calls === 6 && net.err === null, `${net.calls}`);

const hard = await countCalls(() => { throw new Error('نوع الملف مش مدعوم'); });
check('خطأ مش مؤقت بيطلع على طول', hard.calls === 1, `${hard.calls}`);

check('سبب EMPTY_PART باين في اللوج', errorTag('الجزء 1 نزل 15.5 من 4194 ميجا EMPTY_PART') === 'نسخة ناقصة على السيرفر', errorTag('EMPTY_PART'));
check('سبب SHORT برضه', errorTag('تنزيل ناقص SHORT 15/4194') === 'نسخة ناقصة على السيرفر', errorTag('SHORT'));

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
