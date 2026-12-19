// التغطية الكاملة: الكلمة اللي في آخر ملف لازم توصل لقطتها.
//
// اللي حصل فعلًا (١٩ ديسمبر): خريطة الكلمات وقفت عند ٤ مليون مدخل وغطّت
// ٣٣٢ ملف من ٧٧٢. الكلمات اللي جاية بعد السقف ملهاش أي طريق لقطعها، فالبحث
// بيرجّع صفر لملف موجود ومتخزّن. الاختبار ده بيبني فهرس أكبر من السقف القديم
// ويتأكد إن كلمة في آخر قطعة بتوصل — وبيسجّل الذاكرة والزمن.
import { createWordIndexStore, wordsOf } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const PIECES = 300;
const PER = 14000;              // ٣٠٠ × ١٤٠٠٠ = ٤.٢ مليون مدخل — فوق السقف القديم
const store = createWordIndexStore({ log: () => {} });

const t0 = Date.now();
for (let p = 0; p < PIECES; p += 1) {
  const words = [];
  for (let i = 0; i < PER; i += 1) words.push(`ماده${p}درس${i}`);
  // القطعة الأخيرة فيها الكلمة اللي البحث بيدوّر عليها
  if (p === PIECES - 1) words.push('الفصل');
  // كل قطعة = ملف لوحده: ده الشكل اللي الشغل الحقيقي بيمشي بيه (uids من
  // جدول files جوه القطعة)، والدقة على مستوى الملف مش الحزمة.
  store.addPiece(p, words, [`file-${p}`]);
}
const buildMs = Date.now() - t0;

const entries = store.words();
ok('الفهرس عدّى السقف القديم (٤ مليون مدخل)', entries > 4_000_000, `${entries}`);
ok('مفيش قطع ناقص في الفهرس', store.truncated() === false, 'truncated');
ok('كل القطع مسجّلة', store.size() === PIECES, String(store.size()));

// أول استعلام بعد بناء طويل بيدفع ترتيب المصفوفة مرة واحدة؛ القياس على
// الاستعلام العادي (اللي المستخدم بيشوفه).
store.piecesFor('تسخين');
const t1 = Date.now();
const hit = store.piecesFor('الفصل');
const queryMs = Date.now() - t1;
ok('الكلمة في آخر قطعة بتوصل لقطتها', hit instanceof Set && hit.has(PIECES - 1), String(hit && [...hit]));
ok('البحث مش بيرجّع قطع غلط', hit instanceof Set && hit.size === 1, String(hit && [...hit]));
ok('زمن الاستعلام تحت ٥٠ مللي', queryMs < 50, `${queryMs} مللي`);

// كلمة من أول قطعة لسه شغالة (مفيش انحياز للأول ولا للآخر)
const first = store.piecesFor('ماده0درس0');
ok('كلمة من أول قطعة بتوصل', first instanceof Set && first.has(0), String(first && [...first]));

const bytes = store._bytes();
const perEntry = bytes / Math.max(1, entries);
console.log(`  · ${entries} مدخل · ${(bytes / 1048576).toFixed(1)} ميجا · ${perEntry.toFixed(1)} بايت/مدخل · بناء ${buildMs} مللي · استعلام ${queryMs} مللي`);
ok('المدخل تحت ١٢ بايت', perEntry <= 12, `${perEntry.toFixed(1)}`);

// تغطية ٧٧٢ ملف بنفس الكثافة: تقدير مباشر من الرقم المقاس
const projected = entries * (772 / PIECES);
console.log(`  · تقدير ٧٧٢ ملف: ${(projected / 1e6).toFixed(1)} مليون مدخل · ${(projected * perEntry / 1048576).toFixed(0)} ميجا`);

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
