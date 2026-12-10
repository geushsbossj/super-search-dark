// التنزيل اللي بيسكت: لازم يتقطع بسرعة ويرجع المحاولة، مش يقعد ماسك البوت.
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { streamBodyToFile, withRetry } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-idle-'));
const streamOf = (chunks, { hangAfter = null } = {}) => new ReadableStream({
  start(c) {
    for (const ch of chunks) c.enqueue(ch);
    if (hangAfter === null) c.close();
    // hangAfter: بنسيب الستريم مفتوح من غير ما نبعت حاجة — تنزيل ساكت
  },
});

try {
  // 1) تنزيل عادي: البايتات كلها بتتكتب والحجم بيرجع صح
  const f1 = join(work, 'a.bin');
  const n1 = await streamBodyToFile(streamOf([Buffer.from('abc'), Buffer.from('def')]), f1, { idleMs: 5000 });
  ok('التنزيل العادي بيكتب كل البايتات', n1 === 6 && readFileSync(f1, 'utf8') === 'abcdef', `${n1}`);

  // 2) تنزيل ساكت: بيتقطع في حدود حارس السكوت مش بعده
  const f2 = join(work, 'b.bin');
  const t0 = Date.now();
  let err = null;
  try {
    await streamBodyToFile(streamOf([Buffer.from('xyz')], { hangAfter: 1 }), f2, { idleMs: 300 });
  } catch (e) { err = e; }
  const took = Date.now() - t0;
  ok('التنزيل الساكت بيرمي خطأ', Boolean(err), String(err && err.message));
  ok('الخطأ معلّم IDLE عشان المحاولة ترجع', /IDLE/.test(String(err && err.message)), String(err && err.message));
  ok('اتقطع في حدود 3× وقت السكوت', took < 3000, `${took} ms`);
  ok('اللي اتكتب قبل السكوت محفوظ', existsSync(f2) && readFileSync(f2, 'utf8') === 'xyz');

  // 3) المحاولات: السكوت المتكرر بيسيب الملف يرجع الطابور بدل 10 محاولات
  let tries = 0;
  let err2 = null;
  const t1 = Date.now();
  try {
    await withRetry(async () => { tries += 1; throw new Error('IDLE التنزيل ساكت — مفيش بايتات'); }, { attempts: 10, delayMs: 10 });
  } catch (e) { err2 = e; }
  ok('السكوت المتكرر بيوقف بعد محاولتين', tries === 2, String(tries));
  ok('وبيرمي آخر خطأ', /IDLE/.test(String(err2 && err2.message)), String(err2 && err2.message));
  ok('من غير انتظار طويل', Date.now() - t1 < 3000, `${Date.now() - t1} ms`);

  // 4) خطأ مش مؤقت لسه بيطلع على طول من غير محاولات
  let tries3 = 0;
  try { await withRetry(async () => { tries3 += 1; throw new Error('ملف مش موجود'); }, { attempts: 5, delayMs: 10 }); } catch { /* متوقع */ }
  ok('الخطأ الحقيقي مش بيتعاد', tries3 === 1, String(tries3));
} finally {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* مش مهم */ }
}

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
