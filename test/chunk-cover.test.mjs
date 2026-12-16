// تغطية المقاطع: البحث في الداتابيز كان بيفهرس أول ١٢٠٠ حرف بس من كل ملف.
//
// المشكلة اللي اتقاست في الإنتاج: «كورس» و«مونتاج» رجّعوا صفر مرشح وLIKE كمان
// صفر، مع إن 884 ملف في القناة وكلهم عندهم نص بحث. السبب: CHUNK_SIZE 400 ×
// MAX_CHUNKS 3 = ١٢٠٠ حرف. أي كلمة بعد كده مكانها الكوربس بس (تنزيل مئات
// الميجا لكل استعلام). هنا بنقيس التوسيع لـ٨٠٠٠ حرف + السقف الكلي.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';
import { splitChunks, chunkMaxCount } from '../src/core/entities.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

ok('السقف الجديد ٢٠ مقطع = ٨٠٠٠ حرف', chunkMaxCount() === 20, String(chunkMaxCount()));
const chunks = splitChunks('أ'.repeat(20000));
ok('٢٠ مقطع من نص ٢٠ ألف حرف', chunks.length === 20, String(chunks.length));
ok('التغطية ٨٠٠٠ حرف', chunks.reduce((a, c) => a + c.text.length, 0) === 8000, String(chunks.reduce((a, c) => a + c.text.length, 0)));

const DB = '/tmp/reven-chunk-cover.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const raw = store._db.raw;

// ملف كلمته المميزة بعد الحرف ١٢٠٠: قبل التوسيع مش موجودة في الفهرس.
const title = 'كتاب الزراعة';
// الكلمة على حرف ~٤٠٠٠: بعد الـ١٢٠٠ القديمة، وجوه الـ٨٠٠٠ الجديدة.
const deep = `${'حشو '.repeat(800)}بصل أخضر${' حشو'.repeat(1600)}`;
await store.addItem({ file_id: 'f1', file_unique_id: 'u1', kind: 'document', title, clean_title: title,
  mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -100222, message_id: 1, added_by: 1, added_at: now });
const row = raw.prepare('SELECT uid, id FROM items WHERE title = ?').get(title);
await store.ingestText(row.uid, { text_status: 'done', text_chars: deep.length, lines: 1, extracted_at: now,
  text_excerpt: deep, search_text: normalizeForSearch(title), chunks: splitChunks(deep) });

ok('النص المفهرس بقى ٨٠٠٠ حرف', raw.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM chunks WHERE item_id = ?').get(row.id).n === 8000,
  String(raw.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM chunks WHERE item_id = ?').get(row.id).n));
const hit = await store.searchChunks({ tokens: ['بصل'], mode: 'all', limit: 5 });
ok('كلمة بعد الحرف ١٢٠٠ بقت تتلاقى', hit.length === 1, JSON.stringify(hit.length));

// ── الترقية للملفات القديمة: من text_excerpt الموجود، من غير أي تنزيل ──
// ملف اتحفظ بمقاطع ١٢٠٠ حرف (الحالة القديمة)
await store.addItem({ file_id: 'f2', file_unique_id: 'u2', kind: 'document', title: 'كتاب تاني', clean_title: 'كتاب تاني',
  mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -100222, message_id: 2, added_by: 1, added_at: now });
const row2 = raw.prepare('SELECT uid, id FROM items WHERE title = ?').get('كتاب تاني');
await store.ingestText(row2.uid, { text_status: 'done', text_chars: deep.length, lines: 1, extracted_at: now,
  text_excerpt: deep, search_text: normalizeForSearch('كتاب تاني'), chunks: splitChunks(deep).slice(0, 3) });
ok('الملف القديم عنده ١٢٠٠ حرف بس', raw.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM chunks WHERE item_id = ?').get(row2.id).n === 1200, 'old');
raw.prepare("DELETE FROM settings WHERE key = 'chunks_cover'").run();
// صفحة واحدة صغيرة: الترقية لازم تكمّل كل الملفات، مش تقف عند حجم الصفحة.
const bf = await store.backfillChunks({ limit: 1 });
ok('الترقية شغلت على الملفين', bf.done === 2, JSON.stringify(bf));
ok('الملف القديم بقى ٨٠٠٠ حرف', raw.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM chunks WHERE item_id = ?').get(row2.id).n === 8000, 'still old');
const bf2 = await store.backfillChunks();
ok('الترقية ما بتتكررش', bf2.skipped === true, JSON.stringify(bf2));

// ── السقف الكلي: لو النص المفهرس عدّى السقف، الباقي ما بيتضافش ──
process.env.CHUNK_TOTAL_CHARS = '9000';
const DB2 = '/tmp/reven-chunk-cap.db';
rmSync(DB2, { force: true });
const s2 = createSqliteStore(DB2);
ensureSchema(s2._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
await s2.addItem({ file_id: 'f3', file_unique_id: 'u3', kind: 'document', title: 'أ', clean_title: 'أ',
  mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -100333, message_id: 1, added_by: 1, added_at: now });
const r3 = s2._db.raw.prepare('SELECT uid, id FROM items WHERE title = ?').get('أ');
await s2.ingestText(r3.uid, { text_status: 'done', text_chars: deep.length, lines: 1, extracted_at: now,
  text_excerpt: deep, search_text: 'ا', chunks: splitChunks(deep) });
const total = s2._db.raw.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM chunks').get().n;
ok('السقف الكلي اتحترم', total <= 9000, String(total));
delete process.env.CHUNK_TOTAL_CHARS;

rmSync(DB, { force: true });
rmSync(DB2, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
