// النسخ المحفوظة: تتسجل، وتتفك الأكبر الأول لما المساحة تقل، وما تتلمسش لو مش محتاجة.
import { createRetainedCopies } from '../runner/retained.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const GB = 1024 ** 3;
const MB = 1024 ** 2;

const dropped = [];
const reg = createRetainedCopies({ drop: async (p) => { dropped.push(p); return true; } });

reg.keep('/tmp/a', 4 * GB);
reg.keep('/tmp/b', 2 * GB);
reg.keep('/tmp/c', 1 * GB);
ok('السجل فيه 3 نسخ', reg.count === 3, String(reg.count));
ok('إجمالي البايتات', reg.bytes === 7 * GB, String(reg.bytes));

const zero = await reg.reap(0);
ok('مش محتاجين مساحة: مفيش مسح', zero.n === 0 && dropped.length === 0);

const r1 = await reg.reap(3 * GB);
ok('فك 3 جيجا: نسخة واحدة كبيرة كفاية', r1.n === 1 && r1.freed === 4 * GB, JSON.stringify(r1));
ok('اللي اتشال هو الأكبر', dropped[0] === '/tmp/a', String(dropped[0]));
ok('الباقي 2 نسخ', reg.count === 2, String(reg.count));
ok('الأكبر اتشال من السجل', !reg.has('/tmp/a'));

const r2 = await reg.reap(5 * GB);
ok('طلب أكبر من المتاح: بيمسح الباقي كله', r2.n === 2 && r2.freed === 3 * GB, JSON.stringify(r2));
ok('السجل فضى', reg.count === 0, String(reg.count));

// مسح بيفشل: ما بنحسبهوش كمساحة اتفكت
const reg2 = createRetainedCopies({ drop: async () => false });
reg2.keep('/tmp/x', 5 * GB);
const r3 = await reg2.reap(1 * GB);
ok('مسح فشل ما بيتحسبش', r3.n === 0 && r3.freed === 0, JSON.stringify(r3));

// مسح بيرمي: ما بيوقعش
const reg3 = createRetainedCopies({ drop: async () => { throw new Error('busy'); } });
reg3.keep('/tmp/y', 1 * GB);
const r4 = await reg3.reap(1 * GB);
ok('مسح بيرمي ما بيوقعش الشغل', r4.n === 0, JSON.stringify(r4));

// forget: النسخة اللي اتشالت بمزاجها ما تتلمسش تاني
const reg4 = createRetainedCopies({ drop: async () => true });
reg4.keep('/tmp/z', 1 * GB);
reg4.forget('/tmp/z');
ok('بعد forget مفيش نسخ', reg4.count === 0);

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
