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


// سطر الحالات: كل ملف في حالة واحدة، والمجموع ما بيضيعش حد.
{
  const { queueStatesLine } = await import('../runner/progress.mjs');
  const st = { total: 884, pending: 24, done: 735, failed: 3, text: { none: 24, queued: 2, listed: 677, done: 145, skipped: 36 } };
  const line = queueStatesLine(st);
  check('سطر الحالات فيه الإجمالي', line.includes('إجمالي 884'), line);
  check('سطر الحالات فيه المستني والخلص', line.includes('مستني 24') && line.includes('خلص 735'), line);
  check('سطر الحالات فيه المتسجل والمقروء', line.includes('متسجل 677') && line.includes('مقروء 145'), line);
  check('سطر الحالات فيه المتخطى (مش مخفي)', line.includes('متخطى 36'), line);
  // الرقم اللي بيفسّر «خلص مقابل مقروء»: اللي مستني قراية فعلًا.
  check('سطر الحالات فيه مستني قراية', line.includes('مستني قراية 679'), line);
  check('مستني قراية = الطابور + المتسجل', queueStatesLine({ text: { queued: 4, listed: 673 } }).includes('مستني قراية 677'), queueStatesLine({ text: { queued: 4, listed: 673 } }));
  const empty = queueStatesLine({});
  check('من غير أرقام ما بيرميش', typeof empty === 'string' && empty.includes('إجمالي 0'), empty);
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
