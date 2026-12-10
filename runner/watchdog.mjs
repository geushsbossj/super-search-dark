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
import { pickHeartbeat, isStale } from './heartbeat-signal.mjs';

// نبضة البوت كل دقيقتين، فالحد 4 دقايق = نبضتين ضايعين. الحارس بيفحص كل 7 دقايق.
// 10 دقايق: ملف واحد كبير بياخد أكتر من 4 دقايق في البناء أو التنزيل،
// والحارس كان بيقفل تشغيل سليم بسبب كده.
const STALE_SECONDS = Number(process.env.STALE_SECONDS || 600);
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

// النبضة بقت بتتقرا من الاتنين: الداتابيز (وقت الحفظ) وملف النبضة الصغير
// اللي البوت بيكتبه لوحده لو الحفظ اتأخر. الأحدث هو الصح.
async function readHeartbeatFile() {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${repo}/state/heartbeat.txt?t=${now()}`);
    if (!r.ok) return 0;
    return Number(String(await r.text()).trim()) || 0;
  } catch { return 0; }
}

async function readSettings() {
  const fileHeartbeat = await readHeartbeatFile();
  if (!stateKey) {
    // من غير مفتاح مش بنقدر نقرا الداتابيز — بنكمل بنبضة الملف بس، أحسن من
    // ما الحارس يبقى أعمى.
    return { heartbeat: fileHeartbeat, floodUntil: 0 };
  }
  const raw = await fetchText(`https://raw.githubusercontent.com/${repo}/state/reven.db.enc`);
  const key = Buffer.from(stateKey.trim(), 'base64');
  const db = new DatabaseSync('/tmp/watchdog.db');
  writeFileSync('/tmp/watchdog.db', decryptBuffer(raw, key));
  const get = (k) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    return row ? String(row.value) : '';
  };
  return {
    heartbeat: pickHeartbeat(Number(get('heartbeat')) || 0, fileHeartbeat),
    floodUntil: Number(get('flood_until')) || 0,
  };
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

// البوت ممكن يكون حي ونبضته جديدة وبرضه مش بيرد: تيليجرام بيحظره (429)
// فبيبطل يسحب، والتحديثات تتكدس. pending_update_count هو الدليل الوحيد
// اللي بيبان من بره.
async function botQueue() {
  if (!botToken) return { pending: null, err: 'مفيش توكن' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, { method: 'POST' });
    const j = await r.json();
    if (!j.ok) return { pending: null, err: j.description || 'getWebhookInfo فشل' };
    return { pending: Number(j.result.pending_update_count) || 0, err: j.result.last_error_message || '' };
  } catch (err) {
    return { pending: null, err: err.message };
  }
}

async function api(path) {
  const r = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'reven-watchdog' },
  });
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}

// فيه تشغيل بوت شغال فعلاً؟ النبضة لوحدها مش كفاية: عملية ميتة بتسيب
// نبضة قديمة، واللي بيسحب ممكن يكون قافل من غير ما يكتب.
async function liveBotRuns() {
  const j = await api('/actions/runs?per_page=40');
  return (j.workflow_runs || []).filter((r) => r.name === 'bot' && (r.status === 'in_progress' || r.status === 'queued'));
}

// آخر انهيار سجّله البوت بنفسه (die.json على فرع state)
async function lastDeath() {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${repo}/state/die.json?t=${now()}`);
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.why ? `${j.at || '؟'} — ${String(j.why).slice(0, 300)}` : null;
  } catch {
    return null;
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

  // الحظر (flood_until) مش سبب نسكت بسببه. البوت الميت سايب
  // flood_until في المستقبل وراه، والتشغيل الجديد بيقراها ويستنى بنفسه،
  // فالسكوت هنا كان بيخلي البوت ميت لساعات من غير ما حد يعرف.
  if (s.floodUntil && s.floodUntil > now()) {
    say(`في حظر لحد ${new Date(s.floodUntil * 1000).toISOString()} — بس ده مش سبب نسكت لو النبضة قديمة`);
  }

  const death = await lastDeath();
  if (death) say(`آخر انهيار سجّله البوت: ${death}`);

  const q = await botQueue();
  if (q.pending !== null) {
    say(`تحديثات مستنية على تيليجرام: ${q.pending}${q.err ? ` · آخر خطأ: ${q.err}` : ''}`);
  }

  let runs = [];
  try { runs = await liveBotRuns(); } catch (err) { say(`مش قادر أسأل عن التشغيلات: ${err.message}`); }

  if (!isStale(now(), s.heartbeat, STALE_SECONDS)) {
    say('البوت حي (النبضة جديدة)');
    if (q.pending !== null && q.pending > 0) {
      // حي بس مش بيسحب: ده مش موت، فمش بنبعت تشغيل تاني (الاتنين هيتخانقوا
      // على نفس التحديثات). بنقوله في اللوج عشان السبب يبان.
      say(`⚠️ البوت حي بس مش بيسحب — ${q.pending} تحديث مستني. مش هبعت تشغيل تاني عشان مايبقاش فيه ساحبين.`);
    }
    return;
  }

  const me = await botAlive();
  say(`التوكن: ${me.ok ? 'شغال' : 'مش شغال'} ${me.why}`);
  if (runs.length) {
    // ⚠️ كان هنا "استنى" وبس، فالتشغيل العالق (شغال على الورق وميت فعلاً)
    // كان بيفضل قايم للأبد والحارس بيخرج كل مرة من غيره ما يعمل حاجة.
    // النبضة بتتكتب من مؤقت مستقل جوه البوت، فنبضة قديمة معناها اللوب ميت.
    say(`النبضة قديمة وفيه ${runs.length} تشغيل لسه قايم (${runs.map((r) => r.id).join(',')}) — بقفله وببعت واحد جديد`);
    for (const r of runs) {
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${r.id}/cancel`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'reven-watchdog' },
        });
        say(`قفلت التشغيل ${r.id}: ${res.status}`);
      } catch (err) { say(`مش قادر أقفل ${r.id}: ${err.message}`); }
    }
    await new Promise((r) => setTimeout(r, 8000));
  }
  await dispatchBot(me.ok ? `نبضة قديمة ${Math.round(age)} ثانية ومفيش تشغيل قايم` : 'التوكن مش شغال');
}

await main();
