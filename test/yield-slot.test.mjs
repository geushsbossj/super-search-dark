// تشغيل فاضي بيمنع أي تشغيل تاني من إنه يبدأ (المجموعة واحدة). القاعدة:
// طابور فاضي + مفيش شغل من مدة + فيه تشغيل مستني = سلّم الدور واخرج.
import { waitingRun } from '../src/core/chain.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// نفس شرط التسليم في gha.mjs، مكتوب هنا كدالة نقية عشان يتست.
function yieldDecision({ idleMs, idleLimitMs, pending = 0, queued = 0, listed = 0, runs = [], selfId = 0 }) {
  if (idleMs < idleLimitMs) return 'busy';
  if (Number(pending) + Number(queued) + Number(listed) > 0) return 'busy';
  const w = waitingRun(runs, selfId);
  if (!w) return 'stay';
  return `yield:${w.id}`;
}

const waiting = [{ id: 900, status: 'pending' }, { id: 10, status: 'in_progress' }];

ok('لسه فيه شغل: مفيش تسليم', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, pending: 3, runs: waiting, selfId: 10 }) === 'busy');
ok('فيه ملف مقروء دلوقتي (queued): مفيش تسليم', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, queued: 1, runs: waiting, selfId: 10 }) === 'busy');
ok('فيه متسجل بالأسماء: مفيش تسليم', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, listed: 2, runs: waiting, selfId: 10 }) === 'busy');
ok('لسه ما عدّتش المدة: مفيش تسليم', yieldDecision({ idleMs: 60e3, idleLimitMs: 600e3, runs: waiting, selfId: 10 }) === 'busy');
ok('فاضي ومفيش مستني: يفضل شغال', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, runs: [{ id: 10, status: 'in_progress' }], selfId: 10 }) === 'stay');
ok('فاضي وفيه مستني: بيسلّم', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, runs: waiting, selfId: 10 }) === 'yield:900');
ok('ما بيسلّمش لتشغيل نفسه', yieldDecision({ idleMs: 3600e3, idleLimitMs: 600e3, runs: [{ id: 10, status: 'pending' }], selfId: 10 }) === 'stay');

// والسطر اللي بيتكتب لازم يقول إنه خروج مقصود مش انهيار
const src = (await import('node:fs')).readFileSync(new URL('../runner/gha.mjs', import.meta.url), 'utf8');
ok('السطر بيقول إنه تسليم دور مش انهيار', /بسلّمله وأخرج \(مش انهيار\)/.test(src), 'مفيش سطر');
ok('وبيسجّل آخر لحظة شغل', /lastWorkAt = Date\.now\(\)/.test(src), 'مفيش');

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
