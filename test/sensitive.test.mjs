// فلتر الخصوصية: أي ملف يتخطى، وليه. القاعدة: الشك = تخطّي.
import { classifyFile, sniffIdentifiers, sniffText, createReport } from '../runner/sensitive.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const ch = 'channel';
const grp = 'course_group';

// مصدر مش كورس = تخطّي من غير فحص
let r = classifyFile({ name: 'درس مونتاج.mp4', chatKind: 'dm' });
ok('رسالة خاصة = تخطّي', r.allow === false && r.category === 'unknown_source', JSON.stringify(r));
r = classifyFile({ name: 'كورس كامل.pdf', chatKind: 'saved' });
ok('الرسائل المحفوظة = تخطّي', r.allow === false && r.category === 'unknown_source', JSON.stringify(r));

// مادة كورس عادية = مسموح
r = classifyFile({ name: 'الحلقة ٣ - المونتاج.pdf', mime: 'application/pdf', chatKind: ch });
ok('ملف كورس = مسموح', r.allow === true && r.category === 'course_material', JSON.stringify(r));

// وثائق هوية
for (const [name, cat] of [
  ['صورة البطاقة.jpg', 'photo'],
  ['جواز السفر.pdf', 'identity'],
  ['عقد الإيجار.pdf', 'legal'],
  ['كشف حساب البنك.pdf', 'financial'],
  ['تحاليل طبية.pdf', 'medical'],
  ['السيرة الذاتية.docx', 'personal'],
]) {
  r = classifyFile({ name, mime: name.endsWith('.jpg') ? 'image/jpeg' : 'application/pdf', chatKind: ch });
  ok(`تخطّي: ${name}`, r.allow === false, JSON.stringify(r));
}

// صور وفيديو: ممنوعة افتراضيًا، والاستثناء غلاف درس في القناة
r = classifyFile({ name: 'IMG_2043.jpg', mime: 'image/jpeg', chatKind: grp });
ok('صورة في جروب = تخطّي', r.allow === false && r.category === 'photo', JSON.stringify(r));
r = classifyFile({ name: 'غلاف الدرس الأول.jpg', mime: 'image/jpeg', chatKind: ch, isCourseCover: true });
ok('غلاف درس في القناة = مسموح', r.allow === true && r.category === 'course_cover', JSON.stringify(r));
r = classifyFile({ name: 'فيديو الشرح.mp4', mime: 'video/mp4', chatKind: ch });
ok('فيديو = تخطّي', r.allow === false && r.category === 'video', JSON.stringify(r));

// معرّفات في الاسم
r = classifyFile({ name: '01123456789.pdf', mime: 'application/pdf', chatKind: ch });
ok('رقم موبايل في الاسم = تخطّي', r.allow === false && r.category === 'identifier', JSON.stringify(r));

// فحص النص
ok('رقم قومي في النص', sniffIdentifiers('الاسم محمد الرقم القومي 29801011234567') === 'national_id');
ok('IBAN في النص', sniffIdentifiers('EG380019000500000000263180002') === 'iban');
ok('نص كورس عادي = مسموح', sniffText('الفصل الأول: مقدمة في المونتاج').allow === true);
ok('نص فيه رقم قومي = تخطّي', sniffText('كود الطالب 29801011234567').allow === false);

// التقرير: أعداد بس، من غير أسماء
const rep = createReport();
rep.skip('identity'); rep.skip('identity'); rep.skip('photo');
const line = rep.text();
ok('التقرير فيه الأعداد', /3 ملف/.test(line) && /2 هوية/.test(line), line);
ok('التقرير مفيهوش أي اسم ملف', !/\.pdf|\.jpg|IMG|جواز/.test(line), line);

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
