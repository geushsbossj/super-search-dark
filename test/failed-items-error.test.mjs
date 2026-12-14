// الفشل لازم يقول سببه. التشخيص كان بيقرا العمود الغلط:
// `finishItem` بيكتب رسالة الخطأ في `last_error`، و`failedItems` كان بيقرا
// `extract_error` — اللي بيفضل فاضي في المسار ده. النتيجة: ١١٩ ملف فاشل
// اتطبعوا «سبب تاني — التفاصيل في الداتابيز» ومفيش تفصيلة أصلًا، وعيّنة
// الأخطاء طلعت «مفيش» وهي مش فاضية.
import { readFileSync, rmSync } from 'node:fs';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-failed-items.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const CHAT = 900;
// ملف بيموت في حلقة الاستخراج: finishItem بيكتب last_error بس
const aUid = (await store.addItem({ chat_id: CHAT, file_id: 'f1', file_unique_id: 'u1', title: 'كورس', size: 1234 })).uid;
const aRow = await store._db.prepare('SELECT id FROM items WHERE uid = ?').bind(aUid).first();
const a = aRow.id;
await store.finishItem(a, { status: 'failed', error: '7z: cannot open file كورس المونتاج.zip', attempts: 3 });
// وملف اتعلّم فاشل بسبب مكتوب في extract_error (مسار الترجيع)
const b = (await store.addItem({ chat_id: CHAT, file_id: 'f2', file_unique_id: 'u2', title: 'ملف تاني', size: 99 })).uid;
await store._db.prepare("UPDATE items SET status='failed', text_status='failed', extract_error='stranded: النص ما اتخزنش بعد محاولات' WHERE uid=?").bind(b).run();

const rows = await store.failedItems(CHAT);
const byUid = new Map(rows.map((r) => [r.uid, r]));
check('رجع الاتنين', rows.length === 2, JSON.stringify(rows.map((r) => r.uid)));
check('سبب الفشل من last_error بيظهر', String(byUid.get(aUid)?.extract_error || '').includes('cannot open file'), JSON.stringify(byUid.get(aUid)));
check('السبب القديم في extract_error ما اتكسرش', String(byUid.get(b)?.extract_error || '').includes('stranded'), JSON.stringify(byUid.get(b)));

const { errorTag } = await import('../runner/runtime.mjs');
check('التصنيف بقى يعرف 7-Zip', errorTag(byUid.get(aUid)?.extract_error) === '7-Zip', errorTag(byUid.get(aUid)?.extract_error));
check('المصنف مش «سبب تاني» خلاص', errorTag(byUid.get(aUid)?.extract_error) !== 'سبب تاني — التفاصيل في الداتابيز');

rmSync(DB, { force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
