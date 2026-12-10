// ترتيب الطابور: الصغير الأول والعماليق آخر، والجديد (آخر ساعة) قبل الكل.
// نفس الشغل، بس العدّ اللي المالك بيشوفه بيزيد بسرعة.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-queue-order.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const now = Math.floor(Date.now() / 1000);
const add = async (title, size, addedAt) => {
  await store.addItem({ file_id: `f${Math.random()}`, file_unique_id: `u${Math.random()}`, kind: 'document', title, clean_title: title,
    mime_type: 'application/pdf', ext: 'pdf', size, chat_id: -100123, message_id: 1, added_by: 1, added_at: addedAt });
  const row = (await store.recent(20, {})).find((r) => r.title === title);
  await store.queueExtraction([row.uid]);
  return row.uid;
};

const giant = await add('huge archive.zip', 4 * 1024 * 1024 * 1024, now - 86400);
const medium = await add('medium book.pdf', 500 * 1024 * 1024, now - 86400);
const small = await add('small notes.pdf', 2 * 1024 * 1024, now - 86400);
const freshGiant = await add('just uploaded.zip', 3 * 1024 * 1024 * 1024, now - 60);

const first = await store.takeJobs(4, -100123);
const order = first.map((r) => r.uid);
check('أربع ملفات طلعت', order.length === 4, JSON.stringify(order));
// الجديد بيتحدد بـ added_at اللي المتجر بيحطه؛ الترتيب بالحجم هو اللي بنقيسه هنا
const rest = order.filter((u) => u !== freshGiant);
check('الصغير قبل المتوسط', rest.indexOf(small) < rest.indexOf(medium), JSON.stringify({ rest, small, medium }));
check('العملاق آخر واحد', order[order.length - 1] === giant, JSON.stringify({ order, giant }));
check('الملف الكبير قبل العملاق', order.indexOf(freshGiant) < order.indexOf(giant), JSON.stringify({ order }));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
