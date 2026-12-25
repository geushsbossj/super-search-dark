// ترتيب نتايج البحث: الاسم اللي فيه كل الكلمات الأول، وبعده قوة دليل المحتوى.
//
// اللي المستخدم شافه (٢٥ ديسمبر): البحث بقى بيلاقي الكتاب في المحتوى، بس
// مطابقات المحتوى كانت بتتزق ورا مطابقات الاسم — متوسط رتبة الهدف ٧٠.٢.
// والقياس والرد كانوا بيكتبوا الترتيب مرتين، فالاتنين اتفرّقوا. الاختبار ده
// بيقفل الدالة الواحدة اللي الاتنين بيستخدموها.
import { orderResults } from '../src/core/commands.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };
const uids = (list) => list.map((o) => String(o.uid)).join(',');

const tokens = ['كورس', 'فيزياء'];

// ١) مطابقة محتوى قوية (اسمها فيه كل الكلمات + ٤٠ قطعة) بتغلب أول نتيجة في
// ترتيب الداتابيز اللي اسمها فيه الكلمات بس مفيش دليل محتوى.
{
  const ranked = [
    { uid: 'db1', title: 'كورس فيزياء ١' },
    { uid: 'db2', title: 'كورس كيمياء' },
  ];
  const map = [{ uid: 'map1', title: 'كورس فيزياء حديثة' }];
  const counts = new Map([['map1', 40], ['db1', 2]]);
  const got = orderResults({ tokens, ranked, map, mapCounts: counts });
  check('دليل المحتوى بيرتّب مطابقة الاسم الكاملة', uids(got) === 'map1,db1,db2', uids(got));
}

// ٢) مطابقة محتوى اسمه مش فيه الكلمات بتفضل ورا مطابقة الاسم — الدليل مش
// أقوى من الاسم نفسه.
{
  const ranked = [{ uid: 'db1', title: 'كورس فيزياء ١' }];
  const map = [{ uid: 'map1', title: 'ملزمة تانية' }];
  const counts = new Map([['map1', 400]]);
  const got = orderResults({ tokens, ranked, map, mapCounts: counts });
  check('الاسم الكامل قبل مطابقة محتوى بلا اسم', uids(got) === 'db1,map1', uids(got));
}

// ٣) نص الاسم: اللي فيه كلمتين قبل اللي فيه كلمة واحدة.
{
  const ranked = [{ uid: 'one', title: 'كورس تصميم' }];
  const map = [{ uid: 'two', title: 'كورس فيزياء' }];
  const got = orderResults({ tokens, ranked, map });
  check('كلمات أكتر في الاسم الأول', uids(got) === 'two,one', uids(got));
}

// ٤) نفس الملف في الترتيب والخريطة بيظهر مرة واحدة، وبالشكل اللي جه من
// الترتيب (فيه بيانات الرد).
{
  const ranked = [{ uid: 'x', title: 'كورس فيزياء', line: 'سطر' }];
  const map = [{ uid: 'x', title: 'كورس فيزياء', inside: true }];
  const got = orderResults({ tokens, ranked, map });
  check('مفيش تكرار', got.length === 1 && uids(got) === 'x', uids(got));
  check('الشكل من الترتيب', got[0].line === 'سطر' && !got[0].inside, JSON.stringify(got[0]));
}

// ٥) من غير كلمات: ترتيب الداتابيز زي ما هو، والخريطة بعده.
{
  const ranked = [{ uid: 'a', title: 'أ' }, { uid: 'b', title: 'ب' }];
  const map = [{ uid: 'c', title: 'ج' }];
  const got = orderResults({ tokens: [], ranked, map });
  check('من غير كلمات الترتيب محفوظ', uids(got) === 'a,b,c', uids(got));
}

// ٦) عدّ القطع بيتجاهل لما الخريطة تكون رجعت «بعض الكلمات» (complete=false
// في النداء) — بنمرّر null ساعتها، فالمطابقة بتترتب بالاسم بس.
{
  const ranked = [{ uid: 'a', title: 'كورس فيزياء' }];
  const map = [{ uid: 'b', title: 'كورس فيزياء' }, { uid: 'c', title: 'كورس فيزياء' }];
  const got = orderResults({ tokens, ranked, map, mapCounts: null });
  check('من غير عدّ قطع الترتيب الأصلي محفوظ', uids(got) === 'a,b,c', uids(got));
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
