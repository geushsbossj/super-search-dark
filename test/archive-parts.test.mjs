// الأرشيف الضخم بيتقرا على أجزاء: كل مرور يكمّل من اللي قبله.
//
// المشكلة اللي قبل كده: اختيار المداخل كان بيبدأ من أول الأرشيف كل مرة، فالملف
// اللي أكبر من سقف المرور كان بيتقرا منه نفس الجزء للأبد، والباقي ما يتفهرسش
// أبدًا — والمستخدم شايف "كل حاجة المفروض تكون مفهرسة". المؤشر هنا على مستوى
// المعالجة بس: الأرشيف الأصلي ما بيتغيّرش ولا بيتقسم على الديسك بتاع صاحبه.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// ⚠️ السقوف بتتقرا وقت تحميل الملف، فلازم تتحط قبل الاستيراد.
process.env.ARCHIVE_SLICE_FILES = '2';
const { extractArchiveAtPath, pickEntries, setSliceMode } = await import('../extractor/archive.mjs');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-parts-'));
const zip = join(work, 'big.zip');
try {
  // ٦ ملفات نصية، كل واحد فيه كلمة مختلفة عشان نعرف مين اتقرا.
  execFileSync('python3', ['-c', `
import zipfile
z = zipfile.ZipFile(${JSON.stringify(zip)}, 'w')
for k in range(6):
    z.writestr('f%d.txt' % k, 'محتوى رقم %d\\nسطر تاني %d\\n' % (k, k))
z.close()
`]);

  // ١) المؤشر: الجزء الأول ٢، وبعده ٢، وبعده ٢، وبعدهم مفيش حاجة.
  setSliceMode(true);
  const items = [];
  for (let k = 0; k < 6; k += 1) items.push({ name: `f${k}.txt`, size: 40, folder: false });
  const p0 = pickEntries(items, { from: 0 });
  const p1 = pickEntries(items, { from: p0.next });
  const p2 = pickEntries(items, { from: p1.next });
  const p3 = pickEntries(items, { from: p2.next });
  ok('الجزء الأول ٢ مداخل', p0.count === 2 && p0.names[0] === 'f0.txt', JSON.stringify(p0));
  ok('الجزء التاني بيكمّل مش بيرجع للأول', p1.names[0] === 'f2.txt', JSON.stringify(p1.names));
  ok('الجزء التالت', p2.names[0] === 'f4.txt', JSON.stringify(p2.names));
  ok('بعد آخر مدخل مفيش حاجة', p3.count === 0 && p3.next === 6, JSON.stringify(p3));
  ok('المؤشر مش بيتعدّى عدد المداخل', pickEntries(items, { from: 99 }).next === 6, 'cursor overflow');
  setSliceMode(false);

  // ٢) الاستخراج نفسه: جزء من النص، وبعده الجزء اللي بعده، والاتنين مختلفين.
  const a = extractArchiveAtPath({ path: zip, ext: 'zip', selective: true, slice: true, fromIndex: 0 });
  const b = extractArchiveAtPath({ path: zip, ext: 'zip', selective: true, slice: true, fromIndex: a.nextIndex });
  ok('المرور الأول قال المؤشر اللي بعده', a.nextIndex === 2 && a.entriesTotal >= 6, JSON.stringify({ next: a.nextIndex, total: a.entriesTotal }));
  ok('المرور الأول قرا أول ملفين', a.text.includes('رقم 0') && !a.text.includes('رقم 4'), JSON.stringify(a.text).slice(0, 120));
  ok('المرور التاني قرا اللي بعده', b.text.includes('رقم 2') && !b.text.includes('رقم 0'), JSON.stringify(b.text).slice(0, 120));
  // آخر جزء: بيقرا الباقي، والمرور اللي بعده مالوش حاجة يقراها (المؤشر وقف على
  // آخر مدخل — مش رجع للأول).
  const c = extractArchiveAtPath({ path: zip, ext: 'zip', selective: true, slice: true, fromIndex: 4 });
  ok('آخر جزء قرا مداخل جديدة', c.text.length > 0 && !c.text.includes('رقم 0') && c.nextIndex > 4, JSON.stringify({ text: c.text.slice(0, 60), next: c.nextIndex }));
  ok('المرور اللي بعده مالوش حاجة', c.nextIndex >= 6, JSON.stringify({ next: c.nextIndex, total: c.entriesTotal }));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
