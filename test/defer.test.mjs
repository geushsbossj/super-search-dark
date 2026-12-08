// ملف تيليجرام مش بيبعته دلوقتي ما ياخدش اللفة كلها: بيتأجل ويرجع بعد شوية،
// وباقي الطابور بياخد فرصته. من غير كده مجموعة واحدة مش متاحة كانت بتقعد
// تجرب نفسها كل لفّة وتوقف الشغل كله.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { backoffMinutes } from '../runner/runtime.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-defer.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const add = (uid, text_status = 'queued', extract_error = null) =>
  store._db.raw.prepare(
    `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, extract_error, added_at)
     VALUES (?, ?, ?, ?, 'zip', 1000, ?, ?, 1)`,
  ).run(uid, `f-${uid}`, uid, uid, text_status, extract_error);

add('A');
add('B');

const uids = async () => (await store.takeJobs(10)).map((j) => j.uid);
check('الاتنين في الطابور في الأول', (await uids()).join(',') === 'A,B', (await uids()).join(','));

await store.deferItem('A', 600);
check('المؤجّل بيختفي من الطابور', (await uids()).join(',') === 'B', (await uids()).join(','));
check('حالة المؤجّل لسه queued', store._db.raw.prepare('SELECT text_status FROM items WHERE uid = ?').get('A').text_status === 'queued');

await store.deferItem('A', 0);
check('لما التأجيل يخلص بيرجع', (await uids()).join(',') === 'A,B', (await uids()).join(','));

// 429: الملف بيرجع الطابور والتأجيل بيتمسح (مش يفضل مخفي)
store._db.raw.prepare("UPDATE items SET text_status = 'failed', extract_error = 'Too Many Requests: retry after 30' WHERE uid = 'B'").run();
await store.deferItem('B', 3600);
check('قبل الترجيع B مخفي', (await uids()).join(',') === 'A', (await uids()).join(','));
await store.requeueFloodSkipped();
check('الترجيع بيمسح التأجيل', (await uids()).join(',') === 'A,B', (await uids()).join(','));

check('الاستنى بيكبر مع كل محاولة وبيقف عند 4 ساعات',
  [1, 2, 3, 4, 5, 6, 20].map(backoffMinutes).join(',') === '15,30,60,120,240,240,240',
  [1, 2, 3, 4, 5, 6, 20].map(backoffMinutes).join(','));


// الطابور اللي في الإيد اتاخد قبل الفشل — لازم إخوة الجزء يتشالوا منه كمان
{
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  check('فشل جزء بيشيل إخوته من الطابور اللي في الإيد',
    src.includes('const skip = new Set(sibs.map') && src.includes('queue.splice(i, 1)'));
}


rmSync(DB, { force: true });
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
