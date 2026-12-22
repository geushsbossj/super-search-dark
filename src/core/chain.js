// ═══════════════════════════════════════════════════════════════════════
//  تشغيل اللي بعده: مش بنكتفي برد "اتقبل".
//
//  الدرس اللي اتدفع تمنه: الـ dispatch بيرجّع 204 وهو مش عامل حاجة،
//  والبوت يقعد واقف ساعات ومحدش يعرف. هنا بنقرا التشغيل نفسه من الـ API
//  ونتأكد إنه اتخلق فعلًا، وبنعيد المحاولة بفاصل بيزيد، وبعد آخر محاولة
//  بنرجّع فشل صريح عشان اللي فوق يقول للمالك.
// ═══════════════════════════════════════════════════════════════════════

const API = 'https://api.github.com';

// فيه تشغيل مستني الدور في نفس المجموعة؟ GitHub بيحتفظ بواحد مستني بس، وأي
// بعثة جديدة بتلغي المستني. من غير الحارس ده السلسلة كانت بتسبق الطابور كل
// مرة: التشغيل الموجّه (ext:) يقعد مستني، والسلسلة تبعت خليفته فتمسحه قبل ما
// يبدأ — يعني تشغيل مطلوب بالاسم ما اشتغلش أبدًا.
export function waitingRun(runs = [], selfId = 0) {
  const id = Number(selfId) || 0;
  const states = ['pending', 'queued', 'waiting'];
  return (runs || []).find((r) => states.includes(String(r?.status || '')) && Number(r?.id) !== id) || null;
}

/**
 * @returns {Promise<{ok:boolean, runId:number, attempts:number, url?:string, reason?:string, alreadyRunning?:boolean}>}
 */
export async function dispatchAndVerify({
  repo,
  token,
  workflow,
  body = {},
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  attempts = 3,
  verifyTries = 6,
  verifyDelayMs = 5000,
  backoffMs = 5000,
} = {}) {
  if (!repo || !token || !workflow) return { ok: false, runId: 0, attempts: 0, reason: 'ناقص repo أو token أو workflow' };

  const started = Date.now();
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'reven-archive-bot',
  };
  const runsUrl = `${API}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=10`;

  // تشغيل اتخلق بعد ما بدأنا؟ (بيغطي الرد الضايع: بعتنا، والرد ما وصلناش)
  const findNew = async () => {
    try {
      const res = await fetchImpl(runsUrl, { headers });
      if (!res.ok) return null;
      const j = await res.json();
      const list = Array.isArray(j?.workflow_runs) ? j.workflow_runs : [];
      return list.find((r) => Date.parse(r.created_at) >= started - 5000) || null;
    } catch {
      return null;
    }
  };

  let lastError = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const already = await findNew();
    if (already) {
      return { ok: true, runId: Number(already.id) || 0, attempts: attempt - 1, url: already.html_url || '', alreadyRunning: true };
    }
    let status = 0;
    try {
      const res = await fetchImpl(`${API}/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      status = Number(res.status) || 0;
      if (!res.ok) lastError = `HTTP ${status}`;
    } catch (err) {
      lastError = String(err?.message || err);
    }
    if (status >= 200 && status < 300) {
      for (let i = 0; i < verifyTries; i++) {
        await sleep(verifyDelayMs);
        const created = await findNew();
        if (created) return { ok: true, runId: Number(created.id) || 0, attempts: attempt, url: created.html_url || '' };
      }
      lastError = 'الطلب اتقبل بس مفيش تشغيل اتخلق';
    }
    if (attempt < attempts) await sleep(backoffMs * attempt);
  }
  return { ok: false, runId: 0, attempts, reason: lastError || 'فشل مش معروف' };
}
