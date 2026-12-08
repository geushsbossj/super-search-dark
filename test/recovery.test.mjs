import { recoveryMinutes, shouldAnnounceRecovery, recoveryMessage, RECOVERY_MIN_MINUTES } from '../src/core/recovery.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const T = 1_800_000_000;
check('مفيش نبضة قديمة = 0', recoveryMinutes(0, T) === 0 && recoveryMinutes(null, T) === 0, 'x');
check('تسليم سلسلة عادي (ثواني) = 0 دقيقة', recoveryMinutes(T - 20, T) === 0, String(recoveryMinutes(T - 20, T)));
check('وقفة 10 دقايق = 10', recoveryMinutes(T - 600, T) === 10, String(recoveryMinutes(T - 600, T)));
check('وقفة 3 ساعات = 180', recoveryMinutes(T - 3 * 3600, T) === 180, String(recoveryMinutes(T - 3 * 3600, T)));
check('وقت بالمستقبل ما بيكسرش حاجة', recoveryMinutes(T + 600, T) === 0, String(recoveryMinutes(T + 600, T)));

check('تسليم سلسلة مش بيبعت رسالة', shouldAnnounceRecovery(T - 20, T) === false, 'x');
check('وقفة 4 دقايق مش بتستاهل', shouldAnnounceRecovery(T - 240, T) === false, 'x');
check('وقفة 5 دقايق بتستاهل', shouldAnnounceRecovery(T - 300, T) === true, 'x');
check('وقفة 12 دقيقة بتستاهل', shouldAnnounceRecovery(T - 720, T) === true, 'x');
check('الحد الافتراضي 5', RECOVERY_MIN_MINUTES === 5, String(RECOVERY_MIN_MINUTES));

check('الرسالة فيها عدد الدقايق', recoveryMessage(12) === 'رجعت أشتغل تاني — كنت واقف حوالي 12 دقيقة. كل حاجة زي ما هي.', recoveryMessage(12));
check('الرسالة بتقرّب الكسر', recoveryMessage(9.6).includes('10'), recoveryMessage(9.6));
check('صفر أو أقل بيبقى دقيقة واحدة', recoveryMessage(0).includes('1 دقيقة'), recoveryMessage(0));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
