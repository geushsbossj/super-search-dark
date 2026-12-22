// ═══════════════════════════════════════════════════════════════════════
//  حارس خارجي على Cloudflare Workers — مجاني، وبيصحى كل دقيقة.
//
//  ليه؟ لأن cron بتاع GitHub مش مضمون: بيقع أحيانًا أو بيتأخر نص ساعة.
//  الحارس ده مش بيعتمد عليه خالص.
//
//  إزاي بيعرف إن البوت ميت؟ البوت بيكتب ملف صغير على فرع state فيه رقم
//  واحد: وقت آخر نبضة (heartbeat.txt). مفيش أي بيانات من ملفاته فيه.
//  لو الرقم قديم، وفيه مفيش تشغيل شغال، بيبعت تشغيل واحد وبيتأكد إنه اتخلق.
//
//  الأسرار المطلوبة: GH_TOKEN (توكن fine-grained: Actions = Read and write).
//  اختياري: TELEGRAM_BOT_TOKEN + OWNER_ID عشان يقولك لو مش قادر يشغّله.
// ═══════════════════════════════════════════════════════════════════════

const API = 'https://api.github.com';
const DEFAULT_REPO = 'geushsbossj/super-search-dark';
const WORKFLOW = 'bot.yml';
const REF = 'main';

const nowSec = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headers(env) {
  return {
    authorization: `Bearer ${env.GH_TOKEN}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'reven-watchdog-worker',
  };
}

async function gh(env, path, init = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}${path}`, {
    method: init.method || 'GET',
    headers: headers(env),
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 مفيش جسم */ }
  return { ok: res.ok, status: Number(res.status) || 0, json };
}

/** عمر النبضة بالثواني، أو null لو مفيش ملف */
export async function heartbeatAge(repo, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`https://raw.githubusercontent.com/${repo}/state/heartbeat.txt`, {
      headers: { 'cache-control': 'no-cache' },
    });
    if (!res.ok) return null;
    const ts = Number(String(await res.text()).trim());
    return Number.isFinite(ts) && ts > 0 ? nowSec() - ts : null;
  } catch {
    return null;
  }
}

async function listRuns(env, repo, fetchImpl) {
  const r = await gh(env, `/repos/${repo}/actions/workflows/${WORKFLOW}/runs?per_page=10`, {}, fetchImpl);
  return r.ok && Array.isArray(r.json?.workflow_runs) ? r.json.workflow_runs : [];
}

async function alert(env, text, fetchImpl = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.OWNER_ID) return false;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.OWNER_ID, text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * الفحص الكامل. بيرجّع تقرير JSON عشان تقدر تشوفه في المتصفح أو في اللوج.
 */
