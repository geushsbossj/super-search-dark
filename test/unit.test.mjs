// اختبارات المنطق الخالص: تطبيع، تصنيف، بحث ذكي.
// بتشتغل بـ node لوحده من غير wrangler ولا داتابيز ولا نت.
//   node test/unit.test.mjs

import { normalizeAr, searchTokens, stripTashkeel } from '../src/core/normalize.js';
import { classify } from '../src/core/classify.js';
import { parseQuery, editDistance, scoreRow, expandVariants, smartSearch } from '../src/core/search.js';
import { createMemoryStore } from './memory-store.mjs';
import { BOT_COMMANDS, installCommands } from '../src/core/commands.js';

let pass = 0;
const failures = [];
function check(name, ok, extra = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${extra ? `  →  ${JSON.stringify(extra)}` : ''}`);
  }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}

console.log('\n▸ التطبيع العربي');
eq('التشكيل بيتشال', normalizeAr('كِتَابٌ'), 'كتاب');
eq('التطويل بيتشال', normalizeAr('كـــتاب'), 'كتاب');
eq('الألف بأشكالها', normalizeAr('إسلام آمن أمل'), 'اسلام امن امل');
eq('التاء المربوطة', normalizeAr('مدرسة'), 'مدرسه');
eq('الألف المقصورة', normalizeAr('مصطفى'), 'مصطفي');
eq('الهمزات', normalizeAr('مؤمن قائد'), 'مومن قايد');
eq('أرقام عربية', normalizeAr('٢٠٢٤'), '2024');
eq('أرقام فارسية', normalizeAr('۱۹۹۹'), '1999');
eq('حروف كبيرة', normalizeAr('PYTHON'), 'python');
eq('الترقيم بيتشال', normalizeAr('درس - 1 (مقدمة)!'), 'درس 1 مقدمه');
eq('"ال" بتتشال من البحث', searchTokens('الكتاب الكبير'), ['كتاب', 'كبير']);
eq('"ال" مش بتتشال من كلمة قصيرة', searchTokens('الله'), ['الله']);
eq('عرض من غير تشكيل', stripTashkeel('كِتَاب'), 'كتاب');

console.log('\n▸ التصنيف');
const cases = [
  {
    in: { title: 'كتاب تعلُّم البرمجة بلغة بايثون 2024.pdf', mime_type: 'application/pdf', kind: 'document' },
    category: 'book',
    title: 'كتاب تعلم البرمجة بلغة بايثون 2024',
    hasTags: ['برمجة', '2024'],
    review: 0,
  },
  {
    in: { title: 'Udemy - Python Course [2024] 1080p x264.mp4', mime_type: 'video/mp4', kind: 'document' },
    category: 'course',
    title: 'Udemy - Python Course',
    hasTags: ['برمجة', '2024'],
    review: 0,
  },
  {
    in: { title: 'ملفات_كورس_التصميم_الجزء_2.zip', mime_type: 'application/zip', kind: 'document' },
    category: 'archive',
    title: 'ملفات كورس التصميم الجزء 2',
    hasTags: ['تصميم', 'part2'],
    review: 0,
  },
  {
    in: { title: 'محاضرة 3 - الشبكات.mkv', mime_type: 'video/x-matroska', kind: 'document' },
    category: 'course',
    title: 'محاضرة 3 - الشبكات',
    hasTags: ['شبكات', 'part3'],
    review: 0,
  },
  {
    in: { title: 'IMG_20240101_123456.jpg', mime_type: 'image/jpeg', kind: 'photo' },
    category: 'image',
    review: 1,
  },
  {
    in: { title: 'x.pdf', mime_type: 'application/pdf', kind: 'document' },
    category: 'pdf',
    review: 1,
  },
  {
    in: { title: 'song.mp3', mime_type: 'audio/mpeg', kind: 'audio' },
    category: 'audio',
    review: 0,
  },
  {
    in: { title: 'فاتورة-2024-11.pdf', mime_type: 'application/pdf', kind: 'document' },
    category: 'pdf',
    review: 0,
  },
];

for (const c of cases) {
  const out = classify(c.in);
  check(`تصنيف: ${c.in.title} → ${c.category}`, out.category === c.category, out);
  if (c.title) check(`اسم نضيف: ${c.in.title}`, out.clean_title === c.title, out.clean_title);
  if (c.hasTags) {
    for (const tag of c.hasTags) {
      check(`تاج "${tag}" في ${c.in.title}`, out.tags.includes(tag), out.tags);
    }
  }
  if (c.review !== undefined) {
    check(`مراجعة = ${c.review}: ${c.in.title}`, out.needs_review === c.review, out);
  }
  check(`ثقة 0-100: ${c.in.title}`, out.confidence >= 0 && out.confidence <= 100, out.confidence);
}

const withCaption = classify({
  title: 'lesson3.mp4',
  caption: 'كورس المونتاج - الدرس الثالث #بريمير',
  mime_type: 'video/mp4',
  kind: 'document',
});
check('الكابشن بيدخل التصنيف', withCaption.category === 'course', withCaption);
check('هاشتاج الكابشن بقى تاج', withCaption.tags.includes('بريمير'), withCaption.tags);
check('الكابشن بيدخل نص البحث', withCaption.search_text.includes('مونتاج'), withCaption.search_text);

const arabicJunk = classify({ title: 'فيديو.mp4', kind: 'video', mime_type: 'video/mp4' });
check('اسم عربي مكرر بيتحط للمراجعة', arabicJunk.needs_review === 1, arabicJunk);

console.log('\n▸ كويري البحث');
eq('فلتر cat بالعربي', parseQuery('تصميم cat:كتاب'), { text: 'تصميم', filters: { category: 'book' } });
eq('فلتر ext', parseQuery('تقرير ext:.pdf'), { text: 'تقرير', filters: { ext: 'pdf' } });
eq('فلتر نوع', parseQuery('نوع:كورس مونتاج'), { text: 'مونتاج', filters: { category: 'course' } });
eq('بدون فلتر', parseQuery('بايثون 2024'), { text: 'بايثون 2024', filters: {} });

console.log('\n▸ تحمّل الغلطات');
eq('مسافة تعديل 0', editDistance('كتاب', 'كتاب'), 0);
eq('مسافة تعديل 1', editDistance('بايثون', 'بايثن', 2), 1);
eq('مسافة تعديل 2', editDistance('تصميم', 'تسميم', 2), 1);
check('كلمات بعيدة', editDistance('تصميم', 'شبكات', 2) > 2);
const variants = expandVariants(['بايثن']);
check('البدائل فيها الكلمة الصح', variants.includes('بايثون'), variants.slice(0, 8));
check('البدائل مش بتفرّع بلا حدود', expandVariants(['كورسالتصميم']).length <= 64);

const row = { search_text: 'كتاب تعلم البرمجة بايثون 2024 book pdf', confidence: 90, added_at: 1 };
check('تطابق تام أعلى من جزئي', scoreRow(row, ['بايثون']) > scoreRow(row, ['بايث']), [
  scoreRow(row, ['بايثون']),
  scoreRow(row, ['بايث']),
]);
check('كلمة مش موجودة = صفر', scoreRow(row, ['شبكات']) === 0);
check('غلطة واحدة بتدي درجة', scoreRow(row, ['بايثن']) > 0, scoreRow(row, ['بايثن']));

// ── البحث على مخزن في الذاكرة (نفس واجهة store) ──
console.log('\n▸ طبقات البحث');
const store = createMemoryStore();
const docs = [
  { title: 'كتاب تعلم البرمجة بلغة بايثون 2024.pdf', mime_type: 'application/pdf' },
  { title: 'Udemy - Python Course 1080p.mp4', mime_type: 'video/mp4' },
  { title: 'محاضرة 3 - الشبكات.mkv', mime_type: 'video/x-matroska' },
  { title: 'كورس التصميم الجرافيكي.zip', mime_type: 'application/zip' },
  { title: 'كتاب الاستثمار للمبتدئين.epub', mime_type: 'application/epub+zip' },
];
const uids = [];
for (const d of docs) {
  const { uid } = await store.addItem({ ...d, file_id: `f_${uidSafe(d.title)}`, file_unique_id: d.title, kind: 'document', size: 1000 });
  uids.push(uid);
  const item = await store.getItem(uid);
  await store.saveClassification(item.id, { ...classify({ ...d, kind: 'document' }), classified_at: 1 });
}

function uidSafe(s) {
  return Buffer.from(s).toString('hex').slice(0, 10);
}

let r = await smartSearch(store, 'بايثون');
check('تطابق تام: بايثون', r.kind === 'exact' && r.items[0].title.includes('بايثون'), r.kind);

r = await smartSearch(store, 'بايثن');
check('غلطة واحدة: بايثن → بايثون', r.items.length > 0 && r.items[0].title.includes('بايثون'), { kind: r.kind, n: r.items.length });

r = await smartSearch(store, 'البرمجه');
check('"ال" والهاء: البرمجه', r.items.length > 0 && r.items[0].title.includes('البرمجة'), r.kind);

r = await smartSearch(store, 'شبك');
check('بحث جزئي: شبك', r.items.length > 0 && r.items[0].title.includes('الشبكات'), r.kind);

r = await smartSearch(store, '2024');
check('بحث برقم: 2024', r.items.length >= 1 && r.items.every((x) => x.search_text.includes('2024')), r.kind);

r = await smartSearch(store, 'استسمار');
check('حروف متلخبطة: استسمار → استثمار', r.items.length > 0 && r.items[0].title.includes('الاستثمار'), { kind: r.kind, n: r.items.length });

r = await smartSearch(store, 'تصميم cat:ارشيف');
check('فلتر التصنيف بالعربي: أرشيف + تصميم', r.items.length > 0 && r.items[0].category === 'archive', { kind: r.kind, n: r.items.length });

r = await smartSearch(store, 'تصميم cat:كورس');
check('فلتر بيستبعد اللي بره التصنيف (مش بيرجع حاجة غلط)', r.items.length === 0 || r.items.every((x) => x.category === 'course'), r.kind);

r = await smartSearch(store, 'ext:pdf');
check('فلتر لوحده من غير كلمة', r.items.length > 0 && r.items.every((x) => x.ext === 'pdf'), r.kind);

r = await smartSearch(store, 'كتاب');
check('بحث بكلمة عادية', r.items.length >= 1 && r.items[0].category === 'book', r.kind);

// مفيش تطابق حقيقي: مفيش "أقرب حاجة" تتعرض كأنها نتيجة
const oddStore = createMemoryStore();
await oddStore.addItem({ title: 'xyz.txt', file_id: 'f1', file_unique_id: 'u1', kind: 'document' });
const odd = await oddStore.getItem((await oddStore.searchCandidates({ tokens: [], mode: 'all' }))[0].uid);
await oddStore.saveClassification(odd.id, { search_text: 'xyz', category: 'document', confidence: 80 });
r = await smartSearch(oddStore, 'qqqq');
check('كلمة مش موجودة خالص → مفيش نتايج، مش أقرب ملف', r.items.length === 0 && r.kind === 'none', r.kind);

// كلمة واحدة من كويري من كلمتين مش كفاية: الملف مش نتيجة
r = await smartSearch(oddStore, 'xyz محاسبة');
check('كلمة واحدة بس من الكويري → مفيش نتايج', r.items.length === 0 && r.kind === 'none', r.kind);

// الغلطة الحقيقية لسه بتتطابق (تحمّل الغلطات شغال): حرف ناقص في كلمة طويلة
const typoStore = createMemoryStore();
await typoStore.addItem({ title: 'python.txt', file_id: 'f2', file_unique_id: 'u2', kind: 'document' });
const typoItem = await typoStore.getItem((await typoStore.searchCandidates({ tokens: [], mode: 'all' }))[0].uid);
await typoStore.saveClassification(typoItem.id, { search_text: 'python', category: 'document', confidence: 80 });
r = await smartSearch(typoStore, 'pythn');
check('حرف ناقص لسه بيلاقي الملف', r.items.length === 1 && r.kind === 'fuzzy', r.kind);
// ⚠️ الكلمة القصيرة (٤ حروف) ما بتاخدش تحمّل غلطة: «جزة» كلمة تانية غير «جزمة».
r = await smartSearch(oddStore, 'xyzz');
check('كلمة قصيرة بحرف زيادة مش مطابقة', r.items.length === 0 && r.kind === 'none', r.kind);
// ⚠️ حرف بدل حرف مش غلطة، ده كلمة تانية: «جزمة» مش «حزمة». التبديل الحر كان
// بيرجّع مستندات ملهاش علاقة (شكوى طارق)، فبقى مرفوض.
r = await smartSearch(oddStore, 'xyq');
check('حرف مختلف = كلمة تانية، مش نتيجة', r.items.length === 0 && r.kind === 'none', r.kind);

r = await smartSearch(store, 'zzzzzzzz');
check('كلام ملهوش أي علاقة → مفيش نتايج', r.items.length === 0 && r.kind === 'none', r.kind);

// ── منيو الأوامر في تيليجرام ──
const WANT = ['s', 'domain', 'user', 'email', 'phone', 'ip', 'cookie', 'pass', 'help'];
check('منيو الأوامر فيها كل الأوامر المطلوبة', WANT.every((c) => BOT_COMMANDS.some((x) => x.command === c)), JSON.stringify(BOT_COMMANDS.map((x) => x.command)));
check('كل أمر بصيغة تيليجرام وبوصف عربي قصير', BOT_COMMANDS.every((c) => /^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length > 0 && c.description.length <= 64), JSON.stringify(BOT_COMMANDS));
check('مفيش أمر مكرر', new Set(BOT_COMMANDS.map((c) => c.command)).size === BOT_COMMANDS.length);

const calls = [];
const fakeMessenger = {
  async setMyCommands(list) { calls.push(['menu', list.length]); return { ok: true }; },
  async setChatMenuButton() { calls.push(['button']); return { ok: true }; },
};
const menuRes = await installCommands(fakeMessenger);
check('installCommands بينادي setMyCommands وsetChatMenuButton', menuRes.menu && menuRes.button && calls.length === 2, JSON.stringify(calls));
check('بيبعت الأوامر كلها', calls[0] && calls[0][1] === BOT_COMMANDS.length, JSON.stringify(calls));

const brokenMessenger = {
  async setMyCommands() { return { ok: false, description: 'nope' }; },
  async setChatMenuButton() { throw new Error('boom'); },
};
const brokenRes = await installCommands(brokenMessenger, () => {});
check('فشل المنيو مش بيوقف البوت', brokenRes.menu === false && brokenRes.button === false, JSON.stringify(brokenRes));

console.log(`\n${'─'.repeat(50)}`);
console.log(`النتيجة: ${pass} نجح، ${failures.length} فشل`);
if (failures.length) {
  console.log('اللي فشل:');
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failures.length ? 1 : 0);
