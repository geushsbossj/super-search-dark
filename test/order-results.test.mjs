// ترتيب نتايج البحث: الاسم اللي فيه كل كلمات الاستعلام الأول، وبعده مطابقات
// المحتوى، وبعده بقية ترتيب الداتابيز.
//
// اللي المستخدم شافه (٢٥ ديسمبر): البحث بقى بيلاقي الكتاب في المحتوى، بس
// مطابقات المحتوى كانت بتتزق ورا مطابقات الاسم — متوسط رتبة الهدف ٧٠.٢.
// والقياس والرد كانوا بيكتبوا الترتيب مرتين فالاتنين اتفرّقوا، فبقى في دالة
// واحدة الاتنين بيستخدموها.
//
// كسر التعادل بعدد القطع المطابقة اتشال (٢٦ ديسمبر): نزّل «أول واحد صح» من
// ٥ لـ٤ من غير أي مكسب، والقاعدة اللي بنحكم بيها: النتيجة المطلوبة ترجع،
// مش ترجع في مكان حلو.
import { orderResults } from '../src/core/commands.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };
const uids = (list) => list.map((o) => String(o.uid)).join(',');

const tokens = ['كورس', 'فيزياء'];

// ١) مطابقة الاسم الكاملة بتفضل فوق مطابقة المحتوى اللي اسمها مش فيه الكلمات
// — الاسم أقوى دليل، والدليل من المحتوى مابيزقّاهوش.
{
  const ranked = [{ uid: 'db1', title: 'كورس فيزياء ١' }];
  const map = [{ uid: 'map1', title: 'ملزمة تانية' }];
  const got = orderResults({ tokens, ranked, map });
  check('الاسم الكامل قبل مطابقة محتوى بلا اسم', uids(got) === 'db1,map1', uids(got));
}

// ٢) مطابقة محتوى اسمها فيه كل الكلمات بتفضل فوق ملف من ترتيب الداتابيز
// اسمه فيه كلمة واحدة بس — ده الفرق اللي التعديل ده بيديه.
{
  const ranked = [{ uid: 'weak', title: 'كورس تصميم' }];
  const map = [{ uid: 'strong', title: 'كورس فيزياء حديثة' }];
  const got = orderResults({ tokens, ranked, map });
  check('مطابقة المحتوى بالاسم الكامل فوق مطابقة اسم ناقصة', uids(got) === 'strong,weak', uids(got));
}

// ٣) الاتنين اسمهم كامل: ترتيب المصدر (الداتابيز الأول) هو اللي بيقرر —
// مفيش كسر تعادل تاني.
{
  const ranked = [{ uid: 'db1', title: 'كورس فيزياء ١' }, { uid: 'db2', title: 'كورس فيزياء ٢' }];
  const map = [{ uid: 'map1', title: 'كورس فيزياء ٣' }];
  const got = orderResults({ tokens, ranked, map });
  check('الاسم الكامل: ترتيب المصدر محفوظ', uids(got) === 'db1,db2,map1', uids(got));
}

// ٤) نص الاسم: اللي فيه كلمتين قبل اللي فيه كلمة واحدة.
{
  const three = ['كورس', 'فيزياء', 'حديثة'];
  const ranked = [{ uid: 'one', title: 'كورس تصميم' }];
  const map = [{ uid: 'two', title: 'كورس فيزياء' }];
  const got = orderResults({ tokens: three, ranked, map });
  check('كلمات أكتر في الاسم الأول', uids(got) === 'two,one', uids(got));
}

// ٥) نفس الملف في الترتيب والخريطة بيظهر مرة واحدة، وبالشكل اللي جه من
// الترتيب (فيه بيانات الرد).
{
  const ranked = [{ uid: 'x', title: 'كورس فيزياء', line: 'سطر' }];
  const map = [{ uid: 'x', title: 'كورس فيزياء', inside: true }];
  const got = orderResults({ tokens, ranked, map });
  check('مفيش تكرار', got.length === 1 && uids(got) === 'x', uids(got));
  check('الشكل من الترتيب', got[0].line === 'سطر' && !got[0].inside, JSON.stringify(got[0]));
}

// ٦) من غير كلمات: ترتيب الداتابيز زي ما هو، والخريطة بعده.
{
  const ranked = [{ uid: 'a', title: 'أ' }, { uid: 'b', title: 'ب' }];
  const map = [{ uid: 'c', title: 'ج' }];
  const got = orderResults({ tokens: [], ranked, map });
  check('من غير كلمات الترتيب محفوظ', uids(got) === 'a,b,c', uids(got));
}

// ٧) عناصر من غير uid أو من غير اسم ما تكسرش الترتيب.
{
  const ranked = [{ title: 'بلا uid' }, { uid: 'a', title: 'كورس فيزياء' }];
  const map = [{ uid: 'b' }];
  const got = orderResults({ tokens, ranked, map });
  check('عنصر بلا uid بيتشال', got.length === 2 && uids(got) === 'a,b', uids(got));
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
