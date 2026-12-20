// إرجاع الملفات اللي نصها قايمة أسماء: بس دي، وبالعكس ممكن.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-names-requeue.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const add = (uid, text_status, excerpt, ext = 'zip') =>
  store._db.raw.prepare(
    `INSERT INTO items (uid, file_id, title, clean_title, ext, size, text_status, text_excerpt, added_at)
     VALUES (?, ?, ?, ?, ?, 1000, ?, ?, 1)`,
  ).run(uid, `f-${uid}`, uid, uid, ext, text_status, excerpt);

// قايمة أسماء حقيقية بشكل entryListDoc
add('A', 'done', 'دورة المونتاج\nzip · 0.0 ميجا · 3 مدخل\nS01E01.720p.mkv\nLesson_02_Notes.pdf');
// محتوى حقيقي
add('B', 'done', 'الفصل الأول يشرح أدوات المونتاج وكيفية استخدامها في المشاريع الصغيرة');
// قايمة لسه في مرحلة الأسماء
add('C', 'listed', 'دورة\nzip · 1.2 ميجا · 5 مدخل\na.mp4');
// نص فيه كلمة "مدخل" بس مش بالشكل ده
add('D', 'done', 'شرح المدخل الرئيسي للمبنى وكيفية الوصول إليه من الشارع');
// نفس القايمة بس ملف مش أرشيف (pdf): محتاج أسماء الأول، فبيرجع 'queued'
add('E', 'done', 'كورس التصوير\npdf · 0.4 ميجا · 2 مدخل\nlesson.pdf', 'pdf');

const r = await store.requeueNamesOnlyText(100, ['zip']);
check('رجّع ملفين بس', r.count === 2, `${r.count}`);
check('الملفات الصح هي اللي رجعت', r.uids.slice().sort().join('') === 'AE', JSON.stringify(r.uids));

const st = Object.fromEntries(store._db.raw.prepare('SELECT uid, text_status FROM items').all().map((x) => [x.uid, x.text_status]));
// الأرشيف بيروح على طول لمرحلة القراية: مرحلة الأسماء (takeListingJobs بتاخد
// 'queued' من نوع الأرشيف) كانت بتنزّل نفس الأرشيف مرتين.
check('A (أرشيف) على طول القراية مش الأسماء', st.A === 'listed', st.A);
check('E (مش أرشيف) لسه محتاج مرحلة أسماء', st.E === 'queued', st.E);
check('العدّاد بيفرّق الاتنين', r.listed === 1 && r.queued === 1, JSON.stringify({ l: r.listed, q: r.queued }));
check('B محتوى حقيقي ما اتلمسش', st.B === 'done', st.B);
check('C لسه listed', st.C === 'listed', st.C);
check('مرحلة الأسماء مش هتلقط A تاني', store._db.raw.prepare("SELECT COUNT(*) AS n FROM items WHERE text_status='queued'").get().n === 1, 'queued count');
check('D ما اتلمسش (فيه "مدخل" بس مش قايمة)', st.D === 'done', st.D);
check('النص القديم ما اتمسحش', String(store._db.raw.prepare("SELECT text_excerpt FROM items WHERE uid='A'").get().text_excerpt).includes('S01E01'), 'اتمسح');

// ── دفعة قديمة: الأرشيف اللي في 'queued' ونصه قايمة أسماء بيتحوّل 'listed' ──
// عشان مرحلة الأسماء (takeListingJobs بتاخد queued + أرشيف) ما تنزّلهوش تاني.
add('F', 'queued', 'كورس ثاني\nzip · 2.0 ميجا · 4 مدخل\nx.mp4\ny.pdf');
add('G', 'queued', 'كورس ثالث\npdf · 0.4 ميجا · 2 مدخل\nz.pdf', 'pdf');
add('H', 'queued', '', 'zip');            // أرشيف لسه ما اتسجلش أسمه
const b = await store.markArchivesListed(['zip'], 100);
const st2 = Object.fromEntries(store._db.raw.prepare('SELECT uid, text_status FROM items').all().map((x) => [x.uid, x.text_status]));
check('اتحوّل أرشيف واحد بس', b.count === 1 && b.uids[0] === 'F', JSON.stringify(b));
check('F بقى listed', st2.F === 'listed', st2.F);
check('G (مش أرشيف) ما اتلمسش', st2.G === 'queued', st2.G);
check('H (أرشيف من غير أسماء) لسه queued', st2.H === 'queued', st2.H);
check('مش بيتنفذ مرتين على نفس الملف', (await store.markArchivesListed(['zip'], 100)).count === 0, 'repeat');

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
