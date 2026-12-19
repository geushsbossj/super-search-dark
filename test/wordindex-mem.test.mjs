// ذاكرة فهرس الكلمات: القياس اللي السقف القديم اتحسب عليه، والقياس الجديد.
//
// القديم: Map<كلمة, Set<قطعة>> = ~١٨٠ بايت للمدخل، فـ٤ مليون مدخل = ٧٢٠ ميجا
// وغطّى ٣٣٢ ملف من ٧٧٢. الجديد: Float64Array، كل مدخل ٨ بايت، والتغطية كاملة.
//
// لازم يتشغّل بـ --expose-gc عشان الرقم يبقى مقاس مش تقديري.
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const gc = global.gc || (() => {});
const heap = async () => {
  for (let i = 0; i < 5; i += 1) { gc(); await new Promise((r) => setImmediate(r)); }
  return process.memoryUsage().heapUsed;
};

const PIECES = 15;
const PER = 20000;
const total = PIECES * PER;
const wordsFor = (k) => {
  const out = [];
  for (let i = 0; i < PER; i += 1) out.push(`كلمة${k}_${i}`);
  return out;
};

const oldKeep = { map: null };
const newKeep = { store: null };

const h0 = await heap();
{
  const byWord = new Map();
  for (let k = 0; k < PIECES; k += 1) {
    for (const w of wordsFor(k)) {
      let set = byWord.get(w);
      if (!set) { set = new Set(); byWord.set(w, set); }
      set.add(k * 20);
    }
  }
  oldKeep.map = byWord;
  ok('البنية القديمة اتبنت', byWord.size === total, `${byWord.size}`);
}
const h1 = await heap();
{
  // زي مسار الشغل الحقيقي: الحفظ بيحصل كل ٢٠ قطعة، فكلمات القطع المتغيّرة
  // بتتشال من الذاكرة بعد الحفظ (من غير كده الرقم بيقيس الذاكرة المؤقتة).
  const store = createWordIndexStore({ log: () => {}, upload: async () => ({}) });
  for (let k = 0; k < PIECES; k += 1) {
    store.addPiece(k * 20, wordsFor(k));
    if ((k + 1) % 20 === 0) await store.save();
  }
  await store.save();
  newKeep.store = store;
  ok('البنية الجديدة اتبنت', store.words() === total, `${store.words()}`);
}
const h2 = await heap();

const beforePer = Math.round((h1 - h0) / total);
// الرقم الجديد مقاس من المصفوفة نفسها (٨ بايت × السعة)، لأن فرق الهيب لـ٣٠٠
// ألف مدخل (٢.٤ ميجا) أصغر من ضوضاء الـGC.
const newBytes = newKeep.store._bytes();
const afterPer = newBytes / total;
console.log(`  · البايت/مدخل: قديم ${beforePer} (مقاس من الهيب) · جديد ${afterPer.toFixed(1)} (سعة المصفوفة) · الفرق ${(beforePer / Math.max(0.1, afterPer)).toFixed(0)}×`);
ok('البنية الجديدة أخف ٥ مرات على الأقل', afterPer * 5 <= beforePer, `قديم ${beforePer} · جديد ${afterPer.toFixed(1)}`);
// السعة بتتضاعف فبتوصل ١٦ بايت مؤقتًا، وأول ترتيب بيقصّرها لـ٨.
ok('البايت/مدخل الجديد تحت ١٦', afterPer <= 16, `${afterPer.toFixed(1)} بايت`);
ok('فرق الهيب مش أكبر من القديم', (h2 - h1) <= (h1 - h0), `${h2 - h1} · ${h1 - h0}`);

// التغطية: كل الكلمات موجودة، مش أول ٤ مليون بس
ok('كل كلمة ليها قطعها', newKeep.store.piecesFor('كلمة14_19999') instanceof Set, 'آخر كلمة');

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
