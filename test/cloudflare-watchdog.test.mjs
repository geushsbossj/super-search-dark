// الحارس الخارجي على Cloudflare: بيقفل العالق بس، وما بيبعتش لو فيه تشغيل
// مستني الدور بالفعل. الحالة اللي دفعت للتعديل (٢٢ ديسمبر): نبضة ميّتة، وتشغيل
// البوت عالق «in_progress»، وتشغيل موجّه مستني — البعثة كانت هتمسح المستني.
import { check } from '../cloudflare/watchdog.mjs';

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

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
