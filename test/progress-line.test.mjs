// سطر تقدّم القراية الكاملة: لازم يطبع الرقم والفرق، والفرق لازم يكون صح
// حتى لو الرقم نزل (ملف رجع الطابور) — النزول بيتطبع بسالب مش بيتخبى.
import { fullTextLine } from '../runner/progress.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const first = fullTextLine({ now: 658, prev: null, listed: 439, pending: 52 });
check('أول طبع بيقول الرقم', first.includes('658'), first);
check('أول طبع مش بيدّعي فرق', first.includes('أول قراية'), first);
check('فيه المتسجل بالأسماء', first.includes('439'), first);
check('فيه اللي لسه ما اتلمسش', first.includes('52'), first);

const up = fullTextLine({ now: 671, prev: 658 });
check('الفرق الموجب بيتكتب +13', up.includes('+13 من آخر طبع'), up);
const flat = fullTextLine({ now: 671, prev: 671 });
check('الثابت بيتكتب +0', flat.includes('+0 من آخر طبع'), flat);
const down = fullTextLine({ now: 658, prev: 671 });
check('النزول بيتكتب -13 مش بيتخبى', down.includes('-13 من آخر طبع'), down);

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
