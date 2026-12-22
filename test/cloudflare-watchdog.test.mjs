// الحارس الخارجي على Cloudflare: بيقفل العالق بس، وما بيبعتش لو فيه تشغيل
// مستني الدور بالفعل. الحالة اللي دفعت للتعديل (٢٢ ديسمبر): نبضة ميّتة، وتشغيل
// البوت عالق «in_progress»، وتشغيل موجّه مستني — البعثة كانت هتمسح المستني.
import { check, tokenCheck } from '../cloudflare/watchdog.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const nowSec = () => Math.floor(Date.now() / 1000);

// fetch مزيّف: النبضة، وقايمة التشغيلات، والقفل، والإرسال
function fakeFetch({ hbAge = 60, runs = [], onCancel = null, onDispatch = null } = {}) {
  const calls = { cancel: [], dispatch: 0 };
  const impl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('heartbeat.txt')) {
      return { ok: true, status: 200, text: async () => String(nowSec() - hbAge), json: async () => ({}) };
    }
    if (u.includes('/actions/workflows/') && u.includes('/runs')) {
      return { ok: true, status: 200, json: async () => ({ workflow_runs: runs }) };
    }
    if (u.includes('/cancel')) {
      const id = Number(u.match(/runs\/(\d+)\/cancel/)?.[1] || 0);
      calls.cancel.push(id);
      if (onCancel) onCancel(id);
      return { ok: true, status: 202, json: async () => ({}) };
    }
    if (u.includes('/dispatches')) {
      calls.dispatch += 1;
      if (onDispatch) onDispatch();
      return { ok: true, status: 204, json: async () => ({}) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { impl, calls };
}

const env = { GH_TOKEN: 'x', GH_REPO: 'o/r', STALE_SECONDS: '1500' };
const sleepImpl = async () => {};

// ١) نبضة جديدة = سايب
{
  const f = fakeFetch({ hbAge: 40, runs: [{ id: 1, status: 'in_progress' }] });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl });
  ok('نبضة جديدة = مفيش أي حاجة', r.action === 'alive' && f.calls.cancel.length === 0 && f.calls.dispatch === 0, JSON.stringify(r));
}

// ٢) الحالة الحقيقية: عالق + مستني
{
  const runs = [{ id: 50998573324, status: 'in_progress' }, { id: 51008617041, status: 'queued' }];
  const f = fakeFetch({ hbAge: 1861, runs, onCancel: (id) => { const i = runs.findIndex((x) => x.id === id); if (i >= 0) runs.splice(i, 1); } });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl });
  ok('بيقفل العالق', f.calls.cancel.includes(50998573324), JSON.stringify(f.calls));
  ok('وما بيقفلش المستني', !f.calls.cancel.includes(51008617041), JSON.stringify(f.calls));
  ok('وما بيبعتش تشغيل جديد بياخد مكانه', f.calls.dispatch === 0, JSON.stringify(f.calls));
  ok('وبيقول إنه ساب المستني', r.action === 'cancelled_kept_queued', JSON.stringify(r));
}

// ٣) عالق لوحده = يقفله ويبعت
{
  const runs = [{ id: 7, status: 'in_progress' }];
  const f = fakeFetch({ hbAge: 1861, runs, onCancel: () => { runs.length = 0; }, onDispatch: () => runs.push({ id: 99, status: 'queued' }) });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl, verifyTries: 2, verifyDelayMs: 0 });
  ok('بيقفل العالق', f.calls.cancel.includes(7), JSON.stringify(f.calls));
  ok('وبيبعت واحد جديد', f.calls.dispatch === 1, JSON.stringify(f.calls));
  ok('وبيتأكد إنه اتخلق', r.action === 'dispatched' && Number(r.run_id) === 99, JSON.stringify(r));
}

// ٤) مفيش تشغيل خالص + نبضة ميّتة = يبعت
{
  const runs = [];
  const f = fakeFetch({ hbAge: 1861, runs, onDispatch: () => runs.push({ id: 55, status: 'queued' }) });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl, verifyTries: 2, verifyDelayMs: 0 });
  ok('مفيش تشغيل = يبعت', f.calls.dispatch === 1 && r.action === 'dispatched', JSON.stringify(r));
}

// ٥) مستني لوحده (مفيش عالق) = مايبعتش ومايقفلش
{
  const f = fakeFetch({ hbAge: 1861, runs: [{ id: 3, status: 'queued' }] });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl });
  ok('مستني لوحده: مفيش قفل ومفيش إرسال', f.calls.cancel.length === 0 && f.calls.dispatch === 0, JSON.stringify(f.calls));
  ok('وبيقول إنه مستني', r.action === 'queued_already', JSON.stringify(r));
}

// ٦) النبضة مش مقروءة = مايعملش حاجة
{
  const f = { impl: async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) }), calls: { cancel: [], dispatch: 0 } };
  const r = await check(env, { fetchImpl: f.impl, sleepImpl });
  ok('نبضة مش مقروءة = مفيش تصرف', r.action === 'unknown' && f.calls.dispatch === 0 && f.calls.cancel.length === 0, JSON.stringify(r));
}

