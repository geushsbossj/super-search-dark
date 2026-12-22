// سطر فرق الحروف: العدّاد الكلي وقف والقراية ماشية، واللوج ما كانش بيقول ليه.
// السطر ده لازم يفرّق بين «الملف دخل صفر» و«الملف كان في الفهرس أصلاً».
import { charsDeltaLine } from '../runner/progress.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const added = charsDeltaLine({ before: 1000, after: 3500, fileChars: 2500, added: true });
check('الفرق بيتطبع بالزيادة', /دخل الفهرس \+2500/.test(added), added);
check('حروف الملف بتظهر', /حروف الملف: 2500/.test(added), added);
check('الإجمالي قبل وبعد', /1000 → 3500/.test(added), added);
check('بيقول اتضاف', /اتضاف/.test(added), added);

const same = charsDeltaLine({ before: 9000, after: 9000, fileChars: 700000, added: false });
check('ملف كان موجود: الفرق صفر', /دخل الفهرس \+0/.test(same), same);
check('وبيقول كان موجود', /كان موجود/.test(same), same);
check('وحروف الملف بتظهر كاملة', /حروف الملف: 700000/.test(same), same);

const unknown = charsDeltaLine({ fileChars: 12 });
check('من غير إجمالي ما بيخترعش رقم', /مش معروف/.test(unknown) && !/→/.test(unknown), unknown);
check('حروف الملف بتفضل موجودة', /حروف الملف: 12/.test(unknown), unknown);

const neg = charsDeltaLine({ before: 500, after: 400, fileChars: 0, added: true });
check('النزول بيتطبع بالسالب', /دخل الفهرس -100/.test(neg), neg);

check('مفيش أسماء ولا مسارات', !/[\/\\]/.test(added + same + unknown + neg), added + same + unknown + neg);

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
