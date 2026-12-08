// فحص سريع قبل التنزيل + ما نكررش على ملف مش متاح 24 مرة.
// مجموعة أجزاء نصها ميت كانت بتاكل ربع ساعة من كل محاولة على الفاضي.
import test from 'node:test';
import assert from 'node:assert/strict';
import { probeFile, withRetry, downloadFileToPath } from '../src/adapters/tg-download.mjs';

const fakeFetch = (payload) => async () => ({ json: async () => payload });

test('الفحص بيرمي لو الملف مش موجود عند تيليجرام', async () => {
  await assert.rejects(
    () => probeFile({
      api: 'http://x', token: 't', fileId: 'f',
      fetchImpl: fakeFetch({ ok: false, description: 'Bad Request: wrong file_id or the file is temporarily unavailable' }),
    }),
    /wrong file_id/,
  );
});

test('الفحص بيرجّع المسار والحجم من غير تنزيل', async () => {
  const r = await probeFile({
    api: 'http://x', token: 't', fileId: 'f',
    fetchImpl: fakeFetch({ ok: true, result: { file_path: 'documents/f.zip', file_size: 123 } }),
  });
  assert.equal(r.path, 'documents/f.zip');
  assert.equal(r.size, 123);
});

test('ملف مش متاح ما بيتكررش عليه 24 مرة', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { json: async () => ({ ok: false, description: 'Bad Request: wrong file_id or the file is temporarily unavailable' }) };
  };
  await assert.rejects(
    () => withRetry(
      () => downloadFileToPath({ api: 'http://x', token: 't', fileId: 'f', dest: '/tmp/probe-test.bin', fetchImpl }),
      { attempts: 24, delayMs: 1, fixedDelay: true },
    ),
    /wrong file_id/,
  );
  assert.equal(calls, 3, String(calls));
});

test('عطل شبكة عادي لسه بياخد كل المحاولات', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const err = new Error('fetch failed');
    err.cause = { code: 'ECONNRESET' };
    throw err;
  };
  await assert.rejects(
    () => withRetry(() => downloadFileToPath({ api: 'http://x', token: 't', fileId: 'f', dest: '/tmp/probe-test.bin', fetchImpl }), { attempts: 5, delayMs: 1, fixedDelay: true }),
    /fetch failed/,
  );
  assert.equal(calls, 5, String(calls));
});
