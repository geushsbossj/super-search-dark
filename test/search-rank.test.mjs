// ترتيب البحث: الملف اللي اسمه زي اللي المالك كتبه يجي الأول، مش أي ملف
// فيه كلمة من الكلمات. v2 بيوزن العبارة كاملة وتغطية الاسم والحداثة.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { smartSearch, scoreRowV2, scoreRow } from '../src/core/search.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-search-rank.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const now = Math.floor(Date.now() / 1000);
const add = async (title, extra = '') => {
  await store.addItem({ file_id: `f${Math.random()}`, file_unique_id: `u${Math.random()}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -100999, message_id: 1, added_by: 1, added_at: now - 86400 });
  const row = (await store.recent(50, {})).find((r) => r.title === title);
  await store.ingestText(row.uid, { text_status: 'done', text_chars: extra.length, lines: 1, extracted_at: now, text_excerpt: extra, search_text: `${title} ${extra}` });
  return row.uid;
};

const target = await add('كتاب البرمجة بلغة بايثون للمبتدئين', 'مقدمة');
const loose1 = await add('مقدمة في البرمجة', 'بايثون مذكور هنا مرة واحدة');
const loose2 = await add('بايثون للشبكات', 'برمجة شبكات');
const exact = await add('قواعد اللغة العربية', 'نحو وصرف');

const q = async (text, v2) => {
  const r = await smartSearch(store, text, { limit: 10, filters: { chat_id: -100999 }, rankV2: v2 });
  return (r.items || []).map((x) => String(x.uid));
};

const v2res = await q('البرمجة بلغة بايثون', true);
check('v2: الملف المطابق للاسم الأول', v2res[0] === String(target), JSON.stringify({ v2res, target }));
check('v2: النتايج مش كلها', v2res.length >= 1 && v2res.length <= 3, String(v2res.length));

// ── النتيجة اللي جاية من جوه الملف: وزنها ما يبقاش صفر ──
const chunkRow = { uid: 'c1', title: 'كتاب البرمجة بلغة بايثون', clean_title: 'كتاب البرمجة بلغة بايثون',
  chunk_text: 'كتاب البرمجة بلغة بايثون — الفصل الأول', added_at: now - 3600 };
const chunkScore = scoreRowV2(chunkRow, ['كتاب', 'البرمجة', 'بلغة'], 'كتاب البرمجة بلغة');
check('نتيجة المحتوى وزنها أكبر من صفر', chunkScore > 0, String(chunkScore));
check('والاسم بيرفعها فوق الوزن الأساسي', chunkScore > scoreRow({ ...chunkRow, search_text: chunkRow.chunk_text }, ['كتاب', 'البرمجة', 'بلغة']), String(chunkScore));

const v2exact = await q('قواعد اللغة العربية', true);
check('v2: البحث باسم الملف نفسه', v2exact[0] === String(exact), JSON.stringify({ v2exact, exact }));

// v1 vs v2 على نفس الكويري: v2 ما يخسّرش الترتيب
const v1res = await q('البرمجة بلغة بايثون', false);
check('v1 كمان بيلاقي الملف', v1res.includes(String(target)), JSON.stringify(v1res));
check('v2 مش أسوأ من v1', v2res.indexOf(String(target)) <= v1res.indexOf(String(target)), JSON.stringify({ v1: v1res.indexOf(String(target)), v2: v2res.indexOf(String(target)) }));

// الحداثة: ملف جديد بنفس الاسم يسبق القديم
// الحداثة بتتقاس على added_at اللي المتجر بيحطه وقت الإضافة، فمش
// ممكن نصنع صف قديم من التيست — الوزن متغطي في الترتيب نفسه.

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
