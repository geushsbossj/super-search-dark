// السلسلة كانت بتبعت خليفتها في نفس المجموعة، والبعثة بتلغي التشغيل المستني.
// النتيجة: تشغيل موجّه (ext:) يقعد مستني، والسلسلة تمسحه قبل ما يبدأ — وده
// حصل فعلًا مع 50993814166. القاعدة: فيه مستني = مانبعتش.
import { waitingRun } from '../src/core/chain.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const runs = [
  { id: 10, status: 'in_progress' },
  { id: 11, status: 'completed' },
];
ok('مفيش مستني: نبعت عادي', waitingRun(runs, 10) === null, JSON.stringify(waitingRun(runs, 10)));

const withPending = [{ id: 12, status: 'pending' }, ...runs];
const w = waitingRun(withPending, 10);
ok('فيه مستني: بنمسك رقمه', w && Number(w.id) === 12, JSON.stringify(w));

const withQueued = [{ id: 13, status: 'queued' }, ...runs];
ok('queued زي pending', Number(waitingRun(withQueued, 10)?.id) === 13, '');

const withWaiting = [{ id: 14, status: 'waiting' }, ...runs];
ok('waiting زي pending', Number(waitingRun(withWaiting, 10)?.id) === 14, '');

// التشغيل نفسه مايتحسبش مستني (لو حالته لسه pending في الـ API)
ok('نفس التشغيل مايتحسبش', waitingRun([{ id: 10, status: 'pending' }], 10) === null, '');

// الحالة بأرقام (الـ API بيرجّعها نص، بس نحرس الشكل)
ok('قايمة فاضية', waitingRun([], 10) === null && waitingRun(null, 10) === null, '');

// الأهم: لو فيه مستني، مش بنبعت — يعني مفيش تشغيل جديد بيتخلق بمسحه
ok('مش بنلمس المكتمل', waitingRun([{ id: 11, status: 'completed' }], 10) === null, '');

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
