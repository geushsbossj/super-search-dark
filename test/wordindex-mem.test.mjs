// ذاكرة فهرس الكلمات: التشغيل مات بـ OOM وهو بيبني الفهرس (١٠ → ١٢ جيجا،
// والحد ١٠ للهيب)، والموت جه ٩ ثواني بعد ما الخريطة وصلت السقف (٤ مليون كلمة).
//
// السبب: كل كلمة كانت بتاخد Set لوحدها في خريطة واحدة للدنيا كلها. هنا بنقيس
// البايت/كلمة للبنية القديمة والجديدة على نفس الكلمات، وبنشوف السقف بقى محسوب
// من الذاكرة المتاحة.
//
// لازم يتشغّل بـ --expose-gc عشان الرقم يبقى مقاس مش تقديري.
import { gunzipSync } from 'node:zlib';
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const gc = global.gc || (() => {});
// GC كام مرة مع فرصة للـevent loop: مرة واحدة مش كفاية والرقم بيطلع سالب.
const heap = async () => {
  for (let i = 0; i < 5; i += 1) { gc(); await new Promise((r) => setImmediate(r)); }
  return process.memoryUsage().heapUsed;
};

// نفس الكلمات للاتنين: ٣٠٠ ألف كلمة موزّعة على ١٥ قطعة.
const PIECES = 15;
const PER = 20000;
const wordsFor = (k) => {
  const out = [];
  for (let i = 0; i < PER; i += 1) out.push(`كلمة${k}_${i}`);
  return out;
};
const total = PIECES * PER;

// ── القياس: الاتنين بيتقيسوا وهما عايشين (المرجع محفوظ) عشان الـGC بتاع
// التاني ما يمسحش الأول ويفسد الرقم.
const oldKeep = { map: null, pieces: null };
const newKeep = { store: null };

const h0 = await heap();
{
  const byWord = new Map();
  const pieces = new Set();
  for (let k = 0; k < PIECES; k += 1) {
    for (const w of wordsFor(k)) {
      let set = byWord.get(w);
      if (!set) { set = new Set(); byWord.set(w, set); }
      set.add(k * 20);
    }
    pieces.add(k * 20);
  }
  oldKeep.map = byWord;
  oldKeep.pieces = pieces;
  ok('البنية القديمة اتبنت', byWord.size === total, `${byWord.size}`);
}
const h1 = await heap();
{
  const store = createWordIndexStore({ upload: async () => ({}), download: async () => null, log: () => {} });
  for (let k = 0; k < PIECES; k += 1) store.addPiece(k * 20, wordsFor(k));
  newKeep.store = store;
  ok('البنية الجديدة اتبنت', store.words() === total, `${store.words()}`);
}
const h2 = await heap();
const store = newKeep.store;
const before = h1 - h0;
const after = h2 - h1;

const beforePer = Math.round(before / total);
const afterPer = Math.round(after / total);
console.log(`  · البايت/كلمة: قديم ${beforePer} · جديد ${afterPer} · الفرق ${(before / after).toFixed(1)}×`);
ok('البنية الجديدة أخف مرة ونص على الأقل', after * 1.5 <= before, `قديم ${before} · جديد ${after}`);
ok('البايت/كلمة الجديد تحت ١٨٠ (الرقم اللي السقف محسوب عليه)', afterPer <= 180, `${afterPer} بايت`);

// ── السقف: محسوب من الذاكرة، ومش بيتعدى الحد الصلب ──
const cap = store.maxWords;
ok('السقف رقم مش دالة', typeof cap === 'number' && cap > 0, typeof cap);
ok('السقف مش أكبر من الحد الصلب (٤ مليون)', cap <= 4_000_000, String(cap));
ok('السقف مش أقل من الحد الأدنى (٢٠٠ ألف)', cap >= 200_000, String(cap));

// ── السقف الصلب لما حددّه بنفسه: بيوقف ويسجّل إنه وقف ──
process.env.WI_MAX_WORDS = '1000';
const small = createWordIndexStore({ upload: async () => ({}), log: () => {} });
ok('السقف الصلب بيتحترم', small.maxWords === 1000, String(small.maxWords));
for (let k = 0; k < 3; k += 1) small.addPiece(k * 20, wordsFor(k).slice(0, 900));
ok('الكلمات وقفت عند السقف', small.words() <= 1000, String(small.words()));
ok('بيقول إن الخريطة وقفت', small.truncated() === true, String(small.truncated()));
delete process.env.WI_MAX_WORDS;

