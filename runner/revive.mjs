// ═══════════════════════════════════════════════════════════════════════
//  حارس تاني (revive): بيقوّم البوت لو مات، بشرط واحد واضح:
//  **نبضة قديمة أكتر من ٢٥ دقيقة، ومفيش تشغيل بوت شغال**.
//
//  ليه ملف تاني غير watchdog.mjs؟ الحارس القديم بيعتمد على STATE_KEY عشان
//  يقرا الداتابيز؛ ده بيقرا ملف النبضة بس (رقم واحد على فرع state). لو
//  المفتاح مش موجود أو الداتابيز ما اتقرتش، القديم بيقف. ده مش بيقف.
//
//  الأرقام اللي بنى عليها: cron بتاع GitHub مش مضمون — الحارس القديم
//  (كل ٥ دقايق) اشتغل مرتين بس في ١٩ ساعة (07:00 و22:43)، والبوت قعد ميت
//  ٣١ دقيقة في ١٤ ديسمبر والتشغيل العالق فضل "in_progress" لحد ما حد قفله.
//  فالملف ده مش بديل للحارس الخارجي على Cloudflare — ده طبقة تانية فوقه،
//  بنفس مجموعة concurrency عشان الاتنين ما يشتغلوش مع بعض.
//
//  كل قرار بيتطبع بسطر: النبضة عمرها كام، فيه تشغيل ولا لأ، واتعمل إيه.
// ═══════════════════════════════════════════════════════════════════════
const API = 'https://api.github.com';
const repo = process.env.GITHUB_REPOSITORY || 'geushsbossj/super-search-dark';
const token = process.env.GITHUB_TOKEN || '';
const STALE_SECONDS = Number(process.env.STALE_SECONDS || 40 * 60);

const now = () => Math.floor(Date.now() / 1000);
const say = (...a) => console.log(new Date().toISOString(), ...a);

// إنذار للمالك لما الحارس يتصرّف فعلًا (مش كل دورة).
async function alarm(text) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '');
  if (!token) return;
  const ids = String(process.env.OWNER_IDS || '').split(/[,\s]+/).filter(Boolean);
  for (const id of ids) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: id, text: String(text).slice(0, 3500) }),
      });
      if (r.ok) { say(`إنذار اتبعت لـ ${id}`); return; }
    } catch { /* جرّب اللي بعده */ }
  }
  say('الإنذار ما اتبعتش');
}

// القرار كله في دالة واحدة نقية عشان يتست من غير شبكة.
// الحالة اللي دفعت للتعديل: نبضة عمرها 31 دقيقة، وتشغيل البوت نفسه لسه
// «شغال» في الـAPI، والقفل اترفض/ما وصلش للـrunner. الحارس القديم كان بيقفل
// ثم يستسلم لو التشغيل لسه ظاهر — يعني بوت ميّت ومحدش بيرجّعه.
export function revivePlan({ age = null, staleSeconds = 1500, runs = [], botRunId = null, cancelled = false } = {}) {
  if (age === null) return 'skip-unknown';
  if (Number(age) < Number(staleSeconds)) return 'alive';
  const mine = (runs || []).filter((r) => !botRunId || String(r.id) === String(botRunId));
  if (!mine.length) return 'dispatch';
  // اتقفل ولسه ظاهر: الـrunner مش بيرد على القفل. بنبعت برضه — التشغيل الجديد
  // بيستنى في المجموعة وبيبدأ أول ما GitHub يشيل العالق.
  if (cancelled) return 'dispatch-anyway';
  return 'cancel';
}

function headers() {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'reven-revive',
  };
}

