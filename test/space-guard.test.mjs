// حجز المساحة: 20 تنزيل ما ياخدوش نفس الرقم ويخلصوا الديسك.
import { createSpaceGuard, SPACE_FLOOR_BYTES } from '../runner/space-guard.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const GB = 1024 ** 3;

// ديسك 115 جيجا، أرضية 12 جيجا، وطلبين كل واحد 50 جيجا
let free = 115 * GB;
let clock = 0;
const guard = createSpaceGuard({ freeBytes: () => free, floorBytes: 12 * GB, maxWaitMs: 10000, sleep: async (ms) => { clock += ms; }, now: () => clock });

ok('الأول بياخد مكان', await guard.reserve(50 * GB));
ok('المحجوز اتسجل', guard.reserved === 50 * GB, String(guard.reserved));
const second = await guard.reserve(50 * GB); // 115 - 50 - 50 = 15 > 12 → المفروض يعدّي
ok('التاني كمان بيعدّي (لسه فيه 15 جيجا فوق الأرضية)', second);
ok('المحجوز 100', guard.reserved === 100 * GB, String(guard.reserved));
const third = await guard.reserve(50 * GB); // 115 - 100 - 50 < 12 → يستنى ويفشل
ok('التالت بيستنى وبعدين يفشل', third === false);
guard.release(100 * GB);
ok('بعد التحرير المحجوز صفر', guard.reserved === 0, String(guard.reserved));
ok('وبعدها يقدر يحجز تاني', await guard.reserve(50 * GB));

// المساحة بترجع في النص: بيستنى ويعدّي
let free2 = 5 * GB; let clock2 = 0;
const g2 = createSpaceGuard({ freeBytes: () => free2, floorBytes: 1 * GB, maxWaitMs: 10000, sleep: async () => { clock2 += 2000; free2 += 10 * GB; }, now: () => clock2 });
ok('بيستنى لحد ما المساحة تيجي', await g2.reserve(8 * GB));

// مساحة مش معروفة: ما نمنعش شغل
const g3 = createSpaceGuard({ freeBytes: () => Number.POSITIVE_INFINITY, floorBytes: 1 * GB });
ok('مساحة مش معروفة = ما نمنعش', await g3.reserve(999 * GB));

ok('الأرضية الافتراضية 25 جيجا', SPACE_FLOOR_BYTES === 25 * GB, String(SPACE_FLOOR_BYTES));

// الأرضية بتحفظ: الحارس بيفك النسخ المحفوظة بدل ما يستنى على الفاضي ويخلّي
// الملف يتخطى "مفيش مساحة". ده اللي كان بيحصل في التشغيل الطويل.
let free4 = 10 * GB;
let clock4 = 0;
let reaped = 0;
const g4 = createSpaceGuard({
  freeBytes: () => free4,
  floorBytes: 25 * GB,
  maxWaitMs: 10000,
  sleep: async (ms) => { clock4 += ms; },
  now: () => clock4,
  reap: async (need) => { reaped += 1; free4 += 30 * GB; },
});
ok('بيفك النسخ ويعدّي بدل ما يتخطى', await g4.reserve(4 * GB));
ok('النسخ اتفكت مرة واحدة', reaped === 1, String(reaped));
ok('الفاضي فوق الأرضية بعد الفك', free4 - g4.reserved >= 25 * GB, String(free4));

// لو الفك مش كافي: بيستنى وبعدين يفشل (ما بيلفّش للأبد)
let free5 = 5 * GB;
let clock5 = 0;
const g5 = createSpaceGuard({
  freeBytes: () => free5,
  floorBytes: 25 * GB,
  maxWaitMs: 6000,
  sleep: async () => { clock5 += 2000; },
  now: () => clock5,
  reap: async () => {},
});
ok('فك مش كافي = فشل بعد الوقت', (await g5.reserve(9 * GB)) === false);

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
