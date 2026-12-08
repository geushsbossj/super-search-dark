// الباسورد بيتلمّ من الكابشن واسم الملف — من غير أي قايمة يجهّزها المستخدم.
import { readFileSync } from 'node:fs';
import { guessPasswords, variants, sourceOf, DEFAULT_PASSWORDS } from '../src/core/password-guess.mjs';
import { extractArchive } from '../extractor/archive.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };
const fx = (f) => readFileSync(new URL(`./fixtures/arc/${f}`, import.meta.url));
const vals = (list) => list.map((c) => c.value);

const cap = guessPasswords({ caption: 'دورة كاملة — password: secret123', title: 'course.zip' });
check('الباسورد من الكابشن أول واحد', cap[0].value === 'secret123' && cap[0].source === 'caption', JSON.stringify(cap.slice(0, 2)));
check('كلمة السر بالعربي', vals(guessPasswords({ caption: 'كلمة السر: abcd1234' })).includes('abcd1234'), '');
check('باسورد بالعربي', vals(guessPasswords({ caption: 'الباسورد = zz99' })).includes('zz99'), '');

const fn = guessPasswords({ title: 'دورة pass-secret123.zip' });
check('الباسورد من اسم الملف', fn.some((c) => c.value === 'secret123' && c.source === 'filename'), JSON.stringify(fn.slice(0, 3)));
const tr = guessPasswords({ title: 'course pack - 4455.zip' });
check('الرقم اللي في آخر الاسم', tr.some((c) => c.value === '4455' && c.source === 'filename'), JSON.stringify(tr.slice(0, 3)));
const br = guessPasswords({ title: 'site (778899).rar' });
check('الرقم بين قوسين', br.some((c) => c.value === '778899'), JSON.stringify(br.slice(0, 3)));

const dflt = guessPasswords({ title: 'plain.zip' });
check('الشايعات موجودة', DEFAULT_PASSWORDS.every((p) => vals(dflt).includes(p)), '');
const withList = guessPasswords({ title: 'plain.zip', extra: ['fromVault1'] });
check('قايمة المستخدم آخر حاجة', withList[withList.length - 1].value === 'fromVault1', withList[withList.length - 1].value);
check('مفيش تكرار', new Set(vals(withList).map((v) => v.toLowerCase())).size === vals(withList).length, '');
check('الصيغ الثلاثة', variants('Secret').join('|') === 'Secret|secret|SECRET', variants('Secret').join('|'));

const arc = fx('pw.zip');
const cands = guessPasswords({ caption: 'ملف مضغوط password: secret123', title: 'pw.zip' });
const tryList = [];
for (const c of cands) for (const v of variants(c.value)) if (!tryList.includes(v)) tryList.push(v);
const r = extractArchive({ buffer: arc, ext: 'zip', passwords: tryList });
check('الأرشيف اتفتح بالباسورد اللي في الكابشن', r.passwordUsed === 'secret123', String(r.passwordUsed));
check('المصدر بيتسجل صح', sourceOf(r.passwordUsed, cands) === 'caption', String(sourceOf(r.passwordUsed, cands)));
check('فيه نص اتاستخرج', String(r.text || '').length > 0, String(r.text || '').slice(0, 40));

const badArc = extractArchive({ buffer: arc, ext: 'zip', passwords: ['wrong1', 'wrong2'] });
check('مفيش باسورد صح: مفيش نجاح وهمي', !badArc.passwordUsed && badArc.reason, JSON.stringify({ used: badArc.passwordUsed, reason: badArc.reason }));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
