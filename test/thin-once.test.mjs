// «النص ناقص في القطع»: الملف يرجع يتفهرس **مرة واحدة بس**، وبعدها يتساب
// ولو نصه ناقص، وبيتسجل في قايمة «نص ناقص» اللي بتظهر في stats.
// قبل كده كان بيرجع كل لفة → حلقة مالهاش نهاية (العدّاد رجع لورا في الإنتاج).
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-thin.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const raw = store._db.raw;
const now = Math.floor(Date.now() / 1000);
const add = async (title) => {
  await store.addItem({ file_id: title, file_unique_id: title, kind: 'document', title, clean_title: title,
    mime_type: 'application/zip', ext: 'zip', size: 1_000_000, chat_id: -1, message_id: 1, added_by: 1, added_at: now });
  const row = raw.prepare('SELECT uid FROM items WHERE title = ?').get(title);
  raw.prepare('UPDATE items SET corpus_at = ? WHERE uid = ?').run(now, row.uid);
  return row.uid;
};
const a = await add('ملف-كبير-أ');
const b = await add('ملف-كبير-ب');

const r1 = await store.unmarkCorpusOnce([a, b]);
ok('أول مرة: الاتنين اترجعوا', r1.unmarked === 2, JSON.stringify(r1));
ok('اتسجلوا في القايمة', r1.total === 2, JSON.stringify(r1));
ok('corpus_at اتصفّر', Number(raw.prepare('SELECT corpus_at FROM items WHERE uid = ?').get(a).corpus_at) === 0, 'not reset');

// بعد القراية التانية، العلامة اتحطت تاني (زي الإنتاج)
raw.prepare('UPDATE items SET corpus_at = ? WHERE uid IN (?, ?)').run(now, a, b);

const r2 = await store.unmarkCorpusOnce([a, b]);
ok('تاني مرة: ما اترجعوش', r2.unmarked === 0, JSON.stringify(r2));
ok('واتسجلوا كـ«نص ناقص»', r2.kept === 2, JSON.stringify(r2));
ok('corpus_at ما اتلمسش', Number(raw.prepare('SELECT corpus_at FROM items WHERE uid = ?').get(a).corpus_at) > 0, 'touched');

ok('العداد بيظهر في stats', (await store.partialCount()) === 2, String(await store.partialCount()));

// ملف جديد لسه ما اتحاولش: بيرجع عادي حتى لو القايمة فيها غيره
const c = await add('ملف-تالت');
const r3 = await store.unmarkCorpusOnce([c]);
ok('ملف جديد بيرجع عادي', r3.unmarked === 1, JSON.stringify(r3));
ok('والقايمة كبرت', r3.total === 3, JSON.stringify(r3));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
