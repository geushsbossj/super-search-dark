// /stats: الرقم الأول لازم يوصف تقدّم الفهرسة، مش حجم المكتبة.
// "الفهرس: 884 ملف" رقم ثابت (عدد ملفات القناة) وكان بيبان كأن الشغل واقف.
import { stats } from '../src/core/text.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const s = { total: 884, bytes: 450e9, done: 884, pending: 0, working: 0, failed: 0, categories: [], text: { done: 368, queued: 75, skipped: 12 }, lastTickAt: 0, lastTick: 'idle', lastError: '' };
const rq = { pending: { n: 114, bytes: 1 }, listed: { n: 377, bytes: 1 }, readFull: { n: 368, bytes: 1 }, skipped: { n: 12, bytes: 1 }, textNotInCorpus: { n: 0, bytes: 0 }, inCorpus: { n: 0, bytes: 0 } };

const withRq = stats(s, 0, rq);
check('السطر الأول تقدّم الفهرسة', withRq.startsWith('الفهرسة: 368 ملف مقروء'), withRq.split('\n')[0]);
check('فيه المتسجل بالأسماء', /377 متسجل بالأسماء/.test(withRq));
check('فيه اللي لسه ما اتلمسش', /114 لسه ما اتلمسش/.test(withRq));
check('حجم المكتبة سطر تاني', /من 884 ملف في القناة/.test(withRq));
check('حالات القراية مش التصنيف', /القراية: خلص/.test(withRq));

const withLines = stats(s, 0, rq, { lines: 1946755417, files: 660 });
check('عدّاد السطور جانب عدّاد الملفات', /1,946,755,417 سطر في 660 ملف/.test(withLines), withLines.split('\n')[1]);
check('السطور مش بديل عن الملفات', /368 ملف مقروء/.test(withLines.split('\n')[0]));

const withoutRq = stats(s, 0);
check('من غير rq لسه بيشتغل', /الفهرس: 884/.test(withoutRq), withoutRq.split('\n')[0]);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
