// سقف القراية لازم يكون سقف عدد، مش سقف مكان: "أول ٦٠ قطعة" كانت شريحة من
// أول الفهرس، وهي نفس الشكوى اللي المستخدم بيعملها. الاختبار ده بيحرس إن
// الاختيار بيغطي المدى كله.
import { rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

// الدالة متعرّفة جوه createCorpus؛ بنقراها من المصدر ونجربها كنسخة مطابقة
// عشان الاختبار يفضل على السلوك نفسه.
const src = readFileSync(new URL('../runner/corpus.mjs', import.meta.url), 'utf8');
check('الاختيار بيستخدم عيّنة متوزّعة مش أول N', /spreadPick\(cand, maxPieces\)/.test(src), 'مفيش نداء لـ spreadPick');

const m = src.match(/function spreadPick\(list = \[\], n = 1\) \{[\s\S]*?\n  \}/);
check('الدالة موجودة', Boolean(m), 'مش لاقيها');
const spreadPick = m ? new Function(`return (${m[0].replace('function spreadPick', 'function')})`)() : () => [];

const all = Array.from({ length: 197 }, (_, i) => i + 1);
const picked = spreadPick(all, 60);
check('عدد القطع المختارة = السقف', picked.length === 60, String(picked.length));
check('أول قطعة اتقرت', picked[0] === 1, String(picked[0]));
check('آخر قطعة اتقرت (مش أول ٦٠)', picked[picked.length - 1] >= 190, String(picked[picked.length - 1]));
check('التوزيع متساوي تقريبًا', picked.every((v, i) => i === 0 || v - picked[i - 1] >= 2), JSON.stringify(picked.slice(0, 6)));
check('القائمة كلها لو أقل من السقف', JSON.stringify(spreadPick([5, 6, 7], 10)) === '[5,6,7]', JSON.stringify(spreadPick([5, 6, 7], 10)));
check('مفيش تكرار', new Set(picked).size === picked.length, String(new Set(picked).size));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