/** عمر النبضة بالثواني، أو null لو مش قادر أقراها. */
async function heartbeatAge() {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${repo}/state/heartbeat.txt?t=${now()}`, {
      headers: { 'cache-control': 'no-cache' },
    });
    if (!r.ok) return null;
    const ts = Number(String(await r.text()).trim());
    if (!Number.isFinite(ts) || ts <= 0) return null;
    return now() - ts;
  } catch {
    return null;
  }
}

async function botRuns() {
  const r = await fetch(`${API}/repos/${repo}/actions/runs?per_page=40`, { headers: headers() });
  if (!r.ok) return null; // مش عارفين = ما نعملش حاجة
  const j = await r.json().catch(() => null);
  const list = Array.isArray(j?.workflow_runs) ? j.workflow_runs : null;
  if (!list) return null;
  return list.filter((x) => x.name === 'bot' && (x.status === 'in_progress' || x.status === 'queued'));
}

async function cancelRun(id) {
  try {
    const r = await fetch(`${API}/repos/${repo}/actions/runs/${id}/cancel`, { method: 'POST', headers: headers() });
    say(`قفل التشغيل ${id}: ${r.status}`);
    return r.ok;
  } catch (err) {
    say(`مش قادر أقفل ${id}: ${err.message}`);
    return false;
  }
}

async function dispatch() {
  try {
    const r = await fetch(`${API}/repos/${repo}/actions/workflows/bot.yml/dispatches`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ ref: 'main' }),
    });
    say(`إرسال تشغيل: ${r.status}`);
    return r.ok;
  } catch (err) {
    say(`فشل الإرسال: ${err.message}`);
    return false;
  }
}

async function main() {
  if (!token) { say('مفيش توكن — مش هعمل حاجة'); return; }

  const age = await heartbeatAge();
  if (age === null) {
    say('النبضة مش مقروءة — حالة مش مؤكدة، مش هعمل حاجة');
    return;
  }
  say(`النبضة عمرها ${age} ثانية (الحد ${STALE_SECONDS})`);
  if (age < STALE_SECONDS) {
    say('البوت حي — مفيش حاجة تتعمل');
    return;
  }

  let runs = await botRuns();
  if (runs === null) {
    say('مش قادر أسأل عن التشغيلات — حالة مش مؤكدة، مش هبعت حاجة');
    return;
  }
  say(`فيه ${runs.length} تشغيل بوت شغال: ${runs.map((r) => `${r.id}(${r.status})`).join(',') || 'مفيش'}`);

  // تشغيل "شغال" ونبضته قديمة = عملية ميتة والـjob عالق. بنقفله الأول،
  // وبعدها بنشوف الشرط تاني — مفيش إرسال وفيه تشغيل قايم.
  if (runs.length) {
    // نقفل بس التشغيل اللي البوت سجّله بنفسه — مش أي تشغيل تاني (تشخيص).
    let botRunId = null;
    try {
      const rr = await fetch(`https://raw.githubusercontent.com/${repo}/state/botrun.txt?t=${Date.now()}`);
      if (rr.ok) { const id = String(await rr.text()).trim().split(/\s+/)[0]; if (/^\d+$/.test(id)) botRunId = id; }
    } catch { /* مش قاتل */ }
    for (const r of runs) {
      if (!botRunId || String(r.id) !== botRunId) { say(`مش هقفل ${r.id} — مش التشغيل اللي البوت سجّله`); continue; }
      await cancelRun(r.id);
    }
    await new Promise((res) => setTimeout(res, 12000));
    runs = await botRuns();
    if (runs === null) { say('مش قادر أتأكد بعد القفل — مش هبعت'); return; }
    say(`بعد القفل: ${runs.length} تشغيل لسه قايم`);
    // النبضة بتتقري تاني: لو البوت رجع حي بين القفل والقراية دي، مانبعتش حاجة.
    const ageAfter = await heartbeatAge();
    const plan = revivePlan({ age: ageAfter, staleSeconds: STALE_SECONDS, runs, botRunId, cancelled: true });
    say(`القرار بعد القفل: ${plan} (النبضة ${ageAfter === null ? 'مش مقروءة' : `${ageAfter} ثانية`})`);
    if (plan === 'alive') { say('البوت رجع حي — مفيش إرسال'); return; }
    if (plan === 'skip-unknown') { say('حالة مش مؤكدة — مش هبعت'); return; }
    if (plan === 'dispatch-anyway') {
      say('التشغيل العالق لسه ظاهر بعد القفل — هبعت تشغيل جديد، بيستنى وبيبدأ أول ما يتشال');
    }
  }

  const ok = await dispatch();
  if (!ok) return;
  // تأكيد إن التشغيل اتخلق فعلًا (الـ204 مش دليل)
  for (let i = 0; i < 6; i += 1) {
    await new Promise((res) => setTimeout(res, 5000));
    const after = await botRuns();
    if (after && after.length) {
      say(`التشغيل اتخلق: ${after.map((r) => r.id).join(',')}`);
      await alarm('البوت كان واقف ورجّعته لوحدي دلوقتي. لو لسه مش بيرد، قولّي.');
      return;
    }
  }
  say('الإرسال اتقبل بس مفيش تشغيل ظهر — محتاج عين بشر');
}

await main();
