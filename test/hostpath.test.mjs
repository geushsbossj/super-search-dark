// السيرفر المحلي بيرجّع مسار جوّه الكونتينر؛ لازم نلاقي الملف على الجهاز.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostPathFor, downloadFileToPath } from '../src/adapters/tg-download.mjs';

const root = mkdtempSync(join(tmpdir(), 'hp-'));
const host = join(root, 'tba');
mkdirSync(join(host, 'documents'), { recursive: true });
writeFileSync(join(host, 'documents', 'file_1.zip'), 'hello');
const env = { TBA_CONTAINER_DIR: '/data', TBA_HOST_DIR: host };

test('مسار الكونتينر بيتحوّل لمسار على الجهاز', () => {
  assert.equal(hostPathFor('/data/documents/file_1.zip', env), join(host, 'documents', 'file_1.zip'));
});

test('ملف مش موجود بيرجّع null بدل ما نقرا حاجة غلط', () => {
  assert.equal(hostPathFor('/data/documents/nope.zip', env), null);
});

test('مسار نسبي بتاع السيرفر الرسمي مش بيتلمس', () => {
  assert.equal(hostPathFor('documents/file_8', env), null);
});

test('downloadFileToPath بيلينك الملف بدل ما ينسخه (مفيش مساحة مكررة)', async () => {
  process.env.TBA_CONTAINER_DIR = '/data';
  process.env.TBA_HOST_DIR = host;
  const dest = join(root, 'out.bin');
  const fetchImpl = async () => ({ json: async () => ({ ok: true, result: { file_path: '/data/documents/file_1.zip' } }) });
  const size = await downloadFileToPath({ api: 'http://127.0.0.1:9', token: 't', fileId: 'x', dest, fetchImpl });
  assert.equal(size, 5);
  assert.equal(readFileSync(dest, 'utf8'), 'hello');
  assert.equal(statSync(dest).ino, statSync(join(host, 'documents', 'file_1.zip')).ino);
  rmSync(dest);
});

test('لو المسار مش موجود بيرجع للـ HTTP', async () => {
  const dest = join(root, 'out2.bin');
  let called = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('getFile')) return { json: async () => ({ ok: true, result: { file_path: '/data/documents/gone.zip' } }) };
    called++;
    return { ok: false, status: 404 };
  };
  await assert.rejects(() => downloadFileToPath({ api: 'http://127.0.0.1:9', token: 't', fileId: 'x', dest, fetchImpl }), /404/);
  assert.equal(called, 1);
});

test.after(() => rmSync(root, { recursive: true, force: true }));
