// ═══════════════════════════════════════════════════════════════════════
//  الحارس: بيتأكد إن البوت حي، ولو مش حي بيقوّمه بنفسه.
//  بيشتغل من workflow تاني، في مجموعة concurrency لوحدها، عشان موت البوت
//  ما يقتلش الحارس معاه.
//
//  إشارة الحياة الحقيقية: settings.heartbeat — البوت بيكتبها كل دقيقتين
//  وبيحفظها على فرع state. مفيش تخمين.
// ═══════════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { decryptBuffer } from './state-crypto.mjs';

// نبضة البوت كل دقيقتين، فالحد 4 دقايق = نبضتين ضايعين. الحارس بيفحص كل 7 دقايق.
const STALE_SECONDS = Number(process.env.STALE_SECONDS || 240); // 4 دقايق
const repo = process.env.GITHUB_REPOSITORY || '';
const token = process.env.GITHUB_TOKEN || '';
const stateKey = process.env.STATE_KEY || '';
const botToken = process.env.TELEGRAM_BOT_TOKEN || '';

const now = () => Math.floor(Date.now() / 1000);
const say = (...a) => console.log(new Date().toISOString(), ...a);

async function fetchText(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'reven-watchdog' } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function readSettings() {
  if (!stateKey) throw new Error('مفيش STATE_KEY — مش قادر أقرأ الحالة');
  const raw = await fetchText(`https://raw.githubusercontent.com/${repo}/state/reven.db.enc`);
  const key = Buffer.from(stateKey.trim(), 'base64');
  const db = new DatabaseSync('/tmp/watchdog.db');
  writeFileSync('/tmp/watchdog.db', decryptBuffer(raw, key));
  const get = (k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    return row ? String(row.value) : '';
  };
  return { heartbeat: Number(get('heartbeat')) || 0, floodUntil: Number(get('flood_until')) || 0 };
}

async function botAlive() {
  if (!botToken) return { ok: false, why: 'مفيش توكن' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/getMe`, { method: 'POST' });
    const j = await r.json();
    return { ok: Boolean(j.ok), why: j.description || '' };
  } catch (err) {
    return { ok: false, why: err.message };
  }
}

async function dispatchBot(why) {
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/bot.yml/dispatches`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'reven-watchdog',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  say(res.ok ? `اتبعت تشغيل جديد (${why})` : `فشل الإرسال (${res.status}) — ${why}`);
  return res.ok;
}

async function main() {
  let s;
  try {
    s = await readSettings();
  } catch (err) {
    say(`مش قادر أقرأ الحالة: ${err.message} — مش هبعت حاجة`);
    return;
  }
  const age = s.heartbeat ? now() - s.heartbeat : Infinity;
  say(`نبضة عمرها ${Number.isFinite(age) ? age : '؟'} ثانية · flood_until ${s.floodUntil || 0}`);

  // ملاحظة: الحظر (flood_until) مش سبب نسكت بسببه. البوت الميت سايب
  // flood_until في المستقبل وراه، والتشغيل الجديد بيقراها ويستنى بنفسه،
  // فالسكوت هنا كان بيخلي البوت ميت لساعات من غير ما حد يعرف.
  if (s.floodUntil && s.floodUntil > now()) {
    say(`في حظر لحد ${new Date(s.floodUntil * 1000).toISOString()} — بس ده مش سبب نسكت لو النبضة قديمة`);
  }
  if (age < STALE_SECONDS) {
    say('البوت حي');
    return;
  }
  const me = await botAlive();
  say(`التوكن: ${me.ok ? 'شغال' : 'مش شغال'} ${me.why}`);
  await dispatchBot(me.ok ? `نبضة قديمة ${Math.round(age)} ثانية` : 'التوكن مش شغال');
}

await main();
