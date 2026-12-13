// الاختيار بين القطع المرشّحة: بالبايتات والأصغر الأول، مش "أول N" ومش
// عيّنة متوزّعة.
//
// الحكاية: "أول ٦٠ قطعة" كانت شريحة من أول الفهرس (شكوى المستخدم)، فاتغيّرت
// لعيّنة متوزّعة. لما الفهرس كبر، العيّنة المتوزّعة بقت تختار قطع كبيرة
// متفرقة = ٦-١٢ جيجا للاستعلام. القاعدة الحالية: الأصغر الأول لحد سقف
// البايتات. الاختبار ده بيحرس إن الاختيار بيمشي على الدالة دي بالظبط، وإن
// التوزيع العشوائي القديم مش راجع بالغلط.
import { readFileSync } from 'node:fs';
import { pickPiecesByBytes } from '../runner/piece-pick.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const src = readFileSync(new URL('../runner/corpus.mjs', import.meta.url), 'utf8');
check('المسار الدقيق بيستخدم pickPiecesByBytes', /pickPiecesByBytes\(\{ candidates: cand/.test(src), 'مفيش نداء');
check('التوزيع القديم اتشال', !/spreadPick/.test(src), 'لسه موجود');
check('السقف بالبايتات موصول', /maxBytes/.test(src) && /bytes/.test(src), 'مفيش سقف بايتات');

const MB = 1024 * 1024;
// نفس الشكل اللي كان بيكسر: ١٩٧ قطعة بأحجام مختلفة، سقف ٥٠٠ ميجا.
const m = new Map();
for (let i = 1; i <= 197; i += 1) m.set(i, { bytes: (i % 7 === 0 ? 120 : 20) * MB });
const all = Array.from({ length: 197 }, (_, i) => i + 1);
const r = pickPiecesByBytes({ candidates: all, metaByN: m, maxBytes: 500 * MB });
check('الوقت اللي بيتدفع تحت السقف', r.bytes <= 500 * MB, String(r.bytes));
check('مش أول ٦٠', r.picked.length !== 60 || r.picked.some((n) => n > 60), JSON.stringify(r.picked.slice(0, 10)));
check('ولا القطع الكبيرة اتدفعت الأول', !r.picked.slice(0, 3).some((n) => n % 7 === 0), JSON.stringify(r.picked.slice(0, 5)));
check('مفيش تكرار', new Set(r.picked).size === r.picked.length, String(r.picked.length));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
