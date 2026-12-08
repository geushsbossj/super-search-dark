// الحالة لازم تتشفر قبل ما تتحفظ على فرع في ريبو عام.
import { randomBytes } from 'node:crypto';
import { encryptBuffer, decryptBuffer, isEncrypted, keyFromEnv } from '../runner/state-crypto.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const key = randomBytes(32);
const plain = Buffer.from('فهرس فيه أسماء ملفات محمد وأرقامه 01012345678', 'utf8');

const enc = encryptBuffer(plain, key);
check('المشفر مش فيه النص الأصلي', !enc.includes(Buffer.from('فهرس', 'utf8')), '');
check('مكتوب عليه إنه مشفر', isEncrypted(enc), '');
check('الفك بيرجّع نفس البايتات', decryptBuffer(enc, key).equals(plain), '');
check('نفس النص بيدي مشفر مختلف كل مرة', !encryptBuffer(plain, key).equals(enc), '');
check('مفتاح غلط بيرفض', (() => { try { decryptBuffer(enc, randomBytes(32)); return false; } catch { return true; } })(), '');
check('بايت متغيّر بيرفض (GCM)', (() => {
  const t = Buffer.from(enc); t[t.length - 1] ^= 1;
  try { decryptBuffer(t, key); return false; } catch { return true; }
})(), '');
check('ملف مش مشفر بيرفض', (() => { try { decryptBuffer(Buffer.from('SQLite format 3'), key); return false; } catch { return true; } })(), '');
check('مفتاح من البيئة', keyFromEnv({ STATE_KEY: key.toString('base64') }).equals(key), '');
check('مفيش مفتاح = null', keyFromEnv({}) === null, '');
check('مفتاح قصير بيرفض', (() => { try { keyFromEnv({ STATE_KEY: Buffer.from('x').toString('base64') }); return false; } catch { return true; } })(), '');

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
