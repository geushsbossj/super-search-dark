// إرجاع الملفات اللي نصها قايمة أسماء: بس دي، وبالعكس ممكن.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-names-requeue.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const add = (uid, text_status, excerpt) =>
  store._db.raw.prepare(
    `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, text_excerpt, added_at)
     VALUES (?, ?, ?, ?, 'zip', 1000, ?, ?, 1)`,
  ).run(uid, `f-${uid}`, uid, uid, text_status, excerpt);

// قايمة أسماء حقيقية بشكل entryListDoc
add('A', 'done', 'دورة المونتاج\nzip · 0.0 ميجا · 3 مدخل\nS01E01.720p.mkv\nLesson_02_Notes.pdf');
// محتوى حقيقي
add('B', 'done', 'الفصل الأول يشرح أدوات المونتاج وكيفية استخدامها في المشاريع الصغيرة');
// قايمة لسه في مرحلة الأسماء
add('C', 'listed', 'دورة\nzip · 1.2 ميجا · 5 مدخل\na.mp4');
// نص فيه كلمة "مدخل" بس مش بالشكل ده
add('D', 'done', 'شرح المدخل الرئيسي للمبنى وكيفية الوصول إليه من الشارع');

const r = await store.requeueNamesOnlyText(100);
check('رجّع ملف واحد بس', r.count === 1, `${r.count}`);
check('الملف الصح هو اللي رجع', r.uids[0] === 'A', JSON.stringify(r.uids));

const st = Object.fromEntries(store._db.raw.prepare('SELECT uid, text_status FROM items').all().map((x) => [x.uid, x.text_status]));
check('A بقى في الطابور', st.A === 'queued', st.A);
check('B محتوى حقيقي ما اتلمسش', st.B === 'done', st.B);
check('C لسه listed', st.C === 'listed', st.C);
check('D ما اتلمسش (فيه "مدخل" بس مش قايمة)', st.D === 'done', st.D);
check('النص القديم ما اتمسحش', String(store._db.raw.prepare("SELECT text_excerpt FROM items WHERE uid='A'").get().text_excerpt).includes('S01E01'), 'اتمسح');

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
