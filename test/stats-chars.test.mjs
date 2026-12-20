// سطر stats لازم يحمل عدد الحروف المفهرسة، لأن «ملف في الساعة» مش مقياس.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { queueStatesLine } from '../runner/progress.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const st = { total: 10, pending: 2, done: 8, failed: 0, text: { none: 0, queued: 3, listed: 4, done: 3, skipped: 0 } };

const withChars = queueStatesLine(st, 1234567);
check('الحروف بتظهر على السطر', /حروف 1234567/.test(withChars), withChars);
check('باقي السطر زي ما هو', /مستني قراية 7/.test(withChars) && /إجمالي 10/.test(withChars), withChars);

const noChars = queueStatesLine(st);
check('من غير الرقم السطر ما بيتغيّرش', !/حروف/.test(noChars), noChars);

const zero = queueStatesLine(st, 0);
check('صفر بيظهر (مش بيتشال)', /حروف 0/.test(zero), zero);

// الدالة نفسها على داتابيز حقيقية
const DB = '/tmp/reven-stats-chars.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const ins = store._db.raw.prepare(
  `INSERT INTO items (uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind,
                      text_status, text_chars, attempts, added_at, retry_after, updated_at)
   VALUES (?, 1, 1, ?, 't', 't', '', 10, 'txt', 'document', 'done', ?, 0, 0, 0, 0)`);
ins.run('a', 'f1', 500);
ins.run('b', 'f2', 1500);
ins.run('c', 'f3', 0);
const total = await store.totalChars();
check('totalChars بيجمع الحروف', total === 2000, String(total));
rmSync(DB, { force: true });

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
