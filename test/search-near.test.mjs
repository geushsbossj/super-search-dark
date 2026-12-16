// كلمة قريبة من كلمة البحث في الحروف مش نتيجة.
//
// طارق: "بكتب كلمة بتجيبلي نتايج عن حاجة تانية خالص — «جزمة» وبتجيب
// «كوباية مية»". اللي هنا: الكلمة اللي فرقها حرف *متلخبط* أو حرف ناقص/زايد
// غلطة كتابة وبتتقبل، والكلمة اللي فرقها حرف تاني خالص كلمة مختلفة ومش
// نتيجة — حتى لو مفيش أي نتيجة تانية.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';
import { smartSearch, typoEdits } from '../src/core/search.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-search-near.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);

const add = async (title, chunks = [], ageDays = 5) => {
  await store.addItem({ file_id: `f-${title}`, file_unique_id: `u-${title}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000,
    chat_id: -100555, message_id: 1, added_by: 1, added_at: now - Math.round(ageDays * 86400) });
  const row = store._db.raw.prepare('SELECT uid FROM items WHERE title = ?').get(title);
  const list = chunks.map((t, k) => ({ ord: k, char_start: k * 60, text: t, search_text: normalizeForSearch(t) }));
  await store.ingestText(row.uid, { text_status: 'done', text_chars: chunks.join(' ').length,
    lines: Math.max(1, list.length), extracted_at: now, text_excerpt: chunks.join(' ').slice(0, 1200),
    search_text: normalizeForSearch(title), chunks: list });
  return String(row.uid);
};

// ملف فيه «حزمة» وملف تاني فيه «جزمة» — كلمتين مختلفتين بحرف واحد.
await add('كورس الفوتوشوب كامل', ['حزمة الأدوات كلها جوه الملف', 'شرح كل أداة'], 20);
await add('ملف ملاحظات شخصية', ['اشتريت جزمة جديدة من السوق'], 12);
// غلطة كتابة حقيقية: حرف ناقص من «بايثون»
await add('كورس بايثون من الصفر', ['بايثون متغيرات ودوال'], 8);
// غلطة حرف متلخبط: «ت» بدل «ط»
await add('دبلومة التصميم الجرافيكي', ['تصميم الشعارات'], 6);

const q = (text) => smartSearch(store, text, { limit: 10, filters: { chat_id: -100555 }, answerLimit: 5 });
const titles = (r) => (r.items || []).map((x) => x.clean_title || x.title);

check('مسافة الغلطة: حزمة ≠ جزمة', typoEdits('حزمة', 'جزمة', 1) > 1, String(typoEdits('حزمة', 'جزمة', 1)));
check('مسافة الغلطة: بايثن = بايثون بحرف ناقص', typoEdits('بايثن', 'بايثون', 1) === 1, String(typoEdits('بايثن', 'بايثون', 1)));
check('مسافة الغلطة: تصميم/تسميم حرف متلخبط', typoEdits('تصميم', 'تسميم', 1) === 1, String(typoEdits('تصميم', 'تسميم', 1)));
check('مسافة الغلطة: كلمتين بعيدتين', typoEdits('تصميم', 'شبكات', 2) > 2, String(typoEdits('تصميم', 'شبكات', 2)));

// ⚠️ الحالة اللي المستخدم شافها: مفيش أي ملف فيه الكلمة اللي كتبها، وفيه ملف
// فيه كلمة قريبة منها بحرف. البحث كان بيرجّع الملف ده كأنه نتيجة. لازم يرجع
// صفر — «مفيش نتايج» أصدق من مستند ملهوش علاقة.
const DB2 = '/tmp/reven-search-near2.db';
rmSync(DB2, { force: true });
const store2 = createSqliteStore(DB2);
ensureSchema(store2._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
await store2.addItem({ file_id: 'f-h', file_unique_id: 'u-h', kind: 'document', title: 'كورس الفوتوشوب كامل',
  clean_title: 'كورس الفوتوشوب كامل', mime_type: 'application/pdf', ext: 'pdf', size: 1000,
  chat_id: -100556, message_id: 1, added_by: 1, added_at: now - 5 * 86400 });
const rowH = store2._db.raw.prepare('SELECT uid FROM items WHERE title = ?').get('كورس الفوتوشوب كامل');
await store2.ingestText(rowH.uid, { text_status: 'done', text_chars: 40, lines: 1, extracted_at: now,
  text_excerpt: 'حزمة الأدوات كلها جوه الملف', search_text: normalizeForSearch('كورس الفوتوشوب كامل'),
  chunks: [{ ord: 0, char_start: 0, text: 'حزمة الأدوات كلها جوه الملف', search_text: normalizeForSearch('حزمة الأدوات كلها جوه الملف') }] });
const q2 = (text) => smartSearch(store2, text, { limit: 10, filters: { chat_id: -100556 }, answerLimit: 5 });
const lonely = await q2('جزمة');
check('كلمة قريبة بحرف ومفيش مطابقة: مفيش نتايج خالص', (lonely.items || []).length === 0, JSON.stringify(titles(lonely)));
const lonely2 = await q2('كوباية');
check('كلمة تانية ملهاش علاقة: مفيش نتايج', (lonely2.items || []).length === 0, JSON.stringify(titles(lonely2)));
rmSync(DB2, { force: true });

let r = await q('جزمة');
check('جزمة: الملف اللي فيه جزمة موجود', titles(r).includes('ملف ملاحظات شخصية'), JSON.stringify(titles(r)));
check('جزمة: ملف «حزمة» مش نتيجة', !titles(r).includes('كورس الفوتوشوب كامل'), JSON.stringify(titles(r)));

r = await q('حزمة');
check('حزمة: ملف الحزمة الأول', titles(r)[0] === 'كورس الفوتوشوب كامل', JSON.stringify(titles(r)));
check('حزمة: ملف «جزمة» مش نتيجة', !titles(r).includes('ملف ملاحظات شخصية'), JSON.stringify(titles(r)));

r = await q('بايثن');
check('غلطة كتابة: «بايثن» بتلاقي «بايثون»', titles(r).includes('كورس بايثون من الصفر'), JSON.stringify(titles(r)));

r = await q('تسميم');
check('حرف متلخبط: «تسميم» بتلاقي «تصميم»', titles(r).includes('دبلومة التصميم الجرافيكي'), JSON.stringify(titles(r)));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
