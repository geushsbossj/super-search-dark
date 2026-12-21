// سطر النتيجة في الملف لازم يكون السطر اللي فيه الكلمة المميزة، مش أول سطر.
//
// اللي المستخدم شافه: بحث عن «كورس موشن جرافيك» طلّع الملف صح، لكن السطر
// اللي تحت اسمه كان «كورس» — أول كلمة في الكويري، وأول سطر في كل ملف تقريبًا.
// يعني الملف صح والسطر غلط، وده اللي بيتقري كأنه نتيجة غلط.
import { smartSearch } from '../src/core/search.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const rows = [
  { uid: 'right', title: 'كورس موشن جرافيك كامل 2024', clean_title: 'كورس موشن جرافيك كامل 2024',
    search_text: 'كورس موشن جرافيك كامل شرح احترافي', added_at: 1000, confidence: 90 },
];
for (let i = 0; i < 20; i += 1) {
  rows.push({ uid: `junk${i}`, title: `كورس تصميم ${i}`, clean_title: `كورس تصميم ${i}`,
    search_text: `كورس تصميم عام ${i}`, added_at: 5000 + i, confidence: 80 });
}
const chunks = [
  { uid: 'right', title: 'كورس موشن جرافيك كامل 2024', clean_title: 'كورس موشن جرافيك كامل 2024',
    chunk_text: 'كورس\n' + 'سطر في أول الملف لا علاقة له بالبحث\n'.repeat(3) + 'موشن جرافيك كامل من الصفر للاحتراف\n', char_start: 0 },
  ...Array.from({ length: 5 }, (_, i) => ({ uid: `junk${i}`, title: `كورس تصميم ${i}`, clean_title: `كورس تصميم ${i}`,
    chunk_text: `كورس تصميم عام ${i}\n`, char_start: 0 })),
];

const store = {
  async searchCandidates({ tokens, mode, limit }) {
    const has = (r) => tokens.every((t) => r.search_text.includes(t));
    const any = (r) => tokens.some((t) => r.search_text.includes(t));
    return (mode === 'all' ? rows.filter(has) : rows.filter(any)).slice(0, limit);
  },
  async searchEntities() { return []; },
  async searchChunks({ tokens, mode, limit }) {
    const has = (c) => tokens.every((t) => c.chunk_text.includes(t));
    const any = (c) => tokens.some((t) => c.chunk_text.includes(t));
    return (mode === 'all' ? chunks.filter(has) : chunks.filter(any)).slice(0, limit);
  },
};

// ١) الملف الصح أول واحد
const r = await smartSearch(store, 'كورس موشن جرافيك', { limit: 10 });
check('الملف الصح أول النتايج', r.items[0]?.uid === 'right', r.items.map((x) => x.uid).join(','));
check('الملف الصح أول واحد في الملف كمان', r.fileItems[0]?.uid === 'right', r.fileItems.map((x) => x.uid).join(','));

// ٢) السطر المعروض هو اللي فيه الكلمة المميزة
const line = r.fileItems.find((x) => x.uid === 'right')?.line || '';
check('السطر فيه الكلمة المميزة', /موشن/.test(line), line);
check('السطر مش أول سطر في الملف', !/^كورس$/.test(line.trim()), line);

// ٣) سؤال مالوش علاقة: مفيش نتايج، ومفيش ملف
const none = await smartSearch(store, 'zzz لا يوجد شيء هنا', { limit: 10 });
check('سؤال مالوش علاقة = صفر نتايج', (none.items || []).length === 0, String((none.items || []).length));
check('ومفيش ملف', !none.fileItems || none.fileItems.length === 0, JSON.stringify((none.fileItems || []).length));

// ٤) الملف ما بيحملش صفوف أضعف من اللي الرد بيقبلها
const fileUids = new Set((r.fileItems || []).map((x) => x.uid));
const answerUids = new Set((r.items || []).map((x) => x.uid));
check('كل اللي في الرد موجود في الملف', [...answerUids].every((u) => fileUids.has(u)), [...answerUids].join(','));

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
