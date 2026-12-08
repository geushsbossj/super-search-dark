import { withRetry } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const enoent = () => Object.assign(new Error("ENOENT: no such file or directory, open '/var/lib/telegram-bot-api/x'"), { code: 'ENOENT' });

let calls = 0;
const flaky = await withRetry(async () => {
  calls += 1;
  if (calls < 3) throw enoent();
  return 'تم';
}, { delayMs: 1 });
ok('ENOENT مرتين وبعدين نجح', flaky === 'تم' && calls === 3, `${flaky} ${calls}`);

calls = 0;
let threw = '';
try {
  await withRetry(async () => { calls += 1; throw enoent(); }, { attempts: 3, delayMs: 1 });
} catch (e) { threw = String(e.message); }
ok('ENOENT دايمًا = بيفشل بعد 3 محاولات', calls === 3 && /ENOENT/.test(threw), `${calls} ${threw}`);

calls = 0;
threw = '';
try {
  await withRetry(async () => { calls += 1; throw new Error('Bad Request: file is too big'); }, { delayMs: 1 });
} catch (e) { threw = String(e.message); }
ok('خطأ تاني مش بيتعاد (مش ENOENT)', calls === 1 && /too big/.test(threw), `${calls} ${threw}`);

// الاتصال بيتقطع في نص تنزيل كبير: undici بيرمي "fetch failed" مع سبب
calls = 0;
const cut = await withRetry(async () => {
  calls += 1;
  if (calls < 3) {
    const e = new Error('fetch failed');
    e.cause = { code: 'UND_ERR_SOCKET', message: 'other side closed' };
    throw e;
  }
  return 'تم';
}, { attempts: 5, delayMs: 1 });
ok('"fetch failed" بيتعاد لحد ما ينجح', cut === 'تم' && calls === 3, `${cut} ${calls}`);

// خطأ حقيقي (مش شبكة) لازم يفشل من أول مرة، مش يلف 5 مرات
calls = 0;
let realErr = '';
try {
  await withRetry(async () => { calls += 1; throw new Error('Bad Request: chat not found'); }, { attempts: 4, delayMs: 1 });
} catch (e) { realErr = String(e.message); }
ok('خطأ حقيقي مش بيتعاد', calls === 1 && /chat not found/.test(realErr), `${calls} ${realErr}`);

console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
