// حلقة الترجيع: نفس الملفات كانت بترجع الطابور كل ٣٠ ثانية للأبد.
// الاختبار ده بيحرس الحاجتين اللي بيمنعوها: تأجيل قبل الرجوع، وحد أقصى
// للمحاولات بعد كده الملف بيتعلّم فاشل بسبب مكتوب.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-stranded.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const CHAT = -100999;
const add = async (title) => {
  await store.addItem({ file_id: `f${Math.random()}`, file_unique_id: `u${Math.random()}`, kind: 'document', title, clean_title: title,
    mime_type: 'application/octet-stream', size: 1000, chat_id: CHAT, message_id: 1, added_by: 1, added_at: 1 });
  return store._db.raw.prepare('SELECT uid FROM items WHERE title = ?').get(title).uid;
};

// ٦٠ ملف زي اللي كانوا بيلفّوا: الشغلة خلصت والنص لسه مستني
const uids = [];
for (let i = 0; i < 60; i += 1) uids.push(await add(`ملف رقم ${i}`));
store._db.raw.exec(`UPDATE items SET status = 'done', text_status = 'queued' WHERE uid IN (${uids.map((u) => `'${u}'`).join(',')})`);

// أول دورة: بيترجّعوا بس متأجّلين، مش على طول
const first = await store.requeueStranded(40);
check('أول دورة بترجّع ٤٠ ملف', first === 40, String(first));
const rowOf = (uid) => store._db.raw.prepare('SELECT status, text_status, ticks, retry_after FROM items WHERE uid = ?').get(uid);
const one = rowOf(uids[0]);
check('الملف بقى pending', one.status === 'pending', one.status);
check('النص لسه مستني (مش اتقال مقروء)', one.text_status === 'queued', one.text_status);
check('اتأجّل مش رجع على طول', Number(one.retry_after) > Math.floor(Date.now() / 1000) + 60, String(one.retry_after));
check('عدّاد المحاولة زاد', Number(one.ticks) === 1, String(one.ticks));

// الملفات اللي لسه ما اتلمستش في الدورة الأولى
const untouched = uids.filter((u) => Number(rowOf(u).ticks) === 0);
check('فيه ملفات لسه ما اتلمستش', untouched.length === 20, String(untouched.length));

// الدورة اللي بعدها: لازم تاخد اللي ما اتلمسش، مش ترجّع نفس الأولين
store._db.raw.exec(`UPDATE items SET status = 'done' WHERE uid IN (${uids.map((u) => `'${u}'`).join(',')})`);
const second = await store.requeueStranded(40);
// المهم مش العدد: المهم إن اللي ما اتلمسش في الدورة الأولى دخل في التانية،
// وإن الترجيع بيدور على الملفات (ticks الأقل الأول) مش بيقف على أول ٤٠.
check('الدورة التانية بتاخد الباقي', second > 0 && untouched.every((u) => Number(rowOf(u).ticks) >= 1), String(second));
check('الملفات الجديدة اتلمست', untouched.every((u) => Number(rowOf(u).ticks) === 1), 'فيه واحد لسه صفر');

// بعد ما يوصل الحد الأقصى: بيتعلّم فاشل بسبب مكتوب، وما بيرجعش تاني
store._db.raw.exec(`UPDATE items SET status = 'done', ticks = 6 WHERE uid IN (${uids.map((u) => `'${u}'`).join(',')})`);
const third = await store.requeueStranded(40);
check('بعد الحد الأقصى مفيش ترجيع', third === 0, String(third));
const dead = rowOf(uids[0]);
check('الملف اتعلّم فاشل', dead.text_status === 'failed', dead.text_status);
check('السبب مكتوب', String(store._db.raw.prepare('SELECT extract_error FROM items WHERE uid = ?').get(uids[0]).extract_error || '').includes('stranded'), 'مفيش سبب');
const fourth = await store.requeueStranded(40);
check('الحلقة وقفت خالص', fourth === 0, String(fourth));

rmSync(DB, { force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
