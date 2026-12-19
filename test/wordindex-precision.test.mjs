// دقة الفهرس: الكلمة بترجّع قطعها هي بالظبط، مش جيرانها.
//
// اللي حصل فعلًا (٢٠ ديسمبر): الفهرس رجّع ١٣٥ قطعة لكلمة موجودة في ٢١، لأن
// القطع اتجمّعت في حزم ١٠، فكل قطعة حقيقية جرّت معاها ٩ جيران مش فيها
// الكلمة. الاختيار بعد كده بالأصغر نزّل ٤٨٣ ميجا ومسح قطع ملهاش علاقة.
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const store = createWordIndexStore({ log: () => {} });
const TRUE_PIECES = [10, 25, 60];
for (let p = 0; p < 100; p += 1) {
  const words = [`درس${p}`, `ملف${p}`];
  if (TRUE_PIECES.includes(p)) words.push('الفصل');
  store.addPiece(p, words, [`file-${p}`]);
}

const got = [...(store.piecesFor('الفصل') || [])].sort((a, b) => a - b);
ok('بترجّع القطع الحقيقية بس', JSON.stringify(got) === JSON.stringify(TRUE_PIECES), JSON.stringify(got));
ok('مفيش جيران حزمة', got.length === TRUE_PIECES.length, `${got.length}`);
ok('كل قطعة ليها كلماتها', (store.piecesFor('درس42') || new Set()).size === 1);

// وحدة الكلمة = قطعة واحدة (مش حزمة)
const units = store.unitsFor('الفصل');
ok('وحدة لكل قطعة', units.length === TRUE_PIECES.length, `${units.length}`);
ok('الوحدة فيها قطعة واحدة', units.every((u) => u.pieces.length === 1), JSON.stringify(units.map((u) => u.pieces.length)));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
