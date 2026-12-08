// السيرفر المحلي بيرجّع مسار جوّه الكونتينر؛ لازم نلاقي الملف على الجهاز.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostPathFor, downloadFileToPath, redactToken, copyFromContainer, dropCachedCopy } from '../src/adapters/tg-download.mjs';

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

test('لو الملف مش موجود: بيجرّب الرابط بالتيل، وبعدين الكونتينر، وبعدين يفشل', async () => {
  const dest = join(root, 'out2.bin');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes('getFile')) return { json: async () => ({ ok: true, result: { file_path: '/var/lib/telegram-bot-api/1:fakefakefake/documents/gone.zip' } }) };
    return { ok: false, status: 404 };
  };
  const execCalls = [];
  const exec = (cmd, args) => { execCalls.push([cmd, ...args].join(' ')); throw new Error('docker مش موجود'); };
  await assert.rejects(
    () => downloadFileToPath({ api: 'http://127.0.0.1:9', token: 't', fileId: 'x', dest, fetchImpl, exec }),
    /404/,
  );
  // مرتين: المسار الكامل، وبعده documents/gone.zip
  assert.equal(urls.filter((u) => u.includes('/file/')).length, 2);
  assert.ok(urls.some((u) => u.endsWith('/documents/gone.zip')), urls.join('\n'));
  assert.equal(execCalls.length, 1);
  assert.match(execCalls[0], /^docker cp tba:\/var\/lib/);
});

test('copyFromContainer بينسخ من جوّه الكونتينر', () => {
  const dest = join(root, 'frombox.bin');
  const exec = (cmd, args) => { writeFileSync(dest, 'boxed'); return Buffer.alloc(0); };
  const size = copyFromContainer('tba', '/var/lib/telegram-bot-api/1:f/documents/x.zip', dest, exec);
  assert.equal(size, 5);
  assert.equal(readFileSync(dest, 'utf8'), 'boxed');
});

test('مسار السيرفر اللي فيه توكن البوت بيتلاقى من آخر جزئين', () => {
  // السيرفر بيرجّع /var/lib/telegram-bot-api/<توكن>/documents/file_1.zip
  const p = hostPathFor('/var/lib/telegram-bot-api/123456789:AAFfakefakefakefakefakefakefake/documents/file_1.zip', env);
  assert.equal(p, join(host, 'documents', 'file_1.zip'));
});

test('التوكن ما بيتكتبش في رسالة الخطأ', () => {
  const msg = redactToken('/var/lib/telegram-bot-api/123456789:AAFfakefakefakefakefakefakefake/documents/x.zip');
  assert.ok(!msg.includes('AAFfake'), msg);
  assert.ok(msg.includes('documents/x.zip'), msg);
});

test('نسخة السيرفر بتتشال بعد ما الملف يخلص', () => {
  writeFileSync(join(host, 'documents', 'file_2.zip'), 'x');
  const ok = dropCachedCopy('/data/documents/file_2.zip', { exec: () => {}, env });
  assert.equal(ok, true);
  assert.equal(hostPathFor('/data/documents/file_2.zip', env), null);
});

test('المسح ما بيرميش لو الملف مش موجود ولا الكونتينر', () => {
  const boom = () => { throw new Error('no container'); };
  assert.equal(dropCachedCopy('/data/documents/ghost.zip', { exec: boom, env }), false);
});

test('مسار مش مطلق ما يتمسحش خالص', () => {
  assert.equal(dropCachedCopy('documents/file_2.zip', { exec: () => {}, env }), false);
});

test('runtime بيتعامل مع نسخة السيرفر بعد done بس، والتعريف برّه الـ try', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('okDone && cachePaths.length'));
  const workAt = src.indexOf('const work = async');
  const declAt = src.indexOf('let okDone = false;');
  const firstTry = src.indexOf('try {', workAt);
  assert.ok(declAt > workAt && declAt < firstTry, 'التعريف لازم يكون قبل الـ try');
});

test('فشل جزء في المجموعة بيقول أنهي جزء ومش بيخلط مع الملف الكبير', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('PART_RETRY_ATTEMPTS'), 'صبر الأجزاء لازم يكون منفصل');
  assert.ok(/الجزء \$\{p\.index\}/.test(src), 'رسالة الفشل لازم تسمّي الجزء');
});

test('فشل جزء بيأجل المجموعة كلها مش الجزء لوحده', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  const at = src.indexOf('المجموعة كلها تتأجل');
  assert.ok(at > 0, 'التأجيل الجماعي مش موجود');
  const block = src.slice(at, at + 1400);
  assert.match(block, /listPartSet\(partInfo\.base\)/, block.slice(0, 200));
  assert.match(block, /deferItem\(sp\.uid/);
});

test.after(() => rmSync(root, { recursive: true, force: true }));
