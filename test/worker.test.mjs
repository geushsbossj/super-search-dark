import { check, heartbeatAge } from '../cloudflare/watchdog.mjs';

let pass = 0, fail = 0;
const ok2 = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const ENV = { GH_TOKEN: 't', GH_REPO: 'o/r', STALE_SECONDS: '300' };
const sleepImpl = async () => {};
const nowSec = () => Math.floor(Date.now() / 1000);

function fake({ hbAge = 10, runs = [], dispatchStatus = 204, runAfter = 1, hbMissing = false, telegram = false } = {}) {
  const calls = { dispatch: 0, runs: 0, telegram: 0 };
  let okPosts = 0;
  const fetchImpl = async (url, init = {}) => {
    if (url.includes('raw.githubusercontent.com')) {
      if (hbMissing) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, status: 200, text: async () => String(nowSec() - hbAge) };
    }
    if (url.includes('/sendMessage')) { calls.telegram += 1; return { ok: telegram, status: telegram ? 200 : 500, json: async () => ({}) }; }
    if (url.includes('/dispatches')) {
      calls.dispatch += 1;
      const good = dispatchStatus >= 200 && dispatchStatus < 300;
      if (good) okPosts += 1;
      return { ok: good, status: dispatchStatus, json: async () => ({}) };
    }
    calls.runs += 1;
    const list = [...runs];
    if (okPosts > 0 && calls.runs >= runAfter) {
      list.push({ id: 777, status: 'queued', created_at: new Date().toISOString(), html_url: 'https://x/run/777' });
    }
    return { ok: true, status: 200, json: async () => ({ workflow_runs: list }) };
  };
  return { fetchImpl, calls };
}

const a = fake({ hbAge: 10 });
const r1 = await check(ENV, { fetchImpl: a.fetchImpl, sleepImpl });
ok2('نبضة جديدة = البوت حي ومفيش تشغيل', r1.action === 'alive' && a.calls.dispatch === 0, JSON.stringify(r1));

const b = fake({ hbAge: 900, runs: [{ id: 5, status: 'in_progress' }] });
const r2 = await check(ENV, { fetchImpl: b.fetchImpl, sleepImpl });
ok2('نبضة قديمة بس فيه تشغيل شغال = مفيش تدخّل', r2.action === 'busy' && r2.run_id === 5 && b.calls.dispatch === 0, JSON.stringify(r2));

const c = fake({ hbAge: 900 });
const r3 = await check(ENV, { fetchImpl: c.fetchImpl, sleepImpl });
ok2('البوت ميت = بيشغّله ويتأكد', r3.action === 'dispatched' && r3.run_id === 777, JSON.stringify(r3));
ok2('وبيبعت أمر تشغيل واحد بس', c.calls.dispatch === 1, String(c.calls.dispatch));

const d = fake({ hbAge: 900, dispatchStatus: 403 });
const r4 = await check(ENV, { fetchImpl: d.fetchImpl, sleepImpl });
ok2('فشل الإرسال بيتبلّغ', r4.action === 'dispatch_failed' && r4.dispatch_status === 403, JSON.stringify(r4));

const e = fake({ hbAge: 900, dispatchStatus: 403, telegram: true });
const r5 = await check({ ...ENV, TELEGRAM_BOT_TOKEN: 'x', OWNER_ID: '1' }, { fetchImpl: e.fetchImpl, sleepImpl });
ok2('وبيقول للمالك لو فيه توكن تيليجرام', e.calls.telegram === 1 && r5.action === 'dispatch_failed', JSON.stringify(e.calls));

const f = fake({ hbAge: 900, runAfter: 999 });
const r6 = await check(ENV, { fetchImpl: f.fetchImpl, sleepImpl, verifyTries: 2 });
ok2('اتبعت بس مش شايفه = مش بيقول نجح', r6.action === 'dispatched_unverified', JSON.stringify(r6));

const g = fake({ hbMissing: true });
const r7 = await check(ENV, { fetchImpl: g.fetchImpl, sleepImpl });
ok2('ملف النبضة مش موجود = بيتعامل معاه كبوت واقف', r7.action === 'dispatched' && r7.heartbeat_age === null, JSON.stringify(r7));

const h = fake({ hbAge: 900 });
const r8 = await check(ENV, { fetchImpl: h.fetchImpl, sleepImpl, dryRun: true });
ok2('التجربة من المتصفح مش بتبعت تشغيل', r8.action === 'would_dispatch' && h.calls.dispatch === 0, JSON.stringify(r8));

const age = await heartbeatAge('o/r', fake({ hbAge: 42 }).fetchImpl);
ok2('عمر النبضة بيتقاس صح', age >= 42 && age <= 44, String(age));

console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
