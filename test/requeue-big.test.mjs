import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-requeue-test.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const add = (uid, text_status, extract_error, size = 1000) =>
  store._db.raw.prepare(
    `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, extract_error, added_at)
     VALUES (?, ?, ?, ?, 'txt', ?, ?, ?, 1)`,
  ).run(uid, `f-${uid}`, uid, uid, size, text_status, extract_error);

add('A', 'failed', 'Bad Request: file is too big', 1.3e9);
add('B', 'failed', 'pdftotext فشل: حاجة غريبة');
add('C', 'skipped', 'نوع مش مدعوم (zip)');
add('D', 'failed', 'Too Many Requests: retry after 30');
add('E', 'failed', "ENOENT: no such file or directory, open '/var/lib/telegram-bot-api/x'");

const n = await store.requeueFloodSkipped();
const after = Object.fromEntries(
  store._db.raw.prepare('SELECT uid, text_status FROM items').all().map((r) => [r.uid, r.text_status]),
);
check('الملف الكبير بيرجع الطابور (file is too big)', after.A === 'queued', after.A);
check('خطأ حقيقي بيفضل فاشل', after.B === 'failed', after.B);
check('خطأ 429 بيرجع الطابور', after.D === 'queued', after.D);
check('المتخطّي بسبب النوع مش بيتلمس هنا', after.C === 'skipped', after.C);
check('خطأ ENOENT (ملف الكاش اتشال) بيرجع الطابور', after.E === 'queued', after.E);
check('العدد اللي اترجّع = 3', n === 3, String(n));

rmSync(DB, { force: true });
// الأجزاء اللي اتقال عليها "نوع مش دعم للاستخراج" بترجع الطابور، والأنواع
// اللي مش مدعومة بجد (exe) ما بترجعش — عشان ما نلفّش على الفاضي.
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/adapters/sql-store.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function requeueFloodSkipped'));
  const body = fn.slice(0, fn.indexOf('return Number'));
  check('الجزء 0xx بيرجع الطابور', body.includes("نوع مش دعم للاستخراج: 0%"));
  check('fetch failed بيرجع الطابور', body.includes('fetch failed'));
  check('نوع مش مدعوم (exe) مش بيرجع', !body.includes('نوع مش مدعوم (%'));
  check('404 القديم بيرجع الطابور', body.includes('تحميل الملف رجّع 404%'));
  check('فشل listfile بيرجع الطابور', body.includes('%listfile%'));
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);