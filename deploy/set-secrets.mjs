// بيحط أسرار الـ Actions ويشغّل الـ workflow.
//   node deploy/set-secrets.mjs owner/repo /path/to/pat.txt
// الأسرار بتتقري من data/.env، وبتتشفّر بمفتاح الريبو العام (sealed box)
// زي ما GitHub بيطلب، فما بتمشيش على السلك مكشوفة.
import { readFileSync } from 'node:fs';
import sodium from 'libsodium-wrappers';

const [repo, patFile] = process.argv.slice(2);
if (!repo || !patFile) {
  console.error('usage: node deploy/set-secrets.mjs owner/repo /path/to/pat.txt');
  process.exit(1);
}
const token = readFileSync(patFile, 'utf8').trim();
const env = {};
for (const line of readFileSync('data/.env', 'utf8').split('\n')) {
  if (!line.includes('=')) continue;
  const [k, ...v] = line.split('=');
  env[k.trim()] = v.join('=').trim();
}

const api = (path, init = {}) => fetch(`https://api.github.com${path}`, {
  ...init,
  headers: {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
    'user-agent': 'reven-archive-deploy',
    ...(init.headers || {}),
  },
});

await sodium.ready;

async function putSecret(name, value) {
  const keyRes = await api(`/repos/${repo}/actions/secrets/public-key`);
  if (!keyRes.ok) throw new Error(`public-key ${keyRes.status}: ${await keyRes.text()}`);
  const { key, key_id } = await keyRes.json();
  // GitHub بيستخدم sealed box (crypto_box_seal) بمفتاح الريبو العام
  const sealed = sodium.crypto_box_seal(new TextEncoder().encode(value), Buffer.from(key, 'base64'));
  const res = await api(`/repos/${repo}/actions/secrets/${name}`, {
    method: 'PUT',
    body: JSON.stringify({ encrypted_value: Buffer.from(sealed).toString('base64'), key_id }),
  });
  if (!res.ok) throw new Error(`${name} ${res.status}: ${await res.text()}`);
  console.log(`  ✔ ${name}`);
}

const wanted = {
  TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN,
  SETUP_CODE: env.SETUP_CODE,
  // مفتاح تشفير الحالة — من غيره الداتابيز بتترجع فاضية
  STATE_KEY: env.STATE_KEY,
  // سيرفر تيليجرام المحلي (2 جيجا) — لو موجودين
  TELEGRAM_API_ID: env.TELEGRAM_API_ID,
  TELEGRAM_API_HASH: env.TELEGRAM_API_HASH,
};
for (const [k, v] of Object.entries(wanted)) {
  if (!v) { console.log(`  – ${k} مش موجود في data/.env، اتخطى`); continue; }
  await putSecret(k, v);
}

// القنوات المسموحة بتتقرا من vars في الـ workflow، مش من secrets.
async function putVariable(name, value) {
  const res = await api(`/repos/${repo}/actions/variables`, {
    method: 'POST',
    body: JSON.stringify({ name, value }),
  });
  if (res.status === 409) {
    const upd = await api(`/repos/${repo}/actions/variables/${name}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, value }),
    });
    if (!upd.ok) throw new Error(`${name} ${upd.status}: ${await upd.text()}`);
  } else if (!res.ok) {
    throw new Error(`${name} ${res.status}: ${await res.text()}`);
  }
  console.log(`  ✔ ${name} (variable)`);
}

if (env.ALLOWED_CHANNELS) await putVariable('ALLOWED_CHANNELS', env.ALLOWED_CHANNELS);
if (env.OWNER_IDS) await putVariable('OWNER_IDS', env.OWNER_IDS);

const enable = await api(`/repos/${repo}/actions/workflows/bot.yml/enable`, { method: 'PUT' });
console.log(enable.ok ? '  ✔ الـ workflow اتفعّل' : `  ⚠️ تفعيل الـ workflow: ${enable.status}`);

const run = await api(`/repos/${repo}/actions/workflows/bot.yml/dispatches`, {
  method: 'POST',
  body: JSON.stringify({ ref: 'main' }),
});
console.log(run.ok ? '  ✔ أول تشغيل اتبعت' : `  ⚠️ التشغيل: ${run.status} ${await run.text()}`);
