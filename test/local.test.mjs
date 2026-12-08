// اختبار تكامل حقيقي: بيشغّل الوركر على wrangler dev + D1 محلية،
// وبيحاكي تيليجرام بسيرفر وهمي، وبيبعت تحديثات ويقرا الردود والداتابيز.
//   node test/local.test.mjs
// ما بيلمسش أي حساب حقيقي ولا بيتكلم مع تيليجرام.

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const WRANGLER = path.join(ROOT, 'node_modules', '.bin', 'wrangler');
const DEV_PORT = 8787;
const MOCK_PORT = 8788;
const BASE = `http://127.0.0.1:${DEV_PORT}`;
const OWNER = 111;
const STRANGER = 222;
const SETUP_CODE = 'test-code-123';
const EXTRACT_TOKEN = 'test-extract-token';
const CHANNEL = -1001234567890;

// --bundle بيختبر نفس الملف الواحد اللي بيتلزق في لوحة كلاودفلير (dist/index.js)
const USE_BUNDLE = process.argv.includes('--bundle');
const CONFIG = USE_BUNDLE ? 'wrangler.bundle.toml' : 'wrangler.toml';
const CFG = ['--config', CONFIG];

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, extra = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}${extra ? `  →  ${String(extra).slice(0, 220)}` : ''}`);
  }
}

// ── سيرفر تيليجرام الوهمي ──────────────────────────────────────
const calls = [];
function startMock() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const method = url.pathname.split('/').filter(Boolean).pop();
      let params = {};
      try { params = JSON.parse(body || '{}'); } catch { params = {}; }
      calls.push({ method, params });
      let result = { message_id: calls.length };
      if (method === 'getMe') {
        result = { id: 42, is_bot: true, first_name: 'Reven', username: 'reven_archive_test_bot' };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

const texts = () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params.text || '');
// الكود بيتاخد من سطر "الكود:" بس — مش أي 8 حروف في الرسالة
const uidFrom = (t) => (String(t).match(/الكود[:：]\s*([0-9a-f]{8})/) || [])[1] || '';
const lastText = () => texts().slice(-1)[0] || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function d1(sql) {
  const res = spawnSync(
    WRANGLER,
    ['d1', 'execute', 'reven_archive', '--local', '--persist-to', '.wrangler/state', ...CFG, '--json', '--command', sql],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  const start = out.indexOf('[');
  const end = out.lastIndexOf(']');
  if (start === -1 || end === -1) return { error: out.slice(0, 400) };
  try {
    return { rows: JSON.parse(out.slice(start, end + 1))[0]?.results || [] };
  } catch (e) {
    return { error: `${e.message} :: ${out.slice(0, 300)}` };
  }
}

function d1retry(sql, tries = 6) {
  for (let i = 0; i < tries; i += 1) {
    const r = d1(sql);
    if (!r.error) return r;
    spawnSync('sleep', ['0.5']);
  }
  return d1(sql);
}

let updateId = 1;
let messageId = 100;
let webhookSecret = null;

function headers(extra = {}) {
  const h = { 'content-type': 'application/json', ...extra };
  if (webhookSecret) h['x-telegram-bot-api-secret-token'] = webhookSecret;
  return h;
}

async function sendUpdate(update) {
  return fetch(`${BASE}/tg`, { method: 'POST', headers: headers(), body: JSON.stringify(update) });
}

function msgText(text, from = OWNER, extra = {}) {
  messageId += 1;
  return {
    update_id: updateId++,
    message: {
      message_id: messageId,
      from: { id: from, first_name: from === OWNER ? 'طارق' : 'غريب', is_bot: false },
      chat: { id: from, type: 'private' },
      date: Math.floor(Date.now() / 1000),
      text,
      ...extra,
    },
  };
}

const MIME = {
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  zip: 'application/zip',
  jpg: 'image/jpeg',
  mkv: 'video/x-matroska',
  txt: 'text/plain',
};

function channelPost(payload) {
  messageId += 1;
  return {
    update_id: updateId++,
    channel_post: {
      message_id: messageId,
      chat: { id: CHANNEL, type: 'channel', title: 'أرشيف طارق' },
      date: Math.floor(Date.now() / 1000),
      ...payload,
    },
  };
}

function channelDoc(fileName, uniqueId, chatId = CHANNEL) {
  const u = channelPost({
    document: {
      file_id: `file_${uniqueId}`,
      file_unique_id: uniqueId,
      file_name: fileName,
      mime_type: 'application/pdf',
      file_size: 2 * 1024 * 1024,
    },
  });
  u.channel_post.chat.id = chatId;
  return u;
}

function channelText(text, chatId = CHANNEL) {
  const u = channelPost({ text });
  u.channel_post.chat.id = chatId;
  return u;
}

function msgDocument(fileName, uniqueId, from = OWNER, extra = {}) {
  messageId += 1;
  const ext = fileName.split('.').pop().toLowerCase();
  return {
    update_id: updateId++,
    message: {
      message_id: messageId,
      from: { id: from, first_name: 'طارق', is_bot: false },
      chat: { id: from, type: 'private' },
      date: Math.floor(Date.now() / 1000),
      document: {
        file_id: `file_${uniqueId}`,
        file_unique_id: uniqueId,
        file_name: fileName,
        mime_type: MIME[ext] || 'application/octet-stream',
        file_size: 12_345_678,
      },
      ...extra,
    },
  };
}

async function tick() {
  return fetch(`${BASE}/__scheduled?cron=*+*+*+*+*`);
}

async function textThen(update) {
  const before = texts().length;
  await sendUpdate(update);
  await sleep(120);
  return texts().slice(before).join('\n');
}

async function extractApi(pathname, { method = 'GET', body, token = EXTRACT_TOKEN } = {}) {
  const h = { 'content-type': 'application/json' };
  if (token) h['x-extract-token'] = token;
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

function startDev() {
  const child = spawn(
    WRANGLER,
    [
      'dev', '--port', String(DEV_PORT), '--ip', '127.0.0.1',
      '--local', '--test-scheduled', '--persist-to', '.wrangler/state', ...CFG,
      '--show-interactive-dev-session=false',
    ],
    { cwd: ROOT, env: { ...process.env, CI: '1' } },
  );
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) console.log(`[wrangler dev exited ${code}]`);
  });
  return { child, log };
}

async function waitForDev(log, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch { /* لسه */ }
    await sleep(500);
  }
  console.log(log.join('').slice(-3000));
  return false;
}

async function main() {
  if (USE_BUNDLE) {
    const toml = fs.readFileSync(path.join(ROOT, 'wrangler.toml'), 'utf8')
      .replace('main = "src/index.js"', 'main = "dist/index.js"');
    fs.writeFileSync(path.join(ROOT, 'wrangler.bundle.toml'), toml);
  }

  fs.rmSync(path.join(ROOT, '.wrangler'), { recursive: true, force: true });
  const schema = spawnSync(
    WRANGLER,
    ['d1', 'execute', 'reven_archive', '--local', '--persist-to', '.wrangler/state', ...CFG, '--file', 'schema.sql', '-y'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  if (schema.status !== 0) {
    console.log('SCHEMA FAILED');
    console.log(schema.stdout, schema.stderr);
    process.exit(1);
  }

  fs.writeFileSync(
    path.join(ROOT, '.dev.vars'),
    [
      'TELEGRAM_BOT_TOKEN=test-token-123',
      `TELEGRAM_API_BASE=http://127.0.0.1:${MOCK_PORT}`,
      `SETUP_CODE=${SETUP_CODE}`,
      `EXTRACT_TOKEN=${EXTRACT_TOKEN}`,
      'MAX_ATTEMPTS=2',
      'MAX_TICKS=10',
      'LEASE_SECONDS=300',
      'BATCH_SIZE=3',
      'EXTRACT_MAX_CHARS=1200',
      `ALLOWED_CHANNELS=${CHANNEL}`,
      '',
    ].join('\n'),
  );

  const mock = await startMock();
  const { child, log } = startDev();

  const cleanup = () => {
    try { fs.rmSync(path.join(ROOT, '.dev.vars'), { force: true }); } catch { /* مش مهم */ }
    try { fs.rmSync(path.join(ROOT, 'wrangler.bundle.toml'), { force: true }); } catch { /* مش مهم */ }
    try { child.kill('SIGKILL'); } catch { /* مش مهم */ }
    try { mock.close(); } catch { /* مش مهم */ }
  };
  process.on('exit', cleanup);

  if (!(await waitForDev(log))) {
    console.log('DEV SERVER NEVER CAME UP');
    process.exit(1);
  }
  console.log(`\n▸ الوركر شغال محلياً${USE_BUNDLE ? ' (الملف الواحد)' : ''}\n`);

  // ── أول فتحة ──
  const healthRes = await fetch(`${BASE}/`);
  const healthText = await healthRes.text();
  check('GET / بيرجّع ok', healthRes.ok && healthText.includes('reven archive bot'), healthText);

  const firstHook = calls.filter((c) => c.method === 'setWebhook').slice(-1)[0];
  check('أول فتحة ظبطت الويبهوك لوحدها', Boolean(firstHook) && firstHook.params.url === `${BASE}/tg`, JSON.stringify(firstHook));
  webhookSecret = firstHook?.params?.secret_token || null;
  check('الويبهوك متحمي بسيكرت', Boolean(webhookSecret) && webhookSecret.length >= 20);
  check('الصفحة بتعرض اسم البوت', healthText.includes('@reven_archive_test_bot'), healthText);
  check('الصفحة ما بتسرّبش كود التفعيل', !healthText.includes(SETUP_CODE), healthText);

  const noSecret = await fetch(`${BASE}/tg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(msgText('/list')),
  });
  check('ويبهوك من غير السيكرت → 403', noSecret.status === 403, noSecret.status);

  check('مسار غلط → 404', (await fetch(`${BASE}/nope`)).status === 404);
  const badJson = await fetch(`${BASE}/tg`, { method: 'POST', headers: headers(), body: '{{{oops' });
  check('JSON باظ → 400', badJson.status === 400);
  check('تحديث فاضي → 200', (await sendUpdate({ update_id: updateId++ })).status === 200);

  // ── التفعيل ──
  let t = await textThen(msgText('/start wrong-code'));
  check('كود تفعيل غلط → مقفول', t.includes('مقفول'), t);

  t = await textThen(msgText(`/start ${SETUP_CODE}`));
  check('كود صح → ترحيب + أوامر', t.includes('أهلاً') && t.includes('/find'), t);

  const ownerRow = d1retry("SELECT value FROM settings WHERE key = 'owner_id'");
  check('المالك اتسجل', ownerRow.rows?.[0]?.value === String(OWNER), JSON.stringify(ownerRow));

  t = await textThen(msgText(`/start ${SETUP_CODE}`, STRANGER));
  check('غريب مرفوض في صمت (مفيش أي رد)', t === '', t);
  const strangerOwner = d1retry("SELECT value FROM settings WHERE key = 'owner_id'");
  check('الغريب ما غيّرش المالك', strangerOwner.rows?.[0]?.value === String(OWNER), JSON.stringify(strangerOwner.rows));

  t = await textThen(msgText('/help'));
  check('/help فيه الأوامر الجديدة', ['/find', '/cat', '/review', '/rename', '/stats'].every((c) => t.includes(c)), t);

  // ── فهرسة ملفات ──
  t = await textThen(msgDocument('كتاب تعلُّم البرمجة بلغة بايثون 2024.pdf', 'UNIQ1'));
  const uid1 = uidFrom(t);
  check('PDF اتفهرس', Boolean(uid1) && t.includes('تم ✅'), t);

  t = await textThen(msgDocument('Udemy - Python Course [2024] 1080p.mp4', 'UNIQ2'));
  const uid2 = uidFrom(t);
  check('فيديو كورس اتفهرس', Boolean(uid2), t);

  t = await textThen(msgDocument('ملفات_كورس_التصميم_الجزء_2.zip', 'UNIQ3'));
  const uid3 = uidFrom(t);
  check('ملف مضغوط اتفهرس', Boolean(uid3), t);

  t = await textThen(msgDocument('IMG_20240101_123456.jpg', 'UNIQ4'));
  const uid4 = uidFrom(t);
  check('صورة اسمها بايظ اتفهرست', Boolean(uid4), t);

  t = await textThen(msgDocument('محاضرة 3 - الشبكات.mkv', 'UNIQ5'));
  const uid5 = uidFrom(t);
  check('محاضرة اتفهرست', Boolean(uid5), t);

  t = await textThen(msgDocument('كتاب تعلُّم البرمجة بلغة بايثون 2024.pdf', 'UNIQ1'));
  check('نفس الملف تاني → مكرر', t.includes('مسجل عندك أصلاً'), t);
  const count1 = d1retry('SELECT COUNT(*) AS n FROM items');
  check('مفيش تكرار في الداتابيز', Number(count1.rows?.[0]?.n) === 5, JSON.stringify(count1));

  t = await textThen(msgText('/stats'));
  check('/stats بيعد صح', t.includes('الفهرس: 5 ملف'), t);
  check('/stats فيه سطر النصوص', t.includes('النصوص:'), t);

  // ── اللوب: تصنيف ──
  await tick();
  await sleep(300);
  let pending = d1retry("SELECT COUNT(*) AS n FROM items WHERE status != 'done'");
  check('لفة واحدة صنّفت 3 ملفات (BATCH_SIZE)', Number(pending.rows?.[0]?.n) === 2, JSON.stringify(pending));

  await tick();
  await sleep(300);
  pending = d1retry("SELECT COUNT(*) AS n FROM items WHERE status != 'done'");
  check('اللفة التانية خلّصت الباقي', Number(pending.rows?.[0]?.n) === 0, JSON.stringify(pending));

  const classified = d1retry(
    `SELECT uid, category, clean_title, tags, needs_review, text_status FROM items ORDER BY id`,
  );
  const byUid = Object.fromEntries((classified.rows || []).map((r) => [r.uid, r]));

  check('PDF اتصنّف كتاب', byUid[uid1]?.category === 'book', JSON.stringify(byUid[uid1]));
  check('اسم PDF اتنضّف', byUid[uid1]?.clean_title === 'كتاب تعلم البرمجة بلغة بايثون 2024', byUid[uid1]?.clean_title);
  check('PDF في طابور الاستخراج', byUid[uid1]?.text_status === 'queued', byUid[uid1]?.text_status);
  check('فيديو كورس اتصنّف كورس', byUid[uid2]?.category === 'course', JSON.stringify(byUid[uid2]));
  check('اسم الفيديو اتنضّف من الجودة', byUid[uid2]?.clean_title === 'Udemy - Python Course', byUid[uid2]?.clean_title);
  check('ملف مضغوط اتصنّف أرشيف', byUid[uid3]?.category === 'archive', JSON.stringify(byUid[uid3]));
  check('ZIP مش في طابور الاستخراج', byUid[uid3]?.text_status === 'skipped', byUid[uid3]?.text_status);
  check('صورة بايظة محتاجة مراجعة', Number(byUid[uid4]?.needs_review) === 1, JSON.stringify(byUid[uid4]));
  check('محاضرة اتصنّفت كورس', byUid[uid5]?.category === 'course', JSON.stringify(byUid[uid5]));
  check('تاجات PDF فيها برمجة وسنة', String(byUid[uid1]?.tags).includes('برمجة') && String(byUid[uid1]?.tags).includes('2024'), byUid[uid1]?.tags);

  // ── البحث ──
  t = await textThen(msgText('/find بايثون'));
  check('/find تطابق تام', t.includes(uid1) && t.includes('لقيت'), t);

  t = await textThen(msgText('/find بايثن'));
  check('/find بتغلطة واحدة', t.includes(uid1), t);

  t = await textThen(msgText('/find البرمجه'));
  check('/find بالهاء بدل التاء', t.includes(uid1), t);

  t = await textThen(msgText('/find 2024'));
  check('/find بالسنة', t.includes(uid1) && t.includes(uid2), t);

  t = await textThen(msgText('/find cat:كورس'));
  check('/find بفلتر التصنيف', t.includes(uid2) && t.includes(uid5), t);

  t = await textThen(msgText('/find شبك'));
  check('/find بكلمة ناقصة', t.includes(uid5), t);

  t = await textThen(msgText('/find qqqqqqqq'));
  check('/find مفيش نتايج → رسالة مفيدة', t.includes('مفيش حاجة قريبة'), t);

  t = await textThen(msgText('/cat كورس'));
  check('/cat بيرجع التصنيف', t.includes(uid2) && t.includes(uid5), t);

  t = await textThen(msgText('/review'));
  check('/review بيعرض الاسم البايظ', t.includes(uid4), t);

  t = await textThen(msgText(`/rename ${uid4} صورة غلاف كورس التصميم`));
  check('/rename بيصلّح الاسم', t.includes('صورة غلاف كورس التصميم'), t);
  t = await textThen(msgText('/find غلاف'));
  check('الملف الملغوش بقى قابل للبحث', t.includes(uid4), t);

  // ── واجهة الاستخراج ──
  const noToken = await extractApi('/jobs', { token: null });
  check('/jobs من غير توكن → 403', noToken.status === 403, noToken.status);

  const badToken = await extractApi('/jobs', { token: 'wrong' });
  check('/jobs بتوكن غلط → 403', badToken.status === 403, badToken.status);

  const jobs = await extractApi('/jobs?limit=10');
  check('/jobs بيرجع الملفات اللي محتاجة نص', jobs.status === 200 && jobs.data.count >= 2, JSON.stringify(jobs.data));
  check('/jobs فيه الـ file_id', (jobs.data.jobs || []).every((j) => j.file_id), JSON.stringify(jobs.data.jobs?.[0]));

  const ingest = await extractApi('/ingest', {
    method: 'POST',
    body: { uid: uid1, text: 'الفصل الأول بيتكلم عن المصفوفات والقوائم في بايثون وكيفية ترتيبها' },
  });
  check('/ingest قبل النص', ingest.status === 200 && ingest.data.status === 'done', JSON.stringify(ingest.data));

  const textRow = d1retry(`SELECT text_status, text_chars, search_text FROM items WHERE uid = '${uid1}'`);
  check('النص اتخزن في الداتابيز', textRow.rows?.[0]?.text_status === 'done' && Number(textRow.rows?.[0]?.text_chars) > 20, JSON.stringify(textRow.rows?.[0]));
  const chunkRow = d1retry(`SELECT COUNT(*) AS n, SUM(char_start) AS c FROM chunks c JOIN items i ON i.id = c.item_id WHERE i.uid = '${uid1}'`);
  check('نص الملف اتقسم لمقاطع بمواضع', Number(chunkRow.rows?.[0]?.n) >= 1, JSON.stringify(chunkRow.rows));

  t = await textThen(msgText('/find المصفوفات'));
  check('/find بيلاقي كلمة جوه محتوى الملف', t.includes(uid1), t);
  check('/find بيوري مقتطف من جوه الملف', t.includes('جوه الملف'), t);

  const failJob = await extractApi('/extract-fail', {
    method: 'POST',
    body: { uid: uid5, reason: 'مفيش ترجمة مدمجة' },
  });
  check('/extract-fail بيسجل الفشل', failJob.status === 200, JSON.stringify(failJob.data));
  const skipped = d1retry(`SELECT text_status, extract_error FROM items WHERE uid = '${uid5}'`);
  check('الملف اتحول skipped بسبب', skipped.rows?.[0]?.text_status === 'skipped' && String(skipped.rows?.[0]?.extract_error).includes('ترجمة'), JSON.stringify(skipped.rows?.[0]));

  const noJobs = await extractApi('/jobs?limit=10');
  check('/jobs ما بيرجعش اللي خلص أو اتخطى', (noJobs.data.jobs || []).every((j) => j.uid !== uid1 && j.uid !== uid5), JSON.stringify(noJobs.data.jobs));

  // ── إعادة المحاولة والفشل ──
  d1retry(
    "INSERT INTO items (uid, file_id, file_unique_id, kind, title, mime_type, size, tags, added_at, status, ticks, attempts, updated_at) " +
    "VALUES ('aaaabbbb', 'file_X', 'UNIQX', 'document', 'ملف اتقطع.mp4', 'video/mp4', 500, '', 1, 'working', 1, 0, 1)",
  );
  d1retry("UPDATE items SET locked_at = 0 WHERE uid = 'aaaabbbb'");
  await tick();
  await sleep(300);
  let row = d1retry("SELECT status FROM items WHERE uid = 'aaaabbbb'");
  check('شغلة مهجورة اتاخدت تاني وخلصت', row.rows?.[0]?.status === 'done', JSON.stringify(row.rows));

  d1retry(
    "INSERT INTO items (uid, file_id, file_unique_id, kind, title, mime_type, size, tags, added_at, status, ticks, attempts, updated_at) " +
    "VALUES ('ccccdddd', 'file_Y', 'UNIQY', 'document', '__fail__ ملف بيفشل.mp4', 'video/mp4', 500, '', 1, 'pending', 0, 0, 1)",
  );
  await tick();
  await sleep(300);
  row = d1retry("SELECT status, attempts FROM items WHERE uid = 'ccccdddd'");
  check('محاولة فاشلة → رجع الطابور', row.rows?.[0]?.status === 'pending' && Number(row.rows?.[0]?.attempts) === 1, JSON.stringify(row.rows));

  await tick();
  await sleep(300);
  row = d1retry("SELECT status, last_error FROM items WHERE uid = 'ccccdddd'");
  check('بعد MAX_ATTEMPTS → فشل', row.rows?.[0]?.status === 'failed', JSON.stringify(row.rows));
  check('سبب الفشل اتسجل', String(row.rows?.[0]?.last_error).includes('متعمد'), JSON.stringify(row.rows));

  t = await textThen(msgText('/retry ccccdddd'));
  check('/retry رجّعه للطابور', t.includes('رجّعته'), t);

  // ── الإرجاع والحذف ──
  t = await textThen(msgText('/get ' + uid1));
  const sendCall = calls.filter((c) => c.method === 'sendDocument').slice(-1)[0];
  check('/get بيبعت الملف بالـ file_id', Boolean(sendCall) && sendCall.params.document === 'file_UNIQ1', JSON.stringify(sendCall));

  t = await textThen(msgText('/get deadbeef'));
  check('/get بكود غلط → رسالة', t.includes('مفيش حاجة'), t);

  t = await textThen(msgText('/del ' + uid3));
  check('/del شال الملف', t.includes('اتشال'), t);
  const gone = d1retry(`SELECT COUNT(*) AS n FROM items WHERE uid = '${uid3}'`);
  check('اتشال من الداتابيز', Number(gone.rows?.[0]?.n) === 0, JSON.stringify(gone));

  t = await textThen(msgText('/add', OWNER, { reply_to_message: msgDocument('ملف قديم.mkv', 'UNIQ9').message }));
  check('/add بالرد على ملف اتفهرس', t.includes('تم ✅'), t);

  // ── الويبهوك السري ──
  t = await textThen(msgText('/setup'));
  const hook = calls.filter((c) => c.method === 'setWebhook').slice(-1)[0];
  check('/setup ظبط الويبهوك', Boolean(hook) && hook.params.url === `${BASE}/tg`, JSON.stringify(hook));
  const oldSecret = webhookSecret;
  webhookSecret = hook?.params?.secret_token || null;
  check('/setup جاب سيكرت جديد', Boolean(webhookSecret) && webhookSecret !== oldSecret);

  const staleSecret = await fetch(`${BASE}/tg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': oldSecret || 'x' },
    body: JSON.stringify(msgText('/list')),
  });
  check('سيكرت قديم مرفوض', staleSecret.status === 403, staleSecret.status);

  const withSecret = await sendUpdate(msgText('/list'));
  check('طلب بالسيكرت الجديد → 200', withSecret.status === 200, withSecret.status);

  // ── كيانات: إيميل/رقم/لينك جوه ملف ──
  await extractApi('/ingest', {
    method: 'POST',
    body: {
      uid: uid1,
      text: 'للتواصل: ahmed.hassan@example.com أو 01012345678، واللينك https://example.com/networking-course فيه باقي الشرح عن الراوترات والمصفوفات.',
    },
  });
  const entRow = d1retry(`SELECT COUNT(*) AS n FROM entities e JOIN items i ON i.id = e.item_id WHERE i.uid = '${uid1}'`);
  check('الكيانات اتسجلت (لينك/إيميل/رقم)', Number(entRow.rows?.[0]?.n) >= 3, JSON.stringify(entRow.rows));
  t = await textThen(msgText('/find ahmed.hassan@example.com'));
  check('/find على إيميل بيرجّع مجموعة مربوطة', t.includes('حاجة مربوطة'), t);
  check('/find على إيميل بيوري مصدره', t.includes(uid1) || t.includes('python') || t.includes('بايثون'), t);

  // ── القناة: كل بوست بيتفهرس لوحده ──
  await sendUpdate(channelDoc('مذكرة الشبكات.pdf', 'CH1'));
  await sleep(400);
  const chRow = d1retry("SELECT uid, kind, title FROM items WHERE file_unique_id = 'CH1'");
  check('بوست قناة بملف اتفهرس لوحده', chRow.rows?.length === 1, JSON.stringify(chRow.rows));
  await sendUpdate(channelDoc('مذكرة الشبكات.pdf', 'CH1'));
  await sleep(400);
  const chCount = d1retry("SELECT COUNT(*) AS n FROM items WHERE file_unique_id = 'CH1'");
  check('نفس الملف تاني في القناة مش بيتكرر', Number(chCount.rows?.[0]?.n) === 1, JSON.stringify(chCount.rows));
  await sendUpdate(channelDoc('ملف مش بتاعنا.pdf', 'CH2', CHANNEL + 1));
  await sleep(400);
  const otherCh = d1retry("SELECT COUNT(*) AS n FROM items WHERE file_unique_id = 'CH2'");
  check('قناة مش مسموحة بتتساب', Number(otherCh.rows?.[0]?.n) === 0, JSON.stringify(otherCh.rows));
  await sendUpdate(channelText('بوست طويل عن كورس الشبكات: الراوترات السلكية واللاسلكية وبروتوكول TCP/IP وشرح عملي كامل'));
  await sleep(500);
  t = await textThen(msgText('/find الراوترات'));
  check('/find بيلاقي كلمة جوه بوست قناة', t.includes('الشبكات'), t);

  // نفضّي الطابور الأول (فيه ملفات اتضافت من اختبارات /add والقناة)
  for (let k = 0; k < 8; k++) {
    const pend = d1retry("SELECT COUNT(*) AS n FROM items WHERE status = 'pending'");
    if (!Number(pend.rows?.[0]?.n || 0)) break;
    await tick();
    await sleep(350);
  }
  const idleBefore = d1retry("SELECT COUNT(*) AS n, SUM(ticks) AS t FROM items");
  await tick();
  await sleep(300);
  const idleAfter = d1retry("SELECT COUNT(*) AS n, SUM(ticks) AS t FROM items");
  check('لفة على طابور فاضي ما بتغيرش حاجة', JSON.stringify(idleBefore.rows) === JSON.stringify(idleAfter.rows), `${JSON.stringify(idleBefore.rows)} vs ${JSON.stringify(idleAfter.rows)}`);

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`النتيجة: ${pass} نجح، ${fail} فشل`);
  if (fail) {
    console.log('اللي فشل:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  cleanup();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.log('CRASH', err);
  process.exit(1);
});
