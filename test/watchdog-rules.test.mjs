// قاعدة "أطرش": الحالات اللي لازم تقوّم البوت واللي لازم تسيبه.
import { deafVerdict } from '../runner/watchdog-rules.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// لسه بيقلع: مفيش حكم حتى لو poll.json مش موجود
ok('تشغيل عمره ٥ دقايق = مش أطرش', deafVerdict({ pollPresent: false, pending: 5, runAgeSec: 300 }).deaf === false);
ok('تشغيل عمره ٢٥ دقيقة ومفيش poll.json ومستني = أطرش', deafVerdict({ pollPresent: false, pending: 5, runAgeSec: 1500 }).deaf === true);
ok('poll.json قديم ٢٠ دقيقة ومستني = أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 1200, pollState: 'ok', pending: 3, runAgeSec: 3600 }).deaf === true);
ok('poll.json جديد = مش أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 60, pollState: 'ok', pending: 3, runAgeSec: 3600 }).deaf === false);
ok('مفيش تحديثات مستنية = مش أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 3000, pending: 0, runAgeSec: 3600 }).deaf === false);
ok('البوت سجّل deaf بنفسه = أطرش', deafVerdict({ pollPresent: true, pollAgeSec: 60, pollState: 'deaf', pollSilentSec: 1800, pending: 4, runAgeSec: 3600 }).deaf === true);
ok('الرقم مش مقروء = مش أطرش (مش بنخمّن)', deafVerdict({ pollPresent: true, pollAgeSec: 60, pending: null, runAgeSec: 3600 }).deaf === false);

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
