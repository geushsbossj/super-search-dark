import { pollVerdict } from '../runner/poll-watch.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const now = 1_800_000_000;

// ١) كل حاجة تمام: دورة قريبة، تحديث قريب، مفيش مستني
let v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 60, pending: 0 });
check('ساكت ومفيش مستني = quiet', v.state === 'quiet', v.state);

// ٢) الحالة اللي ضيّعت يومين: حيّ، فيه مستني، ومفيش تحديث داخل
v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 1800, pending: 3 });
check('مستني ومفيش سحب ٣٠ دقيقة = deaf', v.state === 'deaf', `${v.state} ${v.why}`);

// ٣) نفس الحالة بس لسه بدري (أقل من ١٥ دقيقة)
v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 300, pending: 3 });
check('مستني وساكت ٥ دقايق = ok (لسه بدري)', v.state === 'ok', `${v.state} ${v.why}`);

// ٤) لوب السحب نفسه واقف
v = pollVerdict({ nowSec: now, lastCycleSec: now - 600, lastUpdateSec: now - 60, pending: 0 });
check('لوب السحب مالفش من ١٠ دقايق = dead', v.state === 'dead', v.state);

// ٥) الرقم مش مقروء: مش بنخمّن
v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 3600, pending: null });
check('pending مش مقروء = unknown', v.state === 'unknown', v.state);

// ٦) أول التشغيل: مفيش تحديث اتسحب خالص، وفيه مستني من بداية التشغيل
v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 1200, pending: 1 });
check('من بداية التشغيل ومستني ٢٠ دقيقة = deaf', v.state === 'deaf', v.state);

// ٧) نفس حالة «أطرش» بس فيه استخراج شغال: السيرفر المحلي مشغول، مش البوت ميت
v = pollVerdict({ nowSec: now, lastCycleSec: now - 2, lastUpdateSec: now - 1200, pending: 4, busy: 2 });
check('مستني وساكت بس فيه استخراج شغال = quiet', v.state === 'quiet', `${v.state} ${v.why}`);

console.log(`\n${pass} نجح · ${fail} فشل`);
process.exit(fail ? 1 : 0);
