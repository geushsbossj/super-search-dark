// الطابور ما يسيبهاش مركونة: الملف المؤجّل لازم يرجع قابل للسحب بعد معاده،
// والملفات اللي حالتها "خلص" ونصها لسه مستني لازم ترجع الطابور.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-queue-test.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const insert = (uid, status, textStatus) => store._db.raw.prepare(
  `INSERT INTO items (uid, file_id, kind, added_at, title, size, status, text_status)
   VALUES (?, ?, 'document', ?, ?, 100, ?, ?)`,
).run(uid, `f-${uid}`, Math.floor(Date.now() / 1000), uid, status, textStatus);

// 1) ملف مركون: حالته خلص ونصه لسه مستني
insert('stuck-a', 'done', 'queued');
insert('stuck-b', 'done', 'coverage');
insert('done-real', 'done', 'done');
insert('pending-x', 'pending', 'none');

ok('الطابور فيه واحد مستني بالفعل', (await store.stats()).pending === 1, JSON.stringify((await store.stats()).pending));
ok('المؤجّلين مش قابلين للسحب قبل الإصلاح', (await store.claimNext(0))?.uid === 'pending-x');

const n = await store.requeueStranded(10);
ok('المركون رجع الطابور', n === 2, String(n));
const claimed = [];
for (;;) { const it = await store.claimNext(0); if (!it) break; claimed.push(it.uid); }
ok('المركون بقى بيتسحب', claimed.includes('stuck-a') && claimed.includes('stuck-b'), JSON.stringify(claimed));
ok('اللي خلص فعلاً ما اترجعش', !claimed.includes('done-real'), JSON.stringify(claimed));

// 2) التأجيل: بيرجع pending وبعد معاده بس
await store.deferItem('stuck-a', 3600);
const afterDefer = await store._db.raw.prepare('SELECT status, retry_after FROM items WHERE uid = ?').get('stuck-a');
ok('المؤجّل حالته pending', afterDefer.status === 'pending', JSON.stringify(afterDefer));
ok('المؤجّل معاده في المستقبل', Number(afterDefer.retry_after) > Math.floor(Date.now() / 1000), String(afterDefer.retry_after));
const nowClaim = await store.claimNext(0);
ok('المؤجّل ما بيتسحبش قبل معاده', !nowClaim || nowClaim.uid !== 'stuck-a', JSON.stringify(nowClaim && nowClaim.uid));

// 3) لو المعاد عدّى بيرجع يتسحب
await store._db.raw.prepare('UPDATE items SET retry_after = 1 WHERE uid = ?').run('stuck-a');
let found = null;
for (;;) { const it = await store.claimNext(0); if (!it) break; if (it.uid === 'stuck-a') found = it; }
ok('المؤجّل بيتسحب بعد معاده', Boolean(found), 'مش لقيته');

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
