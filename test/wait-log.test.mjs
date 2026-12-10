// سطر انتظار دوري طول ما getFile معلّق، وبيقف أول ما الطلب يخلص.
import { withWaitLog } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

let ticks = 0;
// الحد الأدنى للفاصل ثانية واحدة (عشان ما يغرقش اللوج)
const slow = new Promise((r) => setTimeout(() => r('done'), 2300));
const got = await withWaitLog(slow, () => { ticks += 1; }, 1000);
ok('النتيجة راجعة زي ما هي', got === 'done');
ok('اتنادى أكتر من مرة وهو مستني', ticks >= 2, String(ticks));

const before = ticks;
await withWaitLog(Promise.resolve('x'), () => { ticks += 1; }, 1000);
ok('طلب خلص بسرعة: مفيش نداء', ticks === before, String(ticks - before));

ok('من غير دالة: بيرجع النتيجة', (await withWaitLog(Promise.resolve(7), null)) === 7);

// دالة بترمي: ما تكسرش الطلب
const r2 = await withWaitLog(new Promise((r) => setTimeout(() => r('ok'), 1100)), () => { throw new Error('لوج واقع'); }, 1000);
ok('دالة اللوج لو وقعت ما تكسرش الطلب', r2 === 'ok');

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
