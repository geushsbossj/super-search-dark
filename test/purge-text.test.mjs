// مسح فهرسة المستبعدين: المقاطع والنص والكيانات وفهرس البحث بيتشالوا،
// والملف نفسه (الصف) بيفضل موجود عشان الأرشيف ما يتأثرش.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';
import { splitChunks } from '../src/core/entities.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-purge.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const raw = store._db.raw;
const now = Math.floor(Date.now() / 1000);

const add = async (title, text) => {
  await store.addItem({ file_id: title, file_unique_id: title, kind: 'document', title, clean_title: title,
    mime_type: 'application/zip', ext: 'zip', size: 1_000_000, chat_id: -1, message_id: 1, added_by: 1, added_at: now });
  const row = raw.prepare('SELECT uid, id FROM items WHERE title = ?').get(title);
  if (text) {
    await store.ingestText(row.uid, { text_status: 'done', text_chars: text.length, lines: 2, extracted_at: now,
      text_excerpt: text, search_text: normalizeForSearch(title), chunks: splitChunks(text) });
  }
  return row.id;
};

const leak = await add('vidar_20260101.zip', 'قايمة لوجين مسروقة '.repeat(500));
const course = await add('كورس المونتاج', 'درس مونتاج '.repeat(500));
const leakChunksBefore = raw.prepare('SELECT count(*) AS n FROM chunks WHERE item_id = ?').get(leak).n;
ok('المستبعد عنده مقاطع قبل المسح', leakChunksBefore > 0, String(leakChunksBefore));

const r = await store.purgeText({ patterns: ['vidar'], vacuum: false });
ok('اتمسح ملف واحد', r.items === 1, JSON.stringify(r));
ok('المقاطع اتشالت', raw.prepare('SELECT count(*) AS n FROM chunks WHERE item_id = ?').get(leak).n === 0, 'chunks');
ok('الكورس ما اتلمسش', raw.prepare('SELECT count(*) AS n FROM chunks WHERE item_id = ?').get(course).n > 0, 'course chunks');
const row = raw.prepare('SELECT text_chars, text_excerpt, search_text, text_status FROM items WHERE id = ?').get(leak);
ok('النص اتشال', Number(row.text_chars) === 0 && String(row.text_excerpt || '') === '', JSON.stringify(row));
ok('نص البحث اتشال', String(row.search_text || '') === '', row.search_text);
ok('اتعلّم مستبعد', row.text_status === 'excluded', row.text_status);
ok('الصف نفسه لسه موجود (الأرشيف ما اتلمسش)', !!raw.prepare('SELECT id FROM items WHERE id = ?').get(leak), 'row');
ok('الكورس نصه لسه موجود', Number(raw.prepare('SELECT text_chars FROM items WHERE id = ?').get(course).text_chars) > 0, 'course text');
// فهرس المقاطع ما بيرجعش حاجة للكلمة
const hit = raw.prepare("SELECT count(*) AS n FROM chunks_fts WHERE chunks_fts MATCH ?").get('مسروقة').n;
ok('فهرس المقاطع ما بقاش يلاقي كلمة المستبعد', Number(hit) === 0, String(hit));
// تشغيل تاني ما بيعملش حاجة
const r2 = await store.purgeText({ patterns: ['vidar'], vacuum: false });
ok('تشغيل تاني ما بيعملش حاجة', r2.items === 0 && r2.chunks === 0, JSON.stringify(r2));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
