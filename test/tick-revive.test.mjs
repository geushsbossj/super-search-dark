// عدّاد اللفات: مش عقوبة لملف مستني دوره في الاستخراج.
//
// ١٢٠ ملف في القناة اتعلّموا «فاشل» بسبب «تجاوز حد اللفات (500)» وهم سليمين:
// كل لفة تصنيف بتزيد العدّاد، والملف اللي نصه في طابور الاستخراج بيتاخد في
// التصنيف مئات المرات. الاتنين بيتقاسوا هنا: اللوب ما بيسقطش الملف المستني،
// والملفات اللي وقعت خلاص بترجع الطابور بتصفير العدّاد.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { runTick } from '../src/core/loop.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// ── ١) اللوب ──
const calls = [];
const mkItem = (over) => ({
  id: 1, uid: 'u1', title: 'ملف', tags: '', kind: 'document', size: 1000, chat_id: -1,
  ticks: 999, attempts: 0, text_status: 'queued', ...over,
});
let nextItem = null;
const store = {
  getSetting: async () => null,
  setSetting: async () => {},
  claimNext: async () => nextItem,
  finishItem: async (id, patch) => { calls.push(patch); },
  saveClassification: async () => {},
  ingestText: async () => {},
};
const config = { batchSize: 1, maxTicks: 5, leaseSeconds: 60, maxAttempts: 3, extractMaxChars: 1200 };
const messenger = { setWebhook: async () => ({ ok: true }) };

nextItem = mkItem({ text_status: 'queued' });
calls.length = 0;
let r = await runTick({ store, messenger, config });
ok('ملف مستني استخراج مش بيتعلّم فاشل', !calls.some((c) => c.status === 'failed'), JSON.stringify(calls));

nextItem = mkItem({ text_status: 'coverage' });
calls.length = 0;
r = await runTick({ store, messenger, config });
ok('ملف في مرور التغطية مش بيتعلّم فاشل', !calls.some((c) => c.status === 'failed'), JSON.stringify(calls));

nextItem = mkItem({ text_status: 'done', ticks: 999 });
calls.length = 0;
r = await runTick({ store, messenger, config });
ok('ملف بيلف في التصنيف وخلاص نصه — بيتعلّم فاشل زي الأول', calls.some((c) => c.status === 'failed'), JSON.stringify(calls));

// ── ٢) ترجيع اللي وقع ──
const DB = '/tmp/reven-revive-ticks.db';
rmSync(DB, { force: true });
const db = createSqliteStore(DB);
ensureSchema(db._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const addItem = async (title, patch) => {
  await db.addItem({ file_id: `f-${title}`, file_unique_id: `u-${title}`, kind: 'document', title,
    clean_title: title, mime_type: 'application/pdf', ext: 'pdf', size: 1000, chat_id: -1,
    message_id: 1, added_by: 1, added_at: now });
  const row = db._db.raw.prepare('SELECT id FROM items WHERE title = ?').get(title);
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  db._db.raw.prepare(`UPDATE items SET ${sets} WHERE id = ?`).run(...Object.values(patch), row.id);
  return row.id;
};
const tickFailed = await addItem('اتعلّم بعدّاد اللفات', { status: 'failed', last_error: 'تجاوز حد اللفات (500)', ticks: 600, text_status: 'queued' });
const otherFailed = await addItem('فشل لسبب تاني', { status: 'failed', last_error: 'الملف مش متاح', ticks: 3, text_status: 'failed' });
const n = await db.reviveTickFailed(10);
ok('الملف اللي وقع بعدّاد اللفات رجع', n === 1, String(n));
const back = db._db.raw.prepare('SELECT status, ticks FROM items WHERE id = ?').get(tickFailed);
ok('حالته pending والعدّاد صفر', back.status === 'pending' && back.ticks === 0, JSON.stringify(back));
const still = db._db.raw.prepare('SELECT status FROM items WHERE id = ?').get(otherFailed);
ok('الملف اللي فشل لسبب حقيقي ما اتلمسش', still.status === 'failed', JSON.stringify(still));
rmSync(DB, { force: true });

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
