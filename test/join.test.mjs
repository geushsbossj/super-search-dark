import { joinParts, canJoin, DEFAULT_JOIN_LIMIT } from '../src/core/join.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const a = Buffer.from('PART-ONE-');
const b = Buffer.from('PART-TWO-');
const c = Buffer.from('PART-THREE');
const joined = joinParts([
  { order: 3, buffer: c },
  { order: 1, buffer: a },
  { order: 2, buffer: b },
]);
check('الضم بالترتيب الصح', joined.toString() === 'PART-ONE-PART-TWO-PART-THREE', joined.toString());
check('الطول = مجموع الأطوال', joined.length === a.length + b.length + c.length, String(joined.length));
check('مفيش بايت ضاع', joined.equals(Buffer.concat([a, b, c])), 'x');

const one = joinParts([{ order: 1, buffer: a }]);
check('جزء واحد بيرجع زي ما هو', one.toString() === 'PART-ONE-', one.toString());

const empty = joinParts([]);
check('مفيش أجزاء = بافر فاضي', empty.length === 0, String(empty.length));

check('حجم صغير مسموح', canJoin(10 * 1024 * 1024).ok === true, 'x');
check('حجم كبير مرفوض برسالة', canJoin(DEFAULT_JOIN_LIMIT + 1).ok === false, JSON.stringify(canJoin(DEFAULT_JOIN_LIMIT + 1)));
check('حجم صفر مرفوض', canJoin(0).ok === false, 'x');
check('حجم مش معروف مرفوض', canJoin(NaN).ok === false, 'x');

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
