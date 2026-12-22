// الحارس التاني: قراره لازم يكون محافظ. الاختبار بيثبت إنه ما بيبعتش في
// أي حالة مش مؤكدة، وإنه بيقفل التشغيل العالق قبل ما يبعت.
//
// المنطق كله في runner/revive.mjs وبيشتغل بـfetch؛ الاختبار بيقرا الشرط من
// المصدر وبيتأكد إنه موجود بالشكل اللي اتفق عليه، عشان أي تغيير في الأرقام
// أو في ترتيب الخطوات يبان هنا.
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const src = readFileSync(new URL('../runner/revive.mjs', import.meta.url), 'utf8');
const wf = readFileSync(new URL('../.github/workflows/revive.yml', import.meta.url), 'utf8');

// الافتراضي في الكود اتغيّر لـ٤٠ دقيقة، والوركفلو بيبعت ٢٥ (STALE_SECONDS: '1500')
// صريح. المهم إن فيه افتراضي محافظ ومش أقل من اللي الوركفلو بيبعته.
const defM = src.match(/STALE_SECONDS = Number\(process\.env\.STALE_SECONDS \|\| (\d+) \* 60\)/);
check('الحد الافتراضي ٢٥ دقيقة على الأقل', Boolean(defM) && Number(defM[1]) >= 25, defM ? defM[1] : 'مش لاقي الافتراضي');
check('الـworkflow بيبعت 1500 ثانية', /STALE_SECONDS: '1500'/.test(wf), 'مش لاقي 1500');
check('نبضة مش مقروءة = مفيش إرسال', /age === null[\s\S]{0,200}return;/.test(src), 'مش محروس');
check('API مش راد = مفيش إرسال', /runs === null[\s\S]{0,200}return;/.test(src), 'مش محروس');
check('بيقفل العالق قبل الإرسال', src.indexOf('cancelRun') < src.indexOf('await dispatch()'), 'الترتيب غلط');
check('بيتأكد إن التشغيل اتخلق', /التشغيل اتخلق|مفيش تشغيل ظهر/.test(src), 'مفيش تأكيد');
// القاعدة اتغيّرت بالقصد: التشغيل اللي لسه «شغال» ونبضته ميّتة بيتقفل، ولو ما
// اتشالش بنبعت برضه. الحارس اللي لازم يفضل: لو البوت رجع حي، مفيش إرسال.
check('ما بيبعتش لو البوت رجع حي', /البوت رجع حي — مفيش إرسال/.test(src), 'مفيش الحارس');
check('نفس مجموعة الحارس القديم', /group: reven-watchdog/.test(wf), 'مجموعة مختلفة');
check('عنده صلاحية actions', /actions: write/.test(wf), 'مفيش صلاحية');
check('كل قرار بيتطبع', (src.match(/say\(/g) || []).length >= 10, String((src.match(/say\(/g) || []).length));


// ── الحالة اللي حصلت فعلًا في ٢٢ ديسمبر ──
// نبضة عمرها 1861 ثانية، وتشغيل البوت نفسه (50998573324) لسه «in_progress»،
// والقفل ما وصلش. القرار الصح: نبعت برضه، مش نستسلم.
// الملف بينفّذ main() عند التحميل، فبناخد الدالة من المصدر ونشغّلها لوحدها.
const planSrc = src.match(/export function revivePlan\([\s\S]*?\n\}/);
check('دالة القرار موجودة', Boolean(planSrc), 'مش لاقي revivePlan');
let revivePlan = () => 'missing';
if (planSrc) {
  const body = planSrc[0].replace('export function revivePlan', 'function revivePlan');
  revivePlan = new Function(`${body}; return revivePlan;`)();
}
const wedged = [{ id: 50998573324, status: 'in_progress' }];
check('النبضة 1861 والحد 1500 = عالق، بنقفل الأول',
  revivePlan({ age: 1861, staleSeconds: 1500, runs: wedged, botRunId: 50998573324 }) === 'cancel', '');
check('بعد القفل ولسه ظاهر = نبعت برضه',
  revivePlan({ age: 1861, staleSeconds: 1500, runs: wedged, botRunId: 50998573324, cancelled: true }) === 'dispatch-anyway', '');
check('مفيش تشغيل قايم = نبعت على طول',
  revivePlan({ age: 1861, staleSeconds: 1500, runs: [], botRunId: 50998573324 }) === 'dispatch', '');
check('نبضة جديدة = البوت حي، مفيش إرسال',
  revivePlan({ age: 40, staleSeconds: 1500, runs: wedged, botRunId: 50998573324 }) === 'alive', '');
check('نبضة مش مقروءة = مانعملش حاجة',
  revivePlan({ age: null, staleSeconds: 1500, runs: wedged }) === 'skip-unknown', '');
check('تشغيل مش بتاع البوت مايتقفلش',
  revivePlan({ age: 1861, staleSeconds: 1500, runs: [{ id: 999, status: 'in_progress' }], botRunId: 50998573324 }) === 'dispatch', '');

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
