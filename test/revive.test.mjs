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
check('ما بيبعتش لو لسه فيه تشغيل قايم', /لسه فيه تشغيل قايم/.test(src), 'مفيش الحارس');
check('نفس مجموعة الحارس القديم', /group: reven-watchdog/.test(wf), 'مجموعة مختلفة');
check('عنده صلاحية actions', /actions: write/.test(wf), 'مفيش صلاحية');
check('كل قرار بيتطبع', (src.match(/say\(/g) || []).length >= 10, String((src.match(/say\(/g) || []).length));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
