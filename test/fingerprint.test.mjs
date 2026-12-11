// بصمة القطعة: لازم ما تنفيش كلمة موجودة أبدًا (نفي مؤكد)، والغلط الوحيد
// المسموح إنها تقول "ممكن" لكلمة مش موجودة.
import { createFilter, addText, addToken, mayContain, mayContainAll, toBase64, fromBase64, FP_BYTES, saturated, indexable } from '../src/core/fingerprint.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const words = ['كتاب', 'البرمجة', 'بايثون', 'routers', 'TCP', 'شبكات', 'قاعدة', 'بيانات', '2024', 'الفصل'];
const f = createFilter();
for (const w of words) addToken(f, w);

ok('كل كلمة اتضافت موجودة', words.every((w) => mayContain(f, w)), words.filter((w) => !mayContain(f, w)).join(','));
ok('كلمة مش موجودة غالبًا مبتعديش', ['zzz', 'مشموجود', 'python3'].filter((w) => mayContain(f, w)).length <= 1);
ok('كل الكلمات مع بعض', mayContainAll(f, ['كتاب', 'بايثون']));
ok('كلمة واحدة ناقصة = مفيش', !mayContainAll(f, ['كتاب', 'zzzznotthere']));

// نص كامل: نفس النتيجة مهما كان شكل التقسيم
const f2 = createFilter();
addText(f2, 'كتاب البرمجة بلغة بايثون، الفصل الأول.');
for (const w of ['كتاب', 'البرمجة', 'بايثون', 'الفصل']) ok(`نص: ${w}`, mayContain(f2, w));
ok('نص: علامة الترقيم مش كلمة', !mayContain(f2, '.'));

// التخزين والرجوع
const back = fromBase64(toBase64(f));
ok('التخزين والرجوع', words.every((w) => mayContain(back, w)));

// الحجم
ok('حجم البصمة', f.length === FP_BYTES, String(f.length));

// نسبة الغلط على كلمات عشوائية
const rnd = createFilter();
const real = [];
for (let i = 0; i < 20000; i += 1) { const w = `w${i}x`; real.push(w); addToken(rnd, w); }
let fp = 0;
for (let i = 0; i < 5000; i += 1) if (mayContain(rnd, `nope${i}zz`)) fp += 1;
ok('نسبة الغلط أقل من ٢٠٪', fp / 5000 < 0.2, `${(fp / 50).toFixed(1)}%`);
ok('مفيش نفي غلط على ٢٠ ألف كلمة', real.every((w) => mayContain(rnd, w)));

// البصمة المليانة بقت تقول "موجودة" لكل حاجة: لازم نعرف نرفضها.
const full = createFilter(32 * 1024);
for (let i = 0; i < 400000; i += 1) addToken(full, `t${i}`);
ok('البصمة المليانة بتتعرف', saturated(full));
ok('البصمة العادية مش مليانة', !saturated(createFilter()) && !saturated(f));

// اللي بيدخل البصمة: كلام وأرقام قصيرة بس.
ok('كلمة عربية تدخل', indexable('بايثون'));
ok('رقم قصير يدخل', indexable('2024'));
ok('هاش طويل ما يدخلش', !indexable('deadbeefdeadbeef') && !indexable('a1b2c3d4e5f6a7b8c9'));
ok('حرف واحد ما يدخلش', !indexable('x') && !indexable('ال'));
const fw = createFilter();
addText(fw, 'كتاب بايثون 2024 deadbeefdeadbeef');
ok('النص بيدخل كلماته بس', mayContain(fw, 'بايثون') && mayContain(fw, '2024') && !mayContain(fw, 'deadbeefdeadbeef'));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