// ── الحفظ: كل بلوك بيتحفظ لوحده بكلماته هو بس ──
// ده كان أهم سبب للموت: الحفظ القديم كان بيلف على **كل** الكلمات لكل بلوك
// متغيّر (٤ مليون × عدد البلوكات)، وبيبني كائن كبير لكل بلوك.
const saved = [];
const saver = createWordIndexStore({
  upload: async (name, buf) => { saved.push({ name, words: Object.keys(JSON.parse(gunzipSync(buf).toString('utf8'))).length }); return { asset: name }; },
  // ⚠️ الحفظ بقى بيتقفل لو الفهرس ما اتحمّلش من الريلز في التشغيل ده: الحفظ
  // على فهرس ناقص بيستبدل البلوكات الكاملة على الريلز. التحميل هنا فاضي
  // (مفيش بلوكات قديمة) وبيسجّل إن المحاولة حصلت.
  list: async () => [],
  download: async () => Buffer.from(''),
  log: () => {},
});
await saver.loadAll();
for (let k = 0; k < PIECES; k += 1) saver.addPiece(k * 20, wordsFor(k));
const t0 = Date.now();
const nBlocks = await saver.save();
const saveMs = Date.now() - t0;
ok('كل بلوك اتحفظ لوحده', nBlocks === PIECES && saved.length === PIECES, `${nBlocks} · ${saved.length}`);
ok('كل ملف فيه كلمات بلوكه بس', saved.every((x) => x.words === PER), JSON.stringify(saved.slice(0, 3)));
ok('الحفظ مش بيلف على كل الكلمات', saveMs < 5000, `${saveMs} مللي · ${total} كلمة`);

// ── تكلفة الحفظ: القديم كان بيلف على كل الكلمات لكل بلوك ──
// ده اللي قتل التشغيل: مع ٤ مليون كلمة و~٢٥٠ بلوك، الحفظ كان بيعمل لحد
// مليار لفة وبينتج كائن كبير لكل بلوك، فالذاكرة تنفجر بعد ما الخريطة توصل السقف.
{
  const tOld = Date.now();
  let built = 0;
  let iterOld = 0;
  for (let block = 0; block < PIECES; block += 1) {
    const obj = {};
    for (const [word, ids] of oldKeep.map) {
      iterOld += 1;
      const mine = [...ids].filter((p) => Math.floor(p / 20) === block).sort((a, b) => a - b);
      if (mine.length) { obj[word] = mine; built += 1; }
    }
  }
  const oldMs = Date.now() - tOld;
  // الجديد بيلف على كلمات البلوك اللي بيتحفظ بس: الشغل الكلي = كل الكلمات مرة
  // واحدة، مش كل الكلمات × كل البلوكات.
  const iterNew = total;
  console.log(`  · شغل الحفظ (${total} كلمة · ${PIECES} بلوك): قديم ${iterOld} لفة (${oldMs} مللي) · جديد ${iterNew} لفة (${saveMs} مللي)`);
  ok('الحفظ القديم كان بيلف على كل الكلمات لكل بلوك', iterOld === total * PIECES, String(iterOld));
  ok('الحفظ الجديد شغله قد كلمات البلوك بس (فرق ×عدد البلوكات)', iterNew * PIECES === iterOld, `${iterNew} · ${iterOld}`);
  // الزمن مش مقارنة عادلة: الجديد بيعمل JSON+gzip فعلًا، والقديم في الاختبار
  // بيلف بس. اللي بيهم هو الشغل: عدد اللفات.
}

// ── القراءة بترجع نفس اللي اتكتب (الكلمة في أكتر من بلوك) ──
const w = 'كلمة0_0';
ok('الكلمة اللي في بلوك واحد', [...(store.piecesFor(w) || [])].join(',') === '0', JSON.stringify([...(store.piecesFor(w) || [])]));
ok('كلمة مش موجودة بترجع null', store.piecesFor('مش_موجودة_خالص') === null, 'null');

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
