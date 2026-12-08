import { partOf, setStatus, setReason } from '../src/core/partsets.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const a = partOf('vidar_20251225.zip.001');
check('اسم المجموعة ورقم الجزء', a && a.base === 'vidar_20251225.zip' && a.index === 1, JSON.stringify(a));
check('ملف عادي مش جزء', partOf('notes.txt') === null, String(partOf('notes.txt')));
check('امتداد ثلاث أرقام في الآخر بس', partOf('a.2024.txt') === null, String(partOf('a.2024.txt')));
check('.000 مش جزء', partOf('x.zip.000') === null, String(partOf('x.zip.000')));

const incomplete = setStatus([
  { title: 'a.zip.001', size: 10, uid: 'u1' },
  { title: 'a.zip.002', size: 20, uid: 'u2' },
  { title: 'a.zip.004', size: 30, uid: 'u4' },
]);
check('ناقص .003', incomplete && incomplete.complete === false && incomplete.missing.join() === '.003', JSON.stringify(incomplete && incomplete.missing));
check('السبب بيقول الناقص بالظبط', setReason(incomplete) === 'مجموعة ناقصة: ناقص .003 (3 جزء موجود)', setReason(incomplete));
check('الحجم بيتجمع', incomplete.bytes === 60, String(incomplete.bytes));

const complete = setStatus([
  { title: 'b.rar.002', size: 2, uid: 'v2' },
  { title: 'b.rar.001', size: 1, uid: 'v1' },
]);
check('المجموعة الكاملة مبتقولش ناقص', complete.complete === true && setReason(complete) === '', JSON.stringify(complete.missing));
check('الترتيب بيتظبط بالرقم', complete.parts[0].index === 1 && complete.parts[1].index === 2, JSON.stringify(complete.parts.map((p) => p.index)));

const mixed = setStatus([
  { title: 'c.zip.001', size: 1 },
  { title: 'other.zip.001', size: 1 },
]);
check('مفيش خلط بين مجموعتين', mixed.parts.length === 1 && mixed.base === 'c.zip', JSON.stringify(mixed.parts.length));

check('قائمة فاضية', setStatus([]) === null, 'x');

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);

// العنوان الخام هو اللي فيه رقم الجزء؛ الاسم النضيف بيشيله
{
  const raw = partOf('vidar_20251225.zip.002');
  ok('الجزء بيتقري من العنوان الخام', raw && raw.base === 'vidar_20251225.zip' && raw.index === 2, JSON.stringify(raw));
  const clean = partOf('vidar 20251225 zip');
  ok('الاسم النضيف لوحده مش جزء', clean === null, JSON.stringify(clean));
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  ok('الكود بيجرّب العنوان الخام الأول', /partOf\(job\.title\)/.test(src));
}