export async function check(env = {}, {
  fetchImpl = fetch,
  sleepImpl = sleep,
  repo = env.GH_REPO || DEFAULT_REPO,
  dryRun = false,
  verifyTries = 6,
  verifyDelayMs = 5000,
} = {}) {
  const stale = Number(env.STALE_SECONDS || 300);
  const out = { at: new Date().toISOString(), repo, stale_seconds: stale };

  const age = await heartbeatAge(repo, fetchImpl);
  out.heartbeat_age = age;
  // النبضة مش مقروءة = مش عارفين إذا كان حي ولا ميّت. مانعملش حاجة: إرسال
  // تشغيل على الشك بيقفل تشغيل شغال وبيضيّع شغله.
  if (age === null) {
    out.action = 'unknown';
    return out;
  }
  if (age < stale) {
    out.action = 'alive';
    return out;
  }

  const runs = await listRuns(env, repo, fetchImpl);
  // ⚠️ المستنّي مش عالق. «queued» معناها تشغيل مستني الدور (زي التشغيل الموجّه
  // اللي بيتطلب بالاسم)، وقفله بيضيّع الشغل المطلوب بدل ما يصلّح حاجة.
  // العالق هو اللي حالته in_progress ونبضته ميّتة — النبضة بتيجي من مؤقت
  // مستقل جوه البوت، فلو وقفت يبقى اللوب نفسه مات.
  const running = runs.filter((r) => r.status === 'in_progress');
  const queued = runs.filter((r) => ['queued', 'pending', 'waiting'].includes(String(r.status)));
  out.runs_checked = runs.length;
  out.running = running.map((r) => r.id);
  out.queued = queued.map((r) => r.id);
  // ⚠️ التشغيل الجديد بيقعد دقايق قبل ما يكتب أول نبضة (تحميل الفهارس)، فنفس
  // اللحظة اللي الحارس بيدوّر فيها على نبضة حديثة هي اللي بيقفل فيها التشغيل
  // اللي لسه بيقلع — ويفضل يقتل كل تشغيل جديد يبعته بنفسه. فمهلة بداية:
  // التشغيل اللي عمره أقل من كذا دقيقة مش عالق، هو لسه بيقلع.
  const graceMs = Math.max(0, Number(env.STARTUP_GRACE_MINUTES || 12)) * 60000;
  const ageOf = (r) => {
    const t = Date.parse(r.created_at || '');
    return Number.isFinite(t) ? Date.now() - t : Number.POSITIVE_INFINITY;
  };
  const starting = running.filter((r) => ageOf(r) < graceMs);
  const wedgedRuns = running.filter((r) => ageOf(r) >= graceMs);
  if (!wedgedRuns.length && starting.length) {
    out.action = 'starting';
    out.starting = starting.map((r) => r.id);
    return out;
  }
  const busy = wedgedRuns[0] || null;
  if (busy) {
    out.action = 'busy';
    out.run_id = busy.id;
    // ⚠️ السبب الحقيقي إن الحارس ما اشتغلش ولا مرة: البوت لما بيعلّق، التشغيل
    // بيفضل "شغال" للأبد. فالحارس كان بيشوف تشغيل شغال وبيخرج، والبوت واقف
    // ساعات. النبضة بتيجي من مؤقت مستقل جوه البوت، فنبضة قديمة معناها إن
    // اللوب نفسه ميت — يعني التشغيل ده لازم يتقفل ويتفتح واحد جديد.
    if (dryRun) {
      out.action = 'would_cancel_and_dispatch';
      return out;
    }
    const c = await gh(env, `/repos/${repo}/actions/runs/${busy.id}/cancel`, { method: 'POST' }, fetchImpl);
    out.cancelled_status = c.status;
    await sleepImpl(8000);
  }
  // فيه تشغيل مستني الدور بالفعل؟ مانبعتش: البعثة الجديدة بتلغي المستني
  // (GitHub بيحتفظ بواحد في المجموعة)، والمستني هو اللي بيكمّل السلسلة.
  if (queued.length) {
    out.action = busy ? 'cancelled_kept_queued' : 'queued_already';
    return out;
  }
  if (dryRun) {
    out.action = 'would_dispatch';
    return out;
  }

  const newest = Number(runs[0]?.id) || 0;
  const d = await gh(env, `/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, { method: 'POST', body: { ref: REF } }, fetchImpl);
  out.dispatch_status = d.status;
  if (!d.ok) {
    out.action = 'dispatch_failed';
    await alert(env, 'الحارس الخارجي مش قادر يشغّل البوت. محتاج تشغّله بنفسك مرة واحدة من صفحة Actions.', fetchImpl);
    return out;
  }
  for (let i = 0; i < verifyTries; i++) {
    await sleepImpl(verifyDelayMs);
    const after = await listRuns(env, repo, fetchImpl);
    const created = after.find((r) => Number(r.id) > newest);
    if (created) {
      out.action = 'dispatched';
      out.run_id = created.id;
      out.url = created.html_url || '';
      return out;
    }
  }
  out.action = 'dispatched_unverified';
  await alert(env, 'الحارس الخارجي بعت تشغيل بس مش شايفه في القائمة. اتأكد إن البوت رجع.', fetchImpl);
  return out;
}

/**
 * فحص التوكن: قراءة بس، من غير أي تصرف. بيضرب نقطة واحدة على GitHub
 * (قايمة آخر التشغيلات) ويرجّع الحالة والعدد والصلاحيات اللي GitHub بيقولها.
 * 200 = الحارس مسلّح. 401/403 = التوكن ميّت أو ناقص الصلاحية.
 * سبب وجوده: فحص «alive» مابيلمسش GitHub خالص، فمابيثبتش حاجة عن التوكن.
 */
export async function tokenCheck(env = {}, { fetchImpl = fetch, repo = env.GH_REPO || DEFAULT_REPO } = {}) {
  const out = { at: new Date().toISOString(), repo, has_token: Boolean(env.GH_TOKEN) };
  if (!env.GH_TOKEN) {
    out.ok = false;
    out.status = 0;
    out.why = 'GH_TOKEN مش متسجّل على الوركر';
    return out;
  }
  try {
    const res = await fetchImpl(`${API}/repos/${repo}/actions/runs?per_page=5`, { headers: headers(env) });
    out.status = Number(res.status) || 0;
    out.ok = Boolean(res.ok);
    const h = res.headers;
    out.scopes = h && typeof h.get === 'function' ? h.get('x-oauth-scopes') : null;
    out.accepted_permissions = h && typeof h.get === 'function' ? h.get('x-accepted-github-permissions') : null;
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    const list = Array.isArray(j?.workflow_runs) ? j.workflow_runs : null;
    out.count = list ? list.length : null;
    out.ids = list ? list.map((r) => Number(r.id)).slice(0, 5) : null;
    if (!res.ok) out.message = String(j?.message || '').slice(0, 200);
    // ── مسبار الصلاحية للكتابة: قفل تشغيل خلص خلاص ──
    // GitHub بيرد 409 («مش ممكن يتقفل لأنه مش شغال») لو التوكن عنده actions
    // write، و403 لو مالوش. الإلغاء على تشغيل منتهي ما بيغيّرش أي حالة، فالفحص
    // ده بيقيس الصلاحية من غير أي أثر. مش بنخمّن: لو مفيش تشغيل منتهي في
    // القايمة بنقول كده.
    const done = list ? list.find((r) => String(r.status) === 'completed') : null;
    if (!list) {
      out.write_probe = { skipped: 'القايمة مش متاحة — مفيش فحص كتابة' };
    } else if (!done) {
      out.write_probe = { skipped: 'مفيش تشغيل منتهي في القايمة' };
    } else {
      try {
        const c = await fetchImpl(`${API}/repos/${repo}/actions/runs/${done.id}/cancel`, { method: 'POST', headers: headers(env) });
        let cj = null;
        try { cj = await c.json(); } catch { cj = null; }
        out.write_probe = {
          run_id: Number(done.id),
          status: Number(c.status) || 0,
          message: String(cj?.message || '').slice(0, 200),
          note: '409 = عنده كتابة · 403 = ممنوع',
        };
      } catch (err) {
        out.write_probe = { run_id: Number(done.id), status: 0, message: String(err?.message || err).slice(0, 200) };
      }
    }
  } catch (err) {
    out.ok = false;
    out.status = 0;
    out.why = String(err?.message || err).slice(0, 200);
  }
  return out;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(check(env).then((r) => console.log(JSON.stringify(r))));
  },
  // فتح رابط الـ Worker في المتصفح = فحص بدون تشغيل (dry run)
  async fetch(request, env) {
    const url = new URL(request.url);
    // ?token=1 = فحص التوكن (قراءة بس، من غير أي تصرف)
    if (url.searchParams.get('token') === '1') {
      const t = await tokenCheck(env);
      return new Response(JSON.stringify(t, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    }
    const dryRun = url.searchParams.get('run') !== '1';
    const r = await check(env, { dryRun });
    return new Response(JSON.stringify(r, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  },
};
