// مجموعة اتضمت على الديسك ما تنزّلش الجزء الأول في الذاكرة تاني.
//
// اللي حصل فعلاً: بعد ضم ناجح لمجموعة 16.9 جيجا، الكود كان بيدخل فرع
// "مفيش بافر" وينزّل الجزء الأول (4.19 جيجا) في Buffer، وNode بيرفض فوق
// 2 جيجا بـ ERR_FS_FILE_TOO_LARGE — فالفشل كان بيتحسب على تيليجرام.
import { needsMemoryBuffer } from '../src/core/join.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

check('مجموعة على الديسك: مفيش بافر', needsMemoryBuffer({ joinedPath: '/tmp/set.rar', joinedBuffer: null }) === false);
check('مجموعة في الذاكرة: مفيش تنزيل تاني', needsMemoryBuffer({ joinedPath: null, joinedBuffer: Buffer.alloc(10) }) === false);
check('ملف عادي: محتاج بافر', needsMemoryBuffer({ joinedPath: null, joinedBuffer: null }) === true);
check('من غير أي وسيط', needsMemoryBuffer() === true);

// الحالة اللي وقعت: مسار موجود + بافر فاضي
const joinedPath = '/tmp/big.rar';
check('مسار موجود وبافر فاضي = مفيش تنزيل', needsMemoryBuffer({ joinedPath, joinedBuffer: undefined }) === false);

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
