// فلتر الامتدادات في طابور المحتوى: تشغيل يتوجّه لأرشيفات أو لأجزاء مقسّمة بس.
// من غيره، الأجزاء (.001) بتفضل آخر الطابور للأبد لأن الترتيب بالحجم.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-queue-ext.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const now = Math.floor(Date.now() / 1000) - 3600;
const add = (uid, ext, size) => store._db.raw.prepare(
  `INSERT INTO items (uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind,
                      text_status, text_chars, attempts, added_at, retry_after, updated_at)
   VALUES (?, 1, 1, ?, ?, ?, '', ?, ?, 'document', 'queued', 0, 0, ?, 0, ?)`,
).run(uid, `f${uid}`, `lesson.${ext}`, `lesson ${ext}`, size, ext, now, now);

add('u-pdf', 'pdf', 900);
add('u-zip', 'zip', 800);
add('u-001', '001', 700);
add('u-002', '002', 600);
add('u-019', '019', 500);

const uids = async () => (await store.takeJobs(20)).map((j) => j.uid).sort().join(',');

delete process.env.QUEUE_ONLY_EXT;
check('بدون فلتر: كل الملفات بتيجي', (await uids()) === 'u-001,u-002,u-019,u-pdf,u-zip', await uids());

process.env.QUEUE_ONLY_EXT = '001,002,019';
check('فلتر الأجزاء: الأجزاء بس', (await uids()) === 'u-001,u-002,u-019', await uids());

process.env.QUEUE_ONLY_EXT = ' zip , RAR ';
check('فلتر الأرشيف + مسافات + حروف كبيرة', (await uids()) === 'u-zip', await uids());

process.env.QUEUE_ONLY_EXT = 'exe';
check('امتداد مش موجود: فاضي', (await uids()) === '', await uids());

process.env.QUEUE_ONLY_EXT = '001';
check('جزء واحد بس: الجزء الأول', (await uids()) === 'u-001', await uids());

// البادئة اللي بتيجي من trace_text في الوركفلو: ext:001
process.env.QUEUE_ONLY_EXT = 'ext:001,002';
check('بادئة ext: بتتشال والقيمة بتشتغل', (await uids()) === 'u-001,u-002', await uids());

// ⚠️ الجزء اللي اترجع الطابور ونصّه لسه مسجّل: المرور العادي بيستثنيه (عشان
// ما ينزّلش حاجة مقروءة تاني)، لكن التشغيل الموجّه بيطلبه بالاسم — لازم يتسحب،
// وإلا التشغيل الموجّه يقعد ساعتين وما يلمسش ولا ملف.
const addRead = (uid, ext, size) => store._db.raw.prepare(
  `INSERT INTO items (uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind,
                      text_status, text_chars, corpus_at, attempts, added_at, retry_after, updated_at)
   VALUES (?, 1, 1, ?, ?, ?, '', ?, ?, 'document', 'queued', 5000, 12345, 0, ?, 0, ?)`,
).run(uid, `f${uid}`, `set.${ext}`, `set ${ext}`, size, ext, now, now);
addRead('u-001-read', '001', 400);

process.env.QUEUE_ONLY_EXT = '001';
check('موجّه: الجزء المقروء اللي رجع الطابور بيتسحب', (await uids()).includes('u-001-read'), await uids());
delete process.env.QUEUE_ONLY_EXT;
check('عادي: المقروء ما بيرجعش لوحده', !(await uids()).includes('u-001-read'), await uids());

// ⚠️ الحالة الحقيقية (٢٢ ديسمبر): جزء اتقرا جوّه مجموعة، فـstatus='done'
// وtext_status='failed' وstranded_tries عدّى السقف. التشغيل الموجّه بيرجّعه
// الطابور، وبعدها حارس «النص ما اتخزنش» بيرجّعه فاشل في نفس اللحظة — فالطابور
// بيفضل فاضي والتشغيل الموجّه ما بيقراش حاجة. الترجيع لازم يفتح المحاولة.
store._db.raw.prepare(
  `INSERT INTO items (uid, chat_id, message_id, file_id, title, clean_title, mime_type, size, ext, kind,
                      status, text_status, text_chars, corpus_at, attempts, stranded_tries,
                      extract_error, added_at, retry_after, updated_at)
   VALUES (?, 1, 1, ?, ?, ?, '', ?, ?, 'document', 'done', 'failed', 5000, 12345, 0, 9, ?, ?, 0, ?)`,
).run('u-strand', 'fs1', 'stranded.001', 'stranded 001', 400, '001', 'stranded: النص ما اتخزنش بعد محاولات', now, now);

const rq = await store.requeuePartsByExt(['001'], 3);
check('الترجيع شاف الجزء', (rq.uids || []).includes('u-strand'), JSON.stringify(rq));
await store.requeueStranded(40);
const after = store._db.raw.prepare("SELECT status, text_status, stranded_tries FROM items WHERE uid='u-strand'").get();
check('ما اترجعش فاشل تاني', after.text_status === 'queued', JSON.stringify(after));
check('والمحاولة اتفتحت من الأول', Number(after.stranded_tries) === 0, JSON.stringify(after));
check('والاستخراج هيعيد', after.status === 'pending', JSON.stringify(after));
process.env.QUEUE_ONLY_EXT = '001';
check('والطابور بيسحبه', (await uids()).includes('u-strand'), await uids());
delete process.env.QUEUE_ONLY_EXT;

delete process.env.QUEUE_ONLY_EXT;
rmSync(DB, { force: true });
console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
