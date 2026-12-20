// الكاش المكسور على السيرفر المحلي: النسخة الناقصة ما تتحسبش نجاح أبدًا.
//
// اللي حصل فعلاً: جزء 4194 ميجا نزل 15.5 ميجا واتحسب نجاح، لأن getFile بيرجّع
// حجم النسخة اللي على السيرفر (الناقصة) مش حجم الملف الحقيقي. الداتابيز عندها
// الحجم الصح، فبنقارن بيه، ولو النسخة المكسورة ما اتمسحتش بنغيّر المرجع.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeCachedSize, downloadFileToPath } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}  ->  ${x}`); } };

const root = mkdtempSync(join(tmpdir(), 'cache-stuck-'));
const host = join(root, 'tba');
const docs = join(host, 'documents');
mkdirSync(docs, { recursive: true });
process.env.TBA_CONTAINER_DIR = '/data';
process.env.TBA_HOST_DIR = host;

const containerPath = '/data/documents/file_big.rar';
const hostFile = join(docs, 'file_big.rar');
const WANT = 4000;
const PARTIAL = 15;

writeFileSync(hostFile, Buffer.alloc(PARTIAL));
check('probeCachedSize بيقرا حجم النسخة', probeCachedSize(containerPath)?.size === PARTIAL, JSON.stringify(probeCachedSize(containerPath)));
check('probeCachedSize بيرجّع null لملف مش موجود', probeCachedSize('/data/documents/nope.rar') === null);

const dest = join(root, 'out.bin');
const seen = [];
const fetchImpl = async (url) => {
  seen.push(String(url));
  if (String(url).includes('getFile')) {
    return { json: async () => ({ ok: true, result: { file_path: containerPath, file_size: PARTIAL } }) };
  }
  return { ok: true, body: new Response(Buffer.alloc(WANT)).body };
};
const got = await downloadFileToPath({ api: 'http://127.0.0.1:9', token: 't', fileId: 'x', dest, fetchImpl, expectedSize: WANT });
check('نسخة ناقصة ما اتحسبتش نجاح', got === WANT, String(got));
check('بعد المسح نزّل من السيرفر فعلًا', seen.filter((u) => u.includes('/file/')).length >= 1, seen.join(' '));
check('الملف الناتج بالحجم الكامل', statSync(dest).size === WANT, String(statSync(dest).size));
rmSync(dest, { force: true });

writeFileSync(hostFile, Buffer.alloc(PARTIAL));
chmodSync(docs, 0o555);
const dest2 = join(root, 'out2.bin');
let threw = '';
try {
  await downloadFileToPath({
    api: 'http://127.0.0.1:9', token: 't', fileId: 'x', dest: dest2, fetchImpl, expectedSize: WANT,
    exec: () => { throw new Error('docker مش موجود'); },
  });
} catch (err) { threw = String(err?.message || err); }
chmodSync(docs, 0o755);
check('كاش ما اتمسحش = CACHE_STUCK', /CACHE_STUCK/.test(threw), threw);
rmSync(root, { recursive: true, force: true });

console.log(fail ? `\n${fail} فشل` : `\nكل ${pass} نجحوا`);
process.exit(fail ? 1 : 0);
