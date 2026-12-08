// السيرفر المحلي لتيليجرام (--local): مفيش حد 20 ميجا، والملف بيتقري من الديسك.
import { readFileSync, writeFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { downloadFile, freeDiskBytes } from '../src/adapters/tg-download.mjs';
import { planExtraction } from '../src/core/extract.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-local-api-'));
const bigPath = join(work, 'big.pdf');
const bigSize = 60 * 1024 * 1024;
writeFileSync(bigPath, Buffer.alloc(bigSize, 0x41));
const remotePath = join(work, 'remote.txt');
writeFileSync(remotePath, 'من السيرفر الرسمي');

const server = http.createServer((req, res) => {
  if (req.url.includes('/getFile')) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const id = JSON.parse(body || '{}').file_id;
      const out = id === 'BIG' ? { ok: true, result: { file_path: bigPath } } : { ok: true, result: { file_path: 'documents/remote.txt' } };
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
    });
    return;
  }
  if (req.url.includes('/file/bot')) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(readFileSync(remotePath)); return; }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${server.address().port}`;

const got = await downloadFile({ api, token: 't', fileId: 'BIG' });
check('ملف 60 ميجا بيتقري من الديسك المحلي', got.length === bigSize, String(got.length));
// اتغيّر عن قصد: مسح كاش السيرفر المحلي كان بيكسر عهده ويرجّع مسار مش موجود
check('كاش السيرفر المحلي ما بيتشالش', existsSync(bigPath));
const small = await downloadFile({ api, token: 't', fileId: 'SMALL' });
check('التنزيل العادي من السيرفر الرسمي لسه شغال', String(small) === 'من السيرفر الرسمي', String(small));

const item = { ext: 'pdf', mime_type: 'application/pdf', size: 60 * 1024 * 1024 };
const cloudPlan = planExtraction(item);
check('افتراضي: مفيش سقف حجم خالص، 60 ميجا بيدخل الطابور', cloudPlan.status === 'queued', JSON.stringify(cloudPlan));
const localPlan = planExtraction(item, 2000 * 1024 * 1024);
check('سيرفر محلي: 60 ميجا بيدخل الطابور', localPlan.status === 'queued', JSON.stringify(localPlan));

const DB = join(work, 'db.sqlite');
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const sent = [];
const messenger = { async sendText(c, text) { sent.push(text); return { ok: true }; }, async sendDocument() { return { ok: true }; }, async sendItem() { return { ok: true }; }, async setWebhook() { return { ok: true }; }, async getWebhookInfo() { return { ok: true, result: {} }; } };
const config = { setupCode: 'c0de', ownerId: '6395959697', allowedIds: ['6395959697'], allowedChannels: [], batchSize: 100, maxTicks: 50, leaseSeconds: 60, maxAttempts: 3, extractMaxChars: 1200, maxDownloadBytes: 2000 * 1024 * 1024 };
const app = createApp({ store, messenger, config, origin: 'http://x' });
const OWNER = 6395959697;
await app.handleUpdate({ update_id: 1, message: { message_id: 1, from: { id: OWNER, first_name: 'T' }, chat: { id: OWNER, type: 'private' }, date: 1,
  document: { file_id: 'BIGDOC', file_unique_id: 'UB', file_name: 'دورة كاملة 2 جيجا.pdf', mime_type: 'application/pdf', file_size: 60 * 1024 * 1024 } } });
await app.handleTick();
const rows = await store.listRecent(5);
const row = rows.find((r) => r.title && r.title.includes('2 جيجا'));
check('الملف الكبير اتصنّف خلاص', row && row.status === 'done', JSON.stringify(row && row.status));
check('الملف الكبير مش skipped بسبب الحجم', row && row.text_status === 'queued', JSON.stringify(row && row.text_status));
check('مفيش تحذير 20 ميجا في الوضع المحلي', !sent.some((t) => /20 ميجا/.test(String(t))), JSON.stringify(sent).slice(0, 200));

const free = freeDiskBytes('/tmp');
check('قراءة المساحة الفاضية شغالة', Number.isFinite(free) && free > 0, String(free));

server.close();
rmSync(work, { recursive: true, force: true });
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
