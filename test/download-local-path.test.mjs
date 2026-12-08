import { writeFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { downloadFile, downloadFileToPath } from '../src/adapters/tg-download.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// سيرفر محلي جوّه كونتينر: بيرجّع مسار مش موجود على الجهاز بتاعنا
const dir = mkdtempSync(join(tmpdir(), 'reven-dl-'));
const missing = '/var/lib/telegram-bot-api/TOKEN/documents/file_0';
let fileHits = 0;
const fetchImpl = async (url, init = {}) => {
  if (url.endsWith('/getFile')) {
    return { ok: true, json: async () => ({ ok: true, result: { file_path: missing } }) };
  }
  if (url.includes('/file/bot')) {
    fileHits += 1;
    const payload = Buffer.from('BYTES-FROM-HTTP');
    return {
      ok: true,
      arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length),
      body: Readable.toWeb(Readable.from([payload])),
    };
  }
  throw new Error('URL مش متوقع: ' + url);
};

const buf = await downloadFile({ api: 'http://127.0.0.1:8081', token: 'T', fileId: 'f1', fetchImpl });
ok('مسار مش موجود على الجهاز = بينزّل بالـ HTTP', Buffer.from(buf).toString() === 'BYTES-FROM-HTTP', String(buf).slice(0, 40));
ok('الطلب راح على /file/bot', fileHits === 1, String(fileHits));

// ولو المسار موجود فعلًا بنقراه من الديسك من غير HTTP
const real = join(dir, 'real.bin');
writeFileSync(real, 'ON-DISK');
fileHits = 0;
const fetchLocal = async (url) => {
  if (url.endsWith('/getFile')) return { ok: true, json: async () => ({ ok: true, result: { file_path: real } }) };
  fileHits += 1;
  throw new Error('مكانش المفروض نطلب HTTP');
};
const buf2 = await downloadFile({ api: 'http://x', token: 'T', fileId: 'f2', fetchImpl: fetchLocal });
ok('مسار موجود = قراية من الديسك', Buffer.from(buf2).toString() === 'ON-DISK' && fileHits === 0, String(buf2));
ok('الكاش ما اتشالش', readFileSync(real, 'utf8') === 'ON-DISK', 'x');

// نفس الحكاية للتنزيل على الديسك
const dest = join(dir, 'out.bin');
const n = await downloadFileToPath({ api: 'http://127.0.0.1:8081', token: 'T', fileId: 'f3', dest, fetchImpl });
ok('التنزيل على الديسك بيلف على HTTP برضه', readFileSync(dest, 'utf8') === 'BYTES-FROM-HTTP' && n === 15, `${n}`);

rmSync(dir, { recursive: true, force: true });
console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
