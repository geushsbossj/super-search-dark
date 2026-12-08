import { replanUnsupported, wasSkippedForType, UNSUPPORTED_REASON_PREFIX } from '../src/core/replan.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

check('سبب "نوع مش مدعوم" بيتعرف', wasSkippedForType('نوع مش مدعوم (zip)') === true, 'x');
check('سبب "مفيش نص مفهوم" مش نوع', wasSkippedForType('مفيش نص مفهوم جوه الملف') === false, 'x');
check('سبب فاضي مش نوع', wasSkippedForType('') === false && wasSkippedForType(null) === false, 'x');
check('البادئة زي ما هي', UNSUPPORTED_REASON_PREFIX === 'نوع مش مدعوم', UNSUPPORTED_REASON_PREFIX);

const rows = [
  { uid: 'A', ext: 'zip', mime_type: 'application/zip', size: 1e9, extract_error: 'نوع مش مدعوم (zip)' },
  { uid: 'B', ext: 'rar', mime_type: 'application/x-rar', size: 2e9, extract_error: 'نوع مش مدعوم (rar)' },
  { uid: 'C', ext: '001', mime_type: '', size: 4e9, extract_error: 'نوع مش مدعوم (001)' },
  { uid: 'D', ext: 'exe', mime_type: 'application/x-msdownload', size: 1e6, extract_error: 'نوع مش مدعوم (exe)' },
  { uid: 'E', ext: 'zip', mime_type: 'application/zip', size: 1e9, extract_error: 'مفيش نص مفهوم جوه الملف' },
  { uid: 'F', ext: 'zip', mime_type: 'application/zip', size: 0, extract_error: 'نوع مش مدعوم (zip)' },
];
const plan = replanUnsupported(rows, Infinity);
check('اللي بقى مدعوم بس هو اللي بيرجع', plan.uids.join(',') === 'A,B,C', plan.uids.join(','));
check('exe لسه مرفوض', !plan.uids.includes('D'), plan.uids.join(','));
check('اللي اتخطّى لغياب النص مش بيرجع', !plan.uids.includes('E'), plan.uids.join(','));
check('حجم غير معروف مش بيرجع', !plan.uids.includes('F'), plan.uids.join(','));
check('مجموع البايتات صح', plan.bytes === 7e9, String(plan.bytes));
check('قايمة فاضية = مفيش حاجة', replanUnsupported([]).uids.length === 0, 'x');
check('حد الحجم بيتحترم', replanUnsupported(rows, 1.5e9).uids.join(',') === 'A', replanUnsupported(rows, 1.5e9).uids.join(','));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
