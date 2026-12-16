// حارس «خلص ونصه صفر»: الملف اللي الاستخراج علّمه done وحروفه صفر بيبقى
// غير موجود في البحث خالص. قِسنا في الإنتاج ٨٨ ملف من ٨٨٤ في الحالة دي.
// الحارس بيرجّعه للطابور لوحده، وبحد أقصى محاولتين عشان ما يلفّش للأبد.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DB = '/tmp/reven-empty-text.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const now = Math.floor(Date.now() / 1000);
const raw = store._db.raw;

const add = async (title, status, textChars) => {
  await store.addItem({ file_id: title, file_unique_id: title, kind: 'document', title, clean_title: title,
    mime_type: 'application/pdf', ext: 'pdf', size: 1, chat_id: -1, message_id: 1, added_by: 1, added_at: now });
  raw.prepare('UPDATE items SET status = ?, text_chars = ? WHERE title = ?').run(status, textChars, title);
  return raw.prepare('SELECT id FROM items WHERE title = ?').get(title).id;
};

const zeroDone = await add('a-zero-done', 'done', 0);
const zeroDone2 = await add('b-zero-done', 'done', 0);
const withText = await add('c-with-text', 'done', 5000);
const skipped = await add('d-skipped', 'skipped', 0);
const pending = await add('e-pending', 'pending', 0);

const r1 = await store.requeueEmptyText({ limit: 200 });
ok('رجع الملفين الصح', r1.requeued === 2, JSON.stringify(r1));
const st = (id) => raw.prepare('SELECT status, stranded_tries FROM items WHERE id = ?').get(id);
ok('صفر+done بقى pending', st(zeroDone).status === 'pending', st(zeroDone).status);
ok('التاني كمان', st(zeroDone2).status === 'pending', st(zeroDone2).status);
ok('اللي عنده نص ما اتلمسش', st(withText).status === 'done', st(withText).status);
ok('skipped ما اترجعش (ملف مفيهوش نص فعلاً)', st(skipped).status === 'skipped', st(skipped).status);
ok('pending ما اتلمسش', st(pending).status === 'pending', st(pending).status);
const triesOf = async () => JSON.parse((await store.getSetting('empty_text_tries')) || '{}');
ok('عداد المحاولات زاد في مكانه الصح', (await triesOf())[String(raw.prepare('SELECT uid FROM items WHERE id = ?').get(zeroDone).uid)] === 1, JSON.stringify(await triesOf()));

// الاستخراج جرب تاني وطلّع صفر برضه: بيرجع مرة كمان، وبعد المحاولتين بيقف
// (عشان ما يلفّش للأبد على ملف الاستخراج بتاعه بيفشل بصمت).
raw.prepare("UPDATE items SET status='done', text_chars=0 WHERE id IN (?, ?)").run(zeroDone, zeroDone2);
const r2 = await store.requeueEmptyText({ limit: 200 });
ok('رجعت تاني بعد ما فشلت مرة كمان', r2.requeued === 2, JSON.stringify(r2));
ok('عداد المحاولات بقى ٢', (await triesOf())[String(raw.prepare('SELECT uid FROM items WHERE id = ?').get(zeroDone).uid)] === 2, JSON.stringify(await triesOf()));
raw.prepare("UPDATE items SET status='done', text_chars=0 WHERE id IN (?, ?)").run(zeroDone, zeroDone2);
const r3 = await store.requeueEmptyText({ limit: 200 });
ok('بعد المحاولتين ما بيرجعش تاني', r3.requeued === 0, JSON.stringify(r3));

// اللي استنفد محاولاته ما يفضلش «خلص»: بيتعلّم فاشل بخطأ واضح.
ok('اللي فشل مرتين بقى failed مش done', st(zeroDone).status === 'failed', st(zeroDone).status);
ok('معاه سبب واضح', String(raw.prepare('SELECT last_error FROM items WHERE id = ?').get(zeroDone).last_error || '').includes('صفر'), 'err');
ok('مفيش ملف done ونصه صفر فضل في الحالة دي', raw.prepare("SELECT count(*) AS n FROM items WHERE status='done' AND COALESCE(text_chars,0)=0").get().n === 0, 'left');

// ⚠️ عطل حقيقي حصل في الإنتاج: أول نسخة من الحارس قرأت عمود stranded_tries
// (اللي بيستخدمه منطق تاني) فعلّمت ٢٣ ملف فاشل من غير محاولة. الملف اللي
// عدّاده القديم عالي لازم يترجع عادي.
const old = await add('f-old-counter', 'done', 0);
raw.prepare('UPDATE items SET stranded_tries = 6 WHERE id = ?').run(old);
const r4 = await store.requeueEmptyText({ limit: 200 });
ok('ملف عدّاده القديم عالي بيرجع عادي', st(old).status === 'pending', st(old).status);

// والتراجع عن التعليم الغلط بيرجّع الملفات بمحاولة نظيفة.
raw.prepare("UPDATE items SET status='failed', last_error='نص صفر بعد محاولتين' WHERE id = ?").run(zeroDone);
const rv = await store.reviveEmptyFailed();
ok('التراجع رجّع الملفات اللي اتعلّمت بالغلط', rv >= 1, String(rv));
ok('وحالته pending', st(zeroDone).status === 'pending', st(zeroDone).status);
ok('وعدّاده اتصفّر', Object.keys(await triesOf()).length === 0, JSON.stringify(await triesOf()));

rmSync(DB, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
