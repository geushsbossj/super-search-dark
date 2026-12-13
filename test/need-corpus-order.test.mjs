// ترتيب دفعة «نصه برّه الكوربس»: الأصغر الأول.
//
// السبب إن الاختبار ده موجود: الترتيب القديم (سطور DESC) كان بيرجّع أكبر
// الكتب كل ربع ساعة، فالتشغيل بيعدّي وهو بينزّل نفس الكتب الكبيرة، وعدد
// الملفات اللي دخلت الكوربس يتحرك ببطء. المطلوب: كل ملف بيتقرا في الآخر،
// بس الأصغر الأول — يعني مفيش سقف ومفيش تخطي، الترتيب بس هو اللي بيتغيّر.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-need-corpus-test.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const now = Math.floor(Date.now() / 1000);
const insert = ({ uid, size, lines, textStatus = 'done', textChars = 50000, corpusAt = 0 }) => store._db.raw.prepare(
  `INSERT INTO items (uid, file_id, kind, added_at, title, size, status, text_status, lines, text_chars, corpus_at)
   VALUES (?, ?, 'document', ?, ?, ?, 'done', ?, ?, ?, ?)`,
).run(uid, `f-${uid}`, now, uid, size, textStatus, lines, textChars, corpusAt);

// كبير أول (بالسطور) — ده اللي كان بيطلع الأول قبل الإصلاح
insert({ uid: 'big-book', size: 4_000_000_000, lines: 900000 });
insert({ uid: 'mid-book', size: 400_000_000, lines: 50000 });
insert({ uid: 'small-book', size: 30_000_000, lines: 900 });
// مالوش دعوة: متسجل بالأسماء بس
insert({ uid: 'listed-only', size: 1_000_000, lines: 0, textStatus: 'listed' });
// مالوش دعوة: نصه صغير جدًا (مش متقصّ)
insert({ uid: 'tiny-text', size: 2_000_000, lines: 10, textChars: 900 });
// مالوش دعوة: جوه الكوربس خلاص
insert({ uid: 'in-corpus', size: 3_000_000, lines: 100, corpusAt: now });

const batch = await store.needCorpus(10);
const uids = batch.map((r) => r.uid);
check('الأصغر الأول', uids[0] === 'small-book' && uids[1] === 'mid-book' && uids[2] === 'big-book', JSON.stringify(uids));
check('اللي جوه الكوربس مش في الدفعة', !uids.includes('in-corpus'), JSON.stringify(uids));
check('المتسجل بالأسماء بس مش في الدفعة', !uids.includes('listed-only'), JSON.stringify(uids));
check('النص الصغير مش في الدفعة', !uids.includes('tiny-text'), JSON.stringify(uids));
check('كل المستحقين موجودين — مفيش سقف مخفي', uids.length === 3, JSON.stringify(uids));

// الحد بيتحترم، والقص بياخد الأصغر مش الأكبر
const two = (await store.needCorpus(2)).map((r) => r.uid);
check('الحد بيتحترم', two.length === 2, JSON.stringify(two));
check('القص بياخد الأصغر', two[0] === 'small-book' && two[1] === 'mid-book', JSON.stringify(two));

// الملف بعد ما دخل الكوربس بيخرج من الدفعة (مفيش لفّ على نفسه)
store._db.raw.prepare('UPDATE items SET corpus_at = ? WHERE uid = ?').run(now, 'small-book');
const after = (await store.needCorpus(10)).map((r) => r.uid);
check('اللي دخل الكوربس خرج من الدفعة', !after.includes('small-book'), JSON.stringify(after));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
