// الحارس المستقل بيقفل التشغيل السليم لما النبضة تعدّي الحد. النبضة بقت
// بتتاخد من الأحدث بين الداتابيز وملف النبضة، والحد 10 دقايق.
import { pickHeartbeat, isStale } from '../runner/heartbeat-signal.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

ok('بياخد الأحدث (ملف أحدث)', pickHeartbeat(1000, 1500) === 1500);
ok('بياخد الأحدث (داتابيز أحدث)', pickHeartbeat(1600, 1500) === 1600);
ok('مفيش ملف: الداتابيز', pickHeartbeat(1600, 0) === 1600);
ok('مفيش داتابيز: الملف', pickHeartbeat(0, 1600) === 1600);
ok('مفيش ولا واحد: صفر', pickHeartbeat(0, 0) === 0);

ok('نبضة جديدة = مش ميت', !isStale(10000, 9700, 600));
ok('5 دقايق: مش ميت بالحد الجديد، وكان ميت بالحد القديم', !isStale(10000, 9700, 600) && isStale(10000, 9700, 240));
ok('11 دقيقة: ميت', isStale(10000, 9340, 600));
ok('مفيش نبضة: ميت', isStale(10000, 0, 600));

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
