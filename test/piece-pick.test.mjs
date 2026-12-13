// اختيار القطع: بالبايتات مش بالعدد، والأصغر الأول.
//
// السبب: ٦٠ قطعة × قطع فوق ١٠٠ ميجا = ٦-١٢ جيجا في الاستعلام = ١٢-٣٠ دقيقة.
// الاختبار بيحرس: (١) السقف بالبايتات بيتحترم، (٢) الأصغر بيتاخد الأول،
// (٣) القطعة الأولى بتاخد مكانها مهما كبرت (مفيش استعلام بلا قطع)،
// (٤) سقف العدد لسه شغال كسقف تاني، (٥) المرشح اللي مش في المانيڤست بيتشال.
import { pickPiecesByBytes, PIECE_MAX_BYTES } from '../runner/piece-pick.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const MB = 1024 * 1024;
const meta = (pairs) => new Map(pairs);

// ١) خمس قطع كبيرة وصغيرة: السقف ٥٠٠ ميجا بياخد الصغيرة الأول
{
  const m = meta([[1, { bytes: 200 * MB }], [2, { bytes: 50 * MB }], [3, { bytes: 300 * MB }], [4, { bytes: 40 * MB }], [5, { bytes: 500 * MB }]]);
  const r = pickPiecesByBytes({ candidates: [1, 2, 3, 4, 5], metaByN: m, maxBytes: 500 * MB });
  check('الأصغر الأول', JSON.stringify(r.picked) === JSON.stringify([4, 2, 1]), JSON.stringify(r.picked));
  check('الوقت اللي بيتدفع تحت السقف', r.bytes <= 500 * MB, String(r.bytes));
  check('اللي عدّى السقف اتساب', r.skipped === 2, String(r.skipped));
  check('المرشحين الكبار ما اتفتحوش', !r.picked.includes(3) && !r.picked.includes(5), JSON.stringify(r.picked));
}

// ٢) قطعة واحدة أكبر من السقف: بتتاخد (استعلام بلا قطع = صفر نتيجة)
{
  const m = meta([[9, { bytes: 900 * MB }]]);
  const r = pickPiecesByBytes({ candidates: [9], metaByN: m, maxBytes: 500 * MB });
  check('قطعة واحدة أكبر من السقف بتتاخد', r.picked.length === 1 && r.picked[0] === 9, JSON.stringify(r.picked));
}

// ٣) سقف العدد لسه شغال
{
  const pairs = [];
  for (let i = 1; i <= 20; i += 1) pairs.push([i, { bytes: 10 * MB }]);
  const r = pickPiecesByBytes({ candidates: pairs.map((p) => p[0]), metaByN: meta(pairs), maxBytes: 500 * MB, maxPieces: 5 });
  check('سقف العدد بيتحترم', r.picked.length === 5, String(r.picked.length));
  check('وسقف العدد بياخد الأصغر برضه', JSON.stringify(r.picked) === JSON.stringify([1, 2, 3, 4, 5]), JSON.stringify(r.picked));
}

// ٤) مرشح مش في المانيڤست بيتشال، والمكرر بيتشال
{
  const m = meta([[1, { bytes: 10 * MB }]]);
  const r = pickPiecesByBytes({ candidates: [1, 1, 99], metaByN: m, maxBytes: 500 * MB });
  check('المكرر والغايب بيتشالوا', JSON.stringify(r.picked) === JSON.stringify([1]), JSON.stringify(r.picked));
}

// ٥) الافتراضي ٥٠٠ ميجا
check('السقف الافتراضي ٥٠٠ ميجا', PIECE_MAX_BYTES === 500 * MB, String(PIECE_MAX_BYTES));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
