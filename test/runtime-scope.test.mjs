import { readFileSync } from 'node:fs';

// حارس على خطأ حصل فعلًا في الإنتاج: joinDir اتعرف جوّه try والـ finally
// اللي بيقراه برّه، فكل دورة استخراج كانت بتموت بـ ReferenceError.
const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
const start = src.indexOf('const work = async (job) => {');
const tryAt = src.indexOf('try {', start);
const head = src.slice(start, tryAt);

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

ok('work() موجود في runtime', start > 0, String(start));
ok('joinDir معرّف قبل الـ try (مش جوّاه)', /let joinDir\b/.test(head), head.slice(0, 80));
ok('joinedBuffer كمان برّه الـ try', /let joinedBuffer\b/.test(head), '');
ok('الـ finally بيستخدم joinDir', /finally\s*\{[\s\S]{0,200}joinDir/.test(src), '');
ok('مفيش تعريف تاني لـ joinDir جوّه الـ try', !/try \{[\s\S]*?let joinDir/.test(src.slice(start, start + 3000)), '');

console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
