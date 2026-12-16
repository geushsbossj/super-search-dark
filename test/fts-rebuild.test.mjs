// فهرس البحث النصي (FTS) لو فاضي، كل بحث بيرجّع «مفيش نتيجة» والملفات موجودة.
//
// ده اللي شفناه في الإنتاج: صفر مرشح على «كورس» والداتابيز فيها 884 ملف،
// والكوربس شايف 1216 قطعة فيها الكلمة. الفهرسين (items_fts وchunks_fts) متزامنين
// بالـtriggers، فلو اتعملوا بعد ما الصفوف كانت موجودة بيفضلوا فاضيين.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { normalizeForSearch } from '../src/core/normalize.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-fts-rebuild.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const raw = store._db.raw;

const addItem = async (title, chunks = []) => {
  await store.addItem({ file_id: `f-${title}`, file_unique_id: `u-${title}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -100111,
    message_id: 1, added_by: 1, added_at: now });
  const row = raw.prepare('SELECT uid, id FROM items WHERE title = ?').get(title);
  const list = chunks.map((t, k) => ({ ord: k, char_start: k * 60, text: t, search_text: normalizeForSearch(t) }));
  if (chunks.length) {
    await store.ingestText(row.uid, { text_status: 'done', text_chars: chunks.join(' ').length, lines: list.length,
      extracted_at: now, text_excerpt: chunks.join(' ').slice(0, 1200), search_text: normalizeForSearch(title), chunks: list });
  }
  return row;
};

const a = { uid: 'u1' };
const b = { uid: 'u2' };

// ── نفس العطل اللي في الإنتاج: الصفوف اتضافت والـtriggers مش موجودين، فالفهرس
// فاضي والصفوف موجودة. بنعيد بناء الداتابيز من الأول بالطريقة دي (مش delete-all
// على جدول محتوى — ده بيفسد الداتابيز لأن الـdelete trigger بيحاول يشيل حاجة
// مش موجودة في الفهرس).
raw.exec('DROP TRIGGER IF EXISTS items_fts_ai');
raw.exec('DROP TRIGGER IF EXISTS items_fts_ad');
raw.exec('DROP TRIGGER IF EXISTS items_fts_au');
raw.exec('DROP TRIGGER IF EXISTS chunks_fts_ai');
raw.exec('DROP TRIGGER IF EXISTS chunks_fts_ad');
raw.exec('DROP TRIGGER IF EXISTS chunks_fts_au');
raw.exec('DELETE FROM items');
raw.exec('DELETE FROM chunks');
raw.exec("INSERT INTO items(id, uid, file_id, file_unique_id, kind, title, clean_title, search_text, chat_id, added_at) VALUES (1,'u1','f1','fu1','document','كورس المونتاج الكامل','كورس المونتاج الكامل','كورس مونتاج كامل',-100111,1)");
raw.exec("INSERT INTO items(id, uid, file_id, file_unique_id, kind, title, clean_title, search_text, chat_id, added_at) VALUES (2,'u2','f2','fu2','document','كورس الفوتوشوب','كورس الفوتوشوب','كورس فوتوشوب',-100111,2)");
raw.exec("INSERT INTO chunks(id, item_id, ord, char_start, text, search_text) VALUES (1,1,0,0,'درس أول في المونتاج','درس أول في المونتاج')");
raw.exec("INSERT INTO chunks(id, item_id, ord, char_start, text, search_text) VALUES (2,1,1,60,'درس تاني','درس تاني')");
raw.exec("INSERT INTO chunks(id, item_id, ord, char_start, text, search_text) VALUES (3,2,0,0,'أدوات الفوتوشوب','أدوات الفوتوشوب')");
ok('والصفوف موجودة', raw.prepare('SELECT count(*) AS n FROM items').get().n === 2, 'rows lost');
ok('والمقاطع موجودة', raw.prepare('SELECT count(*) AS n FROM chunks').get().n === 3, 'chunks lost');
const before = await store.searchCandidates({ tokens: ['كورس'], mode: 'all', filters: {}, limit: 5 });
ok('البحث بقى صفر (العطل)', before.length === 0, JSON.stringify(before.map((r) => r.title)));

// ── الإصلاح: بناء من الجدول ──
const fix = await store.rebuildSearchIndex();
ok('قال إنه بنى الفهرسين', fix.rebuiltItems === true && fix.rebuiltChunks === true, JSON.stringify(fix));
const after = await store.searchCandidates({ tokens: ['كورس'], mode: 'all', filters: {}, limit: 5 });
ok('البحث رجع يلاقي الملفين', after.length === 2, JSON.stringify(after.map((r) => r.title)));
const chunkHit = await store.searchChunks({ tokens: ['المونتاج'], mode: 'all', limit: 5 });
ok('المقاطع رجعت كمان', chunkHit.length >= 1, JSON.stringify(chunkHit.length));

// ── الحالة التانية: نص البحث نفسه فاضي للكل ──
raw.exec("UPDATE items SET search_text = ''");
ok('نص البحث اتفرّغ', raw.prepare("SELECT count(*) AS n FROM items WHERE length(coalesce(search_text,''))>0").get().n === 0, 'not cleared');
const fix2 = await store.rebuildSearchIndex();
ok('اتصلح نص البحث من الاسم', fix2.fixedText === 2, JSON.stringify(fix2));
const after2 = await store.searchCandidates({ tokens: ['فوتوشوب'], mode: 'all', filters: {}, limit: 5 });
ok('البحث شغال بعد الترميم', after2.length === 1 && after2[0].uid === b.uid, JSON.stringify(after2.map((r) => r.title)));

// ── الفهرس السليم ما بيتلمسش (مفيش rebuild كل تشغيل) ──
const fix3 = await store.rebuildSearchIndex();
ok('الفهرس السليم ما اتبناش تاني', fix3.rebuiltItems === false && fix3.rebuiltChunks === false && fix3.fixedText === 0, JSON.stringify(fix3));
const after3 = await store.searchCandidates({ tokens: ['كورس'], mode: 'all', filters: {}, limit: 5 });
ok('والنتايج زي ما هي', after3.length === 2 && after3.some((r) => r.uid === a.uid), JSON.stringify(after3.length));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
