// حارس القفل: تشغيل جديد ما يبدأش لو فيه تشغيل حي، ويبدأ لو اللي قبله ساكت.
import { lockDecision, STALE_SECONDS } from '../runner/run-lock.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const now = 1_800_000_000;

ok('مفيش نبضة: نبدأ', lockDecision({ prevBeat: 0, now }).take === true);
ok('مفيش نبضة: السبب free', lockDecision({ prevBeat: 0, now }).reason === 'free');
ok('نبضة عمرها دقيقة: ما نبدأش', lockDecision({ prevBeat: now - 60, now }).take === false);
ok('نبضة عمرها دقيقة: السبب alive', lockDecision({ prevBeat: now - 60, now }).reason === 'alive');
ok('نبضة عمرها 9:59: ما نبدأش', lockDecision({ prevBeat: now - (STALE_SECONDS - 1), now }).take === false);
ok('نبضة عمرها 10:00 بالظبط: نستلم القفل', lockDecision({ prevBeat: now - STALE_SECONDS, now }).take === true);
ok('نبضة عمرها 10:00: السبب stale', lockDecision({ prevBeat: now - STALE_SECONDS, now }).reason === 'stale');
ok('نبضة عمرها 28 دقيقة (اللي حصل النهاردة): نستلم القفل', lockDecision({ prevBeat: now - 28 * 60, now }).take === true);
ok('نبضة في المستقبل (ساعة الرانر ورا): ما نبدأش', lockDecision({ prevBeat: now + 120, now }).take === false);
ok('نبضة بايظة (نص): نبدأ', lockDecision({ prevBeat: 'خربان', now }).take === true);
ok('العمر بيتحسب بالثواني', lockDecision({ prevBeat: now - 28 * 60, now }).ageSec === 28 * 60);
ok('مفيش نبضة: العمر مش رقم', lockDecision({ prevBeat: 0, now }).ageSec === null);

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
