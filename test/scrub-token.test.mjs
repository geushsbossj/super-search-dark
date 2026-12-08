// أثر التوكن في رسايل الأخطاء القديمة لازم يتشال من الداتابيز.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { redactToken } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-scrub-test.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const TOKENISH = '9085710763:AAFBiGWFt3uqV37kFop44OFxyz';
const ins = (uid, err) => store._db.raw.prepare(
  `INSERT INTO items (uid, file_id, title, clean_title, ext, size, status, text_status, extract_error, added_at, updated_at)
   VALUES (?, ?, 'x', 'x', 'zip', 1000, 'done', 'failed', ?, 1, 1)`,
).run(uid, `fid-${uid}`, err);

ins('u1', `تحميل الملف رجّع 404 (/var/lib/telegram-bot-api/${TOKENISH}/documents/file_0)`);
ins('u2', `تحميل الملف رجّع 404 (/var/lib/telegram-bot-api/${TOKENISH.slice(0, 20)}`);
ins('u3', 'Bad Request: chat not found');

const n = await store.scrubErrorTokens(redactToken);
const rows = Object.fromEntries(store._db.raw.prepare('SELECT uid, extract_error FROM items').all().map((r) => [r.uid, r.extract_error]));
ok('اتنين اتغيروا', n === 2, String(n));
ok('مسار السيرفر ما بقاش فيه توكن', !rows.u1.includes('AAFBiGWF') && rows.u1.includes('documents/file_0'), rows.u1);
ok('التوكن المقطوع كمان اتشال', !rows.u2.includes('AAFBiGWF'), rows.u2);
ok('خطأ عادي ما اتلمسش', rows.u3 === 'Bad Request: chat not found', rows.u3);

rmSync(DB, { force: true });
console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