// ٧) تشغيل لسه بيقلع (عمره دقيقتين) ونبضة قديمة من تشغيل مات قبله:
// مايتقفلش، ومايتشالش — هو لسه ما كتبش أول نبضة.
{
  const created = new Date(Date.now() - 2 * 60000).toISOString();
  const f = fakeFetch({ hbAge: 1800, runs: [{ id: 500, status: 'in_progress', created_at: created }] });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl });
  ok('تشغيل بيقلع مايتقفلش', f.calls.cancel.length === 0 && f.calls.dispatch === 0, JSON.stringify(f.calls));
  ok('وبيقول إنه لسه بيقلع', r.action === 'starting', JSON.stringify(r));
}

// ٨) نفس الحالة بس عمره ٤٠ دقيقة = عالق فعلًا
{
  const created = new Date(Date.now() - 40 * 60000).toISOString();
  const runs = [{ id: 501, status: 'in_progress', created_at: created }];
  const f = fakeFetch({ hbAge: 1800, runs, onCancel: () => { runs.length = 0; }, onDispatch: () => runs.push({ id: 502, status: 'queued', created_at: new Date().toISOString() }) });
  const r = await check(env, { fetchImpl: f.impl, sleepImpl, verifyTries: 2, verifyDelayMs: 0 });
  ok('العمر الكبير = عالق بيتقفل', f.calls.cancel.includes(501), JSON.stringify(f.calls));
}

// ── فحص التوكن: قراءة بس ──
{
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), auth: init.headers && init.headers.authorization, method: init.method || 'GET' });
    if (String(url).includes('/cancel')) {
      return { ok: false, status: 409, headers: { get: () => null }, json: async () => ({ message: 'Cannot cancel a completed run' }) };
    }
    return {
      ok: true, status: 200,
      headers: { get: (k) => ({ 'x-accepted-github-permissions': 'actions=write' }[String(k).toLowerCase()] ?? null) },
      json: async () => ({ workflow_runs: [{ id: 11, status: 'completed' }, { id: 12, status: 'in_progress' }, { id: 13, status: 'queued' }] }),
    };
  };
  const t = await tokenCheck({ GH_TOKEN: 'x', GH_REPO: 'o/r' }, { fetchImpl: impl });
  ok('التوكن شغال: 200', t.ok === true && t.status === 200, JSON.stringify(t));
  ok('بيرجّع عدد التشغيلات', t.count === 3, JSON.stringify(t));
  ok('وبيرجّع الصلاحيات اللي GitHub قالها', t.accepted_permissions === 'actions=write', JSON.stringify(t));
  ok('أول نداء قراءة', /\/actions\/runs\?per_page=5$/.test(calls[0].url), JSON.stringify(calls));
  ok('وبيبعت التوكن في الهيدر', String(calls[0].auth || '').startsWith('Bearer '), String(calls[0].auth || '').slice(0, 12));
  // مسبار الكتابة: بيقفل تشغيل منتهي (409) — من غير أي أثر
  ok('مسبار الكتابة بيروح لتشغيل منتهي', calls.some((c) => /runs\/11\/cancel$/.test(c.url)), JSON.stringify(calls.map((c) => c.url)));
  ok('مش بيروح لتشغيل شغال أو مستني', !calls.some((c) => /runs\/(12|13)\/cancel$/.test(c.url)), JSON.stringify(calls.map((c) => c.url)));
  ok('المسبار POST', calls.some((c) => /\/cancel$/.test(c.url) && c.method === 'POST'), JSON.stringify(calls));
  ok('409 = عنده كتابة', t.write_probe && t.write_probe.status === 409, JSON.stringify(t.write_probe));
  ok('وبيرجّع رسالة GitHub', /Cannot cancel/.test(String(t.write_probe && t.write_probe.message)), JSON.stringify(t.write_probe));
}

// مفيش تشغيل منتهي: بيقول كده وما بيبعتش مسبار
{
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push(String(url));
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ workflow_runs: [{ id: 21, status: 'in_progress' }] }) };
  };
  const t = await tokenCheck({ GH_TOKEN: 'x', GH_REPO: 'o/r' }, { fetchImpl: impl });
  ok('مفيش منتهي = مفيش مسبار', !calls.some((u) => /cancel$/.test(u)), JSON.stringify(calls));
  ok('وبيقول إنه اتخطى', Boolean(t.write_probe && t.write_probe.skipped), JSON.stringify(t.write_probe));
}

// توكن ميّت أو ناقص صلاحية
{
  const impl = async () => ({ ok: false, status: 401, headers: { get: () => null }, json: async () => ({ message: 'Bad credentials' }) });
  const t = await tokenCheck({ GH_TOKEN: 'x', GH_REPO: 'o/r' }, { fetchImpl: impl });
  ok('401 = مش شغال', t.ok === false && t.status === 401, JSON.stringify(t));
  ok('وبيقول السبب', /Bad credentials/.test(String(t.message)), JSON.stringify(t));
}

// مفيش توكن أصلًا
{
  const t = await tokenCheck({ GH_REPO: 'o/r' }, { fetchImpl: async () => { throw new Error('ماكانش المفروض يتنادى'); } });
  ok('من غير توكن: مفيش نداء', t.ok === false && t.has_token === false, JSON.stringify(t));
}

// الشبكة وقعت
{
  const t = await tokenCheck({ GH_TOKEN: 'x', GH_REPO: 'o/r' }, { fetchImpl: async () => { throw new Error('network down'); } });
  ok('الشبكة وقعت: بيقول كده', t.ok === false && /network down/.test(String(t.why)), JSON.stringify(t));
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
