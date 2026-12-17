// استبعاد قوايم اللوجين المسروقة بالاسم: تخرج من الطابور، مفيش إعادة محاولة،
// ومفيش فتح أو تحليل لأي محتوى. اللي اتقرا خلاص ما بيتمسحش.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-exclude.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const raw = store._db.raw;
const now = Math.floor(Date.now() / 1000);
const add = async (title, textStatus, size = 100) => {
  await store.addItem({ file_id: title, file_unique_id: title, kind: 'document', title, clean_title: title,
    mime_type: 'application/zip', ext: 'zip', size, chat_id: -1, message_id: 1, added_by: 1, added_at: now });
  raw.prepare('UPDATE items SET status = ?, text_status = ? WHERE title = ?').run('done', textStatus, title);
  return raw.prepare('SELECT id FROM items WHERE title = ?').get(title).id;
};

const leak1 = await add('vidar_20251225.zip.001', 'failed', 4194304000);
const leak2 = await add('INSTAGRAM-5-MILLION LEAKS.rar', 'failed', 100_000_000);
const leak3 = await add('500M_Whatsapp_Phone_Number1.7z', 'failed', 900_000_000);
const course = await add('كورس المونتاج الكامل', 'listed', 2_000_000_000);
const book = await add('كتاب الزراعة', 'queued', 5_000_000);
const read = await add('vidar_20250101.zip', 'done', 1_000_000);

const r = await store.excludeText({ patterns: ['vidar', 'instagram', 'whatsapp'] });
ok('استبعد ٣', r.excluded === 3, JSON.stringify(r));
ok('اللي اتقرا ما اتمسحش', r.alreadyRead === 1, JSON.stringify(r));
const st = (id) => raw.prepare('SELECT text_status FROM items WHERE id = ?').get(id).text_status;
ok('leak1 مستبعد', st(leak1) === 'excluded', st(leak1));
ok('leak2 مستبعد', st(leak2) === 'excluded', st(leak2));
ok('leak3 مستبعد', st(leak3) === 'excluded', st(leak3));
ok('الكورس ما اتلمسش', st(course) === 'listed', st(course));
ok('الكتاب ما اتلمسش', st(book) === 'queued', st(book));
ok('المقروء خلاص فضل done', st(read) === 'done', st(read));

// المستبعد ما بيرجعش للقراية ولا لإعادة المحاولة.
const retry = await store.retryFailedText({ limit: 100, maxTries: 2, gapSeconds: 0 });
ok('إعادة المحاولة ما لمستش المستبعد', retry.requeued === 0, JSON.stringify(retry));

const list = await store.excludedList();
ok('القايمة فيها ٣', list.length === 3, String(list.length));
ok('مرتبة بالحجم', Number(list[0].size) >= Number(list[2].size), JSON.stringify(list.map((x) => x.size)));
ok('فيه أسماء', list.every((x) => String(x.title).length > 0), '');

// تشغيل تاني ما بيعملش حاجة (idempotent).
const r2 = await store.excludeText({ patterns: ['vidar', 'instagram', 'whatsapp'] });
ok('تشغيل تاني ما بيعملش حاجة', r2.excluded === 0, JSON.stringify(r2));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
