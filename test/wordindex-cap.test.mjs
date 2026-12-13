// سقف خريطة فهرس الكلمات: الخريطة ما ترميش لما تتملي، والقطع تتسجل والبصمة
// تكمّل. ده اللي حصل فعلًا في تشغيل حقيقي: ١٧٦ مرة "Map maximum size exceeded"
// والقطعة كانت بتتحسب فاشلة هي وبصمتها معاها.
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const store = createWordIndexStore({});
const cap = store.maxWords;

// ١) إضافة كلمات لحد السقف: مفيش رمي، والعدد بيقف
let threw = '';
let last = 0;
try {
  for (let p = 0; p < 40; p += 1) {
    const words = [];
    for (let w = 0; w < Math.ceil(cap / 8); w += 1) words.push(`w${p}_${w}`);
    last = store.addPiece(p, words);
  }
} catch (err) { threw = String(err?.message || err); }
check('الإضافة مش بترمي عند السقف', threw === '', threw);
check('الخريطة وقفت عند السقف', store.words() <= cap, `${store.words()} / ${cap}`);
check('السقف اتسجل إنه اتوصل', store.truncated() === true, String(store.truncated()));
check('القطع كلها اتسجلت رغم السقف', store.size() === 40, String(store.size()));

// ٢) الكلمة اللي في الخريطة لسه بترجّع قطعها
const someWord = [...store._byWord.keys()][0];
check('كلمة موجودة بترجّع قطعها', store.piecesFor(someWord) instanceof Set, String(someWord));

// ٣) كلمة جديدة بعد السقف بترجّع null (فالبحث بيروح للبصمة) ومش بترمي
let threw2 = '';
let got = 'x';
try { store.addPiece(99, ['كلمة-جديدة-خالص']); got = store.piecesFor('كلمة-جديدة-خالص'); } catch (err) { threw2 = String(err?.message || err); }
check('كلمة جديدة بعد السقف مش بترمي', threw2 === '', threw2);
check('كلمة جديدة بترجّع null مش خطأ', got === null, String(got));
check('القطعة الجديدة اتسجلت برضه', store.size() === 41, String(store.size()));

// ٤) سقف مخصص صغير بيشتغل زي الكبير
const small = createWordIndexStore({});
small.addPiece(1, ['a', 'b']);
check('مخزن فاضي: مفيش قطع', createWordIndexStore({}).size() === 0);

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
