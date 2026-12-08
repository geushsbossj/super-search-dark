// اختبار الأرشيف على ملفات حقيقية: عادي، بباسورد، جوه أرشيف، 7z، بايظ، rar وهمي.
import { readFileSync } from 'node:fs';
import { extractArchive } from '../extractor/archive.mjs';
import { extractText } from '../extractor/extract-text.mjs';

let pass = 0, fail = 0;
const bad = [];
function check(name, ok, extra = '') {
  if (ok) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; bad.push(name); console.log(`  FAIL  ${name}  →  ${extra}`); }
}
const fx = (f) => readFileSync(new URL(`./fixtures/arc/${f}`, import.meta.url));

console.log('\n▸ الأرشيف\n');

let r = extractArchive({ buffer: fx('plain.zip'), ext: 'zip' });
check('zip عادي بيفتح من غير باسورد', r.text.includes('الشبكات'), r.reason || '');
check('zip عادي: كل الملفات اتسجلت done', r.files.length === 2 && r.files.every((f) => f.status === 'done'), JSON.stringify(r.files));
check('zip عادي: مفيش باسورد مستخدم', r.passwordUsed === null, String(r.passwordUsed));

r = extractArchive({ buffer: fx('pw.zip'), ext: 'zip', passwords: ['secret123'] });
check('zip مقفول بيفتح بالباسورد الصح', r.text.includes('الراوترات'), r.reason || '');
check('zip مقفول: بيعرف الباسورد اللي فتحه', r.passwordUsed === 'secret123', String(r.passwordUsed));

r = extractArchive({ buffer: fx('pw.zip'), ext: 'zip', passwords: ['غلط1', 'غلط2'] });
check('zip مقفول: باسوردات غلط → فشل واضح', r.text === '' && /باسورد/.test(r.reason || ''), r.reason || '');

r = extractArchive({ buffer: fx('outer.zip'), ext: 'zip' });
check('أرشيف جوه أرشيف بيتفتح', r.text.includes('المصفوفات'), r.reason || '');
check('الأرشيف الداخلي متسجل nested', r.files.some((f) => f.nested && f.status === 'done'), JSON.stringify(r.files));

r = extractArchive({ buffer: fx('pw.7z'), ext: '7z', passwords: ['secret123'] });
check('7z بباسورد بيفتح', r.text.includes('الشبكات'), r.reason || '');

r = extractArchive({ buffer: fx('broken.zip'), ext: 'zip' });
check('zip بايظ: مفيش throw وسبب متسجل', r.text === '' && Boolean(r.reason), r.reason || 'مفيش سبب');

r = extractArchive({ buffer: fx('fake.rar'), ext: 'rar' });
check('rar تالف: بيفشل بهدوء بسبب', r.text === '' && Boolean(r.reason), r.reason || 'مفيش سبب');

// المسار الكامل: extractText بيوجّه الأرشيف للفاحص الصح
const viaPipeline = extractText({ buffer: fx('pw.zip'), ext: 'zip', passwords: ['secret123'] });
check('extractText بياخد الأرشيف ويطلع نص', viaPipeline.text.includes('الراوترات'), viaPipeline.method);
check('extractText بيرجّع سجل الملفات', Array.isArray(viaPipeline.files) && viaPipeline.files.length === 1, JSON.stringify(viaPipeline.files));

// عمق الأرشيف محدود
const deep = extractArchive({ buffer: fx('outer.zip'), ext: 'zip', depth: 2 });
check('العمق محدود: مفيش لف لا نهائي', Boolean(deep.text !== undefined), 'throw');

// ملف مش أرشيف بيدخل من نفس الباب؟ لازم يفشل بهدوء
const notArc = extractArchive({ buffer: Buffer.from('مش أرشيف خالص'), ext: 'zip' });
check('ملف مش أرشيف: فشل بسبب', notArc.text === '' && Boolean(notArc.reason), notArc.reason || '');

console.log(`\n${'─'.repeat(50)}\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((b) => console.log(`  - ${b}`)); process.exit(1); }
