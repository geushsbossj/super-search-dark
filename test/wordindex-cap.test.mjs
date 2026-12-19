// سقف الذاكرة: الفهرس ما بينفجرش لو السقف اتوصل.
//
// اللي حصل قبل كده: الخريطة وصلت السقف (٤ مليون) والتشغيل مات OOM بعد ٩
// ثواني. الشكل الجديد مصفوفة أرقام بسقف بايتات واضح: لو اتعدى، بنوقف ونسجّل
// إننا وقفنا (والبصمة بتكمّل الاختيار)، ومفيش رمي ولا موت.
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

process.env.WI_MAX_WORDS = '5000';
const store = createWordIndexStore({ log: () => {} });
check('السقف بيتقرا من الإعداد', store.maxWords === 5000, String(store.maxWords));

let threw = '';
try {
  for (let p = 0; p < 40; p += 1) {
    const words = [];
    for (let w = 0; w < 400; w += 1) words.push(`w${p}_${w}`);
    store.addPiece(p, words);
  }
} catch (err) { threw = String(err?.message || err); }

check('الإضافة مش بترمي عند السقف', threw === '', threw);
check('الفهرس وقف عند السقف', store.words() <= 5000, String(store.words()));
check('السقف اتسجل إنه اتوصل', store.truncated() === true, String(store.truncated()));
check('القطع كلها اتسجلت رغم السقف', store.size() === 40, String(store.size()));

// الكلمة اللي دخلت قبل السقف لسه بترجّع قطعها
const hit = store.piecesFor('w0_0');
check('كلمة موجودة بترجّع قطعها', hit instanceof Set && hit.has(0), String(hit && [...hit]));

// كلمة بعد السقف: null (فالبحث بيروح للبصمة) ومن غير رمي
let threw2 = '';
let got = 'x';
try { store.addPiece(99, ['كلمة-جديدة-خالص']); got = store.piecesFor('كلمة-جديدة-خالص'); } catch (err) { threw2 = String(err?.message || err); }
check('كلمة بعد السقف مش بترمي', threw2 === '', threw2);
check('كلمة بعد السقف بترجّع null مش خطأ', got === null, String(got));
check('القطعة الجديدة اتسجلت برضه', store.size() === 41, String(store.size()));

delete process.env.WI_MAX_WORDS;
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
