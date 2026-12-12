// التصنيف بيتنفذ على ملفات قديمة كتير (الاسترجاع، إعادة الطابور، أي مسار بيحط
// الصف 'pending' تاني). القاعدة اللي الاختبار ده بيحرسها: التصنيف ما بيلمسش
// حالة نص اتقدمت — 'listed' أو 'done'. قبل كده كان بيصفّرها، فنفس الملفات
// كانت بتتنزّل وتتفهرس من الأول كل تشغيل والعدّاد واقف.
import { workUnit } from '../src/core/work.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const calls = [];
const store = {
  getSetting: async () => '',
  saveClassification: async () => {},
  ingestText: async (uid, patch) => { calls.push({ uid, ...patch }); },
};
const ctx = { store, config: {}, now: 1 };
const base = {
  uid: 'u1', title: 'كورس أحمد خلاف.zip', clean_title: 'كورس أحمد خلاف', mime_type: 'application/zip',
  kind: 'document', size: 900 * 1024 * 1024, chat_id: -100, tags: '',
};

for (const st of ['listed', 'done']) {
  calls.length = 0;
  await workUnit({ ...base, text_status: st }, ctx);
  check(`التصنيف ما بيصفّرش ${st}`, calls.length === 0, JSON.stringify(calls));
}

calls.length = 0;
await workUnit({ ...base, text_status: 'none' }, ctx);
check('الملف الجديد لسه بيتحط في الطابور', calls.length === 1 && calls[0].status === 'queued', JSON.stringify(calls));

calls.length = 0;
await workUnit({ ...base, text_status: 'failed' }, ctx);
check('الملف اللي فشل بيرجع الطابور بالتصنيف', calls.length === 1 && calls[0].status === 'queued', JSON.stringify(calls));

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
