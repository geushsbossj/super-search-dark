// مجموعة أجزاء: النص بيتحسب مرة واحدة بس. بعد ما المجموعة تتضم وتتفتح، باقي
// الأجزاء بتتعلّم "مضمومة" عشان ما تتنزّلش تاني (6 جيجا بتتنزّل مع كل جزء)
// وما تضاعفش عدّاد السطور.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-partset-dedupe.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const add = (uid, title, text_status = 'queued') =>
  store._db.raw.prepare(
    `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, added_at)
     VALUES (?, ?, ?, ?, 'zip', 1000, ?, 1)`,
  ).run(uid, `f-${uid}`, title, title, text_status);

add('A', 'vidar_20251225.zip.001');   // الجزء اللي بيتفتح
add('B', 'vidar_20251225.zip.002');   // المفروض يتعلّم مضموم
add('C', 'vidar_20260101.zip');       // ملف تاني بنفس العيلة — ما يتلمسش
add('D', 'vidar_20251225.zip.001', 'done'); // نسخة خلصت خلاص — تفضل done

const n = await store.markPartsJoined('vidar_20251225.zip', 'A');
const rows = Object.fromEntries(
  store._db.raw.prepare('SELECT uid, text_status, lines, extract_error FROM items').all().map((r) => [r.uid, r]),
);
check('الجزء التاني اتعلّم مضموم', rows.B.text_status === 'skipped', rows.B.text_status);
check('الجزء اللي اتفتح ما اتلمسش', rows.A.text_status === 'queued', rows.A.text_status);
check('ملف تاني بنفس الاسم ما اتلمسش', rows.C.text_status === 'queued', rows.C.text_status);
check('اللي خلص خلاص بيفضل done', rows.D.text_status === 'done', rows.D.text_status);
check('العدد اللي اتعلّم = 1', n === 1, String(n));
check('السبب مكتوب وواضح', /اتضم مع مجموعة الأجزاء/.test(rows.B.extract_error || ''), rows.B.extract_error);
check('سطور الجزء المضموم = 0', Number(rows.B.lines) === 0, String(rows.B.lines));

// تاني مرة: مفيش حاجة جديدة تتعلّم (ما بيكررش شغل)
const n2 = await store.markPartsJoined('vidar_20251225.zip', 'A');
check('المرة التانية ما بتغيّرش حاجة', n2 === 0, String(n2));

// اسم فاضي ما يبوّظش الداتابيز كلها
check('اسم فاضي = صفر', (await store.markPartsJoined('', 'A')) === 0);

// الحالة القديمة: مجموعة اتفتح جزء منها قبل التصليح، وباقي الأجزاء لسه في الطابور
{
  rmSync(DB, { force: true });
  const s3 = createSqliteStore(DB);
  ensureSchema(s3._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const add3 = (uid, title, status) =>
    s3._db.raw.prepare(
      `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, added_at)
       VALUES (?, ?, ?, ?, 'zip', 1000, ?, 1)`,
    ).run(uid, `f-${uid}`, title, title, status);
  add3('X', 'stealc_20260704_public.zip.001', 'done');
  add3('Y', 'stealc_20260704_public.zip.002', 'queued');
  add3('Z', 'other_file.zip.001', 'queued');
  add3('W', 'other_file.zip.002', 'queued');
  const m = await s3.markJoinedPartsAll();
  const r3 = Object.fromEntries(
    s3._db.raw.prepare('SELECT uid, text_status FROM items').all().map((r) => [r.uid, r.text_status]),
  );
  check('الجزء التاني اتعلّم من الحالة القديمة', r3.Y === 'skipped', r3.Y);
  check('الجزء اللي خلص ما اتلمسش', r3.X === 'done', r3.X);
  check('مجموعة مفيهاش جزء خلص ما اتلمستش (1)', r3.Z === 'queued', r3.Z);
  check('مجموعة مفيهاش جزء خلص ما اتلمستش (2)', r3.W === 'queued', r3.W);
  check('العدد اللي اتعلّم = 1', m === 1, String(m));
  check('ما بيكررش الشغل', (await s3.markJoinedPartsAll()) === 0);
  rmSync(DB, { force: true });
}

rmSync(DB, { force: true });
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
