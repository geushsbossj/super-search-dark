// سطر الذاكرة في النبضة: أرقام ميجا مفهومة، من غير كسور.
import { memLine } from '../runner/mem-line.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const line = memLine({ rss: 4200 * 1024 * 1024, heapUsed: 1500 * 1024 * 1024, heapTotal: 2048 * 1024 * 1024 });
ok('بيقول الذاكرة', line.includes('ذاكرة 4200 ميجا'), line);
ok('وبيقول الهيم', line.includes('هيم 1500/2048'), line);
const z = memLine({ rss: 0, heapUsed: 0, heapTotal: 0 });
ok('أصفار ما بتكسرش', z === 'ذاكرة 0 ميجا · هيم 0/0', z);
const u = memLine({});
ok('قيم ناقصة ما بتكسرش', u.startsWith('ذاكرة 0 ميجا'), u);

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
