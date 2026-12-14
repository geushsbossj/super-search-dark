// سطور التشخيص: تقاطع الحالتين وأسباب الفشل.
//
// السبب: «خلص 759» و«مقروء 157» كانوا بيتقروا كإن ٦٠٠ ملف مضروب عليهم خلص
// وهم ما اتقروش. السطر الأول بيوضّح إن «خلص» معناها شغل الاستخراج (ومرحلة
// الأسماء بتخلّص برضه)، والتاني بيجمّع أسباب الفشل بالعدد.
import { crossTabLine, failuresLine, failureSamples } from '../runner/progress.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const l1 = crossTabLine([{ status: 'done', text_status: 'listed', n: 601 }, { status: 'done', text_status: 'done', n: 157 }, { status: 'failed', text_status: 'listed', n: 96 }], 2);
check('التفصيل بياخد الحد', l1.includes('done+listed 601') && !l1.includes('failed+listed'), l1);
check('التفصيل بيقول مفيش لو فاضي', crossTabLine([]).includes('مفيش'), crossTabLine([]));

const rows = [
  { extract_error: 'wrong file_id or the file is temporarily unavailable', size: 100e6 },
  { extract_error: 'wrong file_id or the file is temporarily unavailable', size: 50e6 },
  { extract_error: 'password protected', size: 10e6 },
];
const tag = (m) => (/wrong file_id/.test(String(m)) ? 'مش متاح' : /password/.test(String(m)) ? 'باسورد' : 'تاني');
const l2 = failuresLine(rows, tag);
check('الفشل متجمّع بالعدد', l2.includes('مش متاح 2') && l2.includes('باسورد 1'), l2);
check('الفشل بيقول الإجمالي', l2.includes('فشل 3 ملف'), l2);
check('الفشل بيقول الميجا', l2.includes('143 ميجا'), l2);
check('مفيش فشل = بيقول مفيش', failuresLine([]).includes('مفيش'), failuresLine([]));

// عيّنة الأخطاء: النص بيتنضّف من أسماء الملفات والمسارات قبل الطبع
{
  const sample = failureSamples([
    '7z: cannot open file كورس المونتاج.zip',
    'ENOENT: /home/runner/work/_temp/tba/12345/ملف.pdf',
    '7z: cannot open file كورس المونتاج.zip',
    'timeout after 300s',
  ], 6);
  check('اسم الملف بيتشال', !sample.includes('.zip') && !sample.includes('كورس المونتاج'), sample);
  check('المسار بيتشال', !sample.includes('/home/runner'), sample);
  check('المكرر بيتشال', (sample.match(/timeout after 300s/g) || []).length === 1, sample);
  check('بيقول عدد العيّنة', sample.includes('عيّنة 3'), sample);
  check('فاضي = مفيش', failureSamples([]).includes('مفيش'), failureSamples([]));
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
