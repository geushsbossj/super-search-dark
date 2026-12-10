// قطعة موجودة على الريلز لكن التنزيل فشل مؤقتًا (429/403/5xx) لازم تفضل في
// المانيڤست. قبل كده كانت بتتشال زي القطعة المفقودة بالظبط.
import { githubReleaseStore } from '../runner/gha-corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const releases = [{ id: 11, tag_name: 'corpus-x' }];
const assets = [{ id: 900, name: 'seg-0135.enc', size: 100 }];

function fakeFetch(status) {
  return async (url) => {
    const u = String(url);
    if (u.includes('/releases?') || u.includes('/releases/tags/')) return { ok: true, status: 200, json: async () => releases[0] };
    if (u.includes('/releases/11/assets?')) return { ok: true, status: 200, json: async () => assets };
    if (u.includes('/releases/assets/900')) return { ok: status === 200, status, arrayBuffer: async () => Buffer.from('x') };
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}

const cfg = { repo: 'o/r', token: 't', api: 'https://api.github.com', uploadApi: 'https://uploads.github.com', log: () => {} };

// 1) فشل مؤقت: لازم transient ومش notFound
{
  const c = githubReleaseStore({ ...cfg, fetchImpl: fakeFetch(429) });
  let err = null;
  try { await c.download(900, 'seg-0135.enc'); } catch (e) { err = e; }
  ok('429 = خطأ مؤقت', err && err.transient === true, String(err?.message));
  ok('429 مش notFound', err && !err.notFound, String(err?.notFound));
}

// 2) مش موجودة خالص: notFound
{
  const c = githubReleaseStore({ ...cfg, fetchImpl: async (url) => {
    const u = String(url);
    if (u.includes('/releases?') || u.includes('/releases/tags/')) return { ok: true, status: 200, json: async () => releases[0] };
    if (u.includes('/releases/11/assets?')) return { ok: true, status: 200, json: async () => [] };
    if (u.includes('/releases/assets/900')) return { ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) };
    return { ok: false, status: 404, json: async () => ({}) };
  } });
  let err = null;
  try { await c.download(900, 'seg-0999.enc'); } catch (e) { err = e; }
  ok('مش موجودة = notFound', err && err.notFound === true, String(err?.message));
}

// 3) تنزيل سليم
{
  const c = githubReleaseStore({ ...cfg, fetchImpl: fakeFetch(200) });
  const buf = await c.download(900, 'seg-0135.enc');
  ok('تنزيل سليم بيرجّع البايتات', buf && buf.length === 1);
}

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
