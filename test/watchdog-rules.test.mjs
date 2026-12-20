// قاعدة "أطرش": الحالات اللي لازم تقوّم البوت واللي لازم تسيبه.
import { deafVerdict, stackedCancels, overrunVerdict } from '../runner/watchdog-rules.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// لسه بيقلع: مفيش حكم حتى لو poll.json مش موجود
ok('تشغيل عمره ٥ دقايق = مش أطرش', deafVerdict({ pollPresent: false, pending: 5, runAgeSec: 300 }).deaf === false);
ok('تشغيل عمره ٢٥ دقيقة ومفيش poll.json ومستني = أطرش', deafVerdict({ pollPresent: false, pending: 5, runAgeSec: 1500 }).deaf === true);
ok('poll.json قديم ٢٠ دقيقة ومستني = أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 1200, pollState: 'ok', pending: 3, runAgeSec: 3600 }).deaf === true);
ok('poll.json جديد = مش أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 60, pollState: 'ok', pending: 3, runAgeSec: 3600 }).deaf === false);
ok('مفيش تحديثات مستنية = مش أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 3000, pending: 0, runAgeSec: 3600 }).deaf === false);
ok('البوت سجّل deaf بنفسه = أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 60, pollState: 'deaf', pollSilentSec: 1800, pending: 4, runAgeSec: 3600 }).deaf === true);
ok('الرقم مش مقروء = مش أطرش (مش بنخمّن)', deafVerdict({ pollPresent: true, pollAgeSec: 60, pending: null, runAgeSec: 3600 }).deaf === false);

// ── التشغيلات المكدّسة ──
const nowMs = Date.parse('2026-12-20T00:40:00Z');
const runs = [
  { id: 1, created_at: '2026-12-19T23:44:00Z' }, // ٥٦ دقيقة
  { id: 2, created_at: '2026-12-20T00:24:00Z' }, // ١٦ دقيقة
  { id: 3, created_at: '2026-12-20T00:29:00Z' }, // الأحدث
];
const c = stackedCancels(runs, nowMs, { minAgeMin: 20 });
ok('بيقفل القديم المكدّس بس', c.length === 1 && c[0].id === 1, JSON.stringify(c));
ok('بيسجّل العمر', c[0] && c[0].ageMin === 56, JSON.stringify(c[0]));
ok('الأحدث عمره ما بيتقفل', stackedCancels([{ id: 9, created_at: '2026-12-19T00:00:00Z' }], nowMs).length === 0);

// ⚠️ المستنّي مش بيتقفل: البوت بيقعد ساعات، فأي dispatch بيستنى بيعدّي عليه
// ٢٠ دقيقة قبل ما يبدأ — وقفله بيضيّع الشغل من غير ما يحل أي تعارض.
const queued = [
  { id: 11, created_at: '2026-12-19T23:30:00Z', status: 'queued' },
  { id: 12, created_at: '2026-12-20T00:35:00Z', status: 'in_progress' },
];
const qc = stackedCancels(queued, nowMs, { minAgeMin: 20 });
ok('المستنّي القديم ما بيتقفلش', !qc.some((x) => x.id === 11), JSON.stringify(qc));
ok('الشغال القديم اللي مش الأحدث بيتقفل', stackedCancels([
  { id: 21, created_at: '2026-12-19T23:00:00Z', status: 'in_progress' },
  { id: 22, created_at: '2026-12-20T00:35:00Z', status: 'in_progress' },
], nowMs, { minAgeMin: 20 }).map((x) => x.id).join(',') === '21', 'مش صح');
ok('مستنّي أحدث من الشغال بيحمي نفسه', stackedCancels([
  { id: 31, created_at: '2026-12-19T23:00:00Z', status: 'in_progress' },
  { id: 32, created_at: '2026-12-20T00:35:00Z', status: 'queued' },
], nowMs, { minAgeMin: 20 }).length === 1, 'الأحدث المستنّي اتحمى');


// ── تشغيل عدّى ميزانيته ──
{
  const start = 1_000_000_000_000; // ms
  const H = 3600 * 1000;
  let v = overrunVerdict({ nowMs: start + 2 * H, startedMs: start, budgetSec: 5 * 3600, status: 'in_progress' });
  ok('جوه الميزانية = مش بيتقفل', v.kill === false, v.why);

  v = overrunVerdict({ nowMs: start + 6 * H, startedMs: start, budgetSec: 5 * 3600, status: 'in_progress' });
  ok('عدّى الميزانية + المرجح = بيتقفل', v.kill === true, v.why);

  v = overrunVerdict({ nowMs: start + 6 * H, startedMs: start, budgetSec: 0, status: 'in_progress' });
  ok('من غير ميزانية مسجّلة = مش بيتقفل', v.kill === false, v.why);

  v = overrunVerdict({ nowMs: start + 6 * H, startedMs: start, budgetSec: 5 * 3600, status: 'queued' });
  ok('تشغيل لسه ما بدأش = مش بيتقفل', v.kill === false, v.why);

  v = overrunVerdict({ nowMs: start + 5 * H + 5 * 60 * 1000, startedMs: start, budgetSec: 5 * 3600, status: 'in_progress' });
  ok('عدّى ٥ دقايق بس = لسه جوه المرجح', v.kill === false, v.why);
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);