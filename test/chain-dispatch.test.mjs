import { dispatchAndVerify } from '../src/core/chain.js';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const sleep = async () => {};

function fake({ posts = [], runAfter = 1, status = 204, runsBefore = [], listOk = true }) {
  let postCount = 0;
  let okPosts = 0;
  let listCount = 0;
  const fetchImpl = async (url, init = {}) => {
    if (init.method === 'POST') {
      postCount += 1;
      const s = Array.isArray(status) ? status[Math.min(postCount - 1, status.length - 1)] : status;
      if (s >= 200 && s < 300) okPosts += 1;
      return { ok: s >= 200 && s < 300, status: s, json: async () => ({}) };
    }
    listCount += 1;
    if (!listOk) return { ok: false, status: 500, json: async () => ({}) };
    const runs = [];
    if (listCount === 1 && runsBefore.length) runs.push(...runsBefore);
    if (okPosts > 0 && listCount >= runAfter) {
      runs.push({ id: 4242, created_at: new Date().toISOString(), html_url: 'https://x/run/4242' });
    }
    return { ok: true, status: 200, json: async () => ({ workflow_runs: runs }) };
  };
  return { fetchImpl, counts: () => ({ postCount, listCount }) };
}

const base = { repo: 'o/r', token: 't', workflow: 'bot.yml', sleep };

const a = fake({ runAfter: 2 });
const r1 = await dispatchAndVerify({ ...base, fetchImpl: a.fetchImpl });
check('اتشغّل واتأكدنا منه', r1.ok === true && r1.runId === 4242, JSON.stringify(r1));
check('الرابط رجع مع التشغيل', r1.url === 'https://x/run/4242', r1.url);

const b = fake({ status: 403 });
const r2 = await dispatchAndVerify({ ...base, fetchImpl: b.fetchImpl });
check('رفض من الـ API = فشل صريح', r2.ok === false && /HTTP 403/.test(r2.reason), JSON.stringify(r2));
check('جرّب 3 مرات قبل ما يستسلم', b.counts().postCount === 3, JSON.stringify(b.counts()));

const c = fake({ runAfter: 999 });
const r3 = await dispatchAndVerify({ ...base, fetchImpl: c.fetchImpl, verifyTries: 2 });
check('اتقبل ومفيش تشغيل = فشل مش نجاح', r3.ok === false && /مفيش تشغيل/.test(r3.reason), JSON.stringify(r3));

const d = fake({ status: [500, 204], runAfter: 2 });
const r4 = await dispatchAndVerify({ ...base, fetchImpl: d.fetchImpl });
check('محاولة فاشلة وبعدها نجحت', r4.ok === true && r4.attempts === 2, JSON.stringify(r4));

const e = fake({ runsBefore: [{ id: 99, created_at: new Date().toISOString(), html_url: 'https://x/run/99' }] });
const r5 = await dispatchAndVerify({ ...base, fetchImpl: e.fetchImpl });
check('لو فيه تشغيل موجود مش بنبعت واحد تاني', r5.ok === true && r5.alreadyRunning === true && e.counts().postCount === 0, JSON.stringify(r5));

const f = fake({});
const r6 = await dispatchAndVerify({ ...base, fetchImpl: f.fetchImpl, token: '' });
check('مفيش توكن = فشل فوري', r6.ok === false && r6.attempts === 0, JSON.stringify(r6));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
