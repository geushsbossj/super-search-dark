// الرفع لازم يتأكد إن البايتات اتخزنت، مش يثق في رد 201.
//
// اللي حصل فعلاً: ٢٣ قطعة (٤.١ جيجا) اتسجلوا في المانيڤست بحجمهم وبايتاتهم
// مش موجودة على الريلز. البوت بيسأل عنهم كل لفة وبياخد «مش موجود»، ولأن
// المانيڤست شايفهم موجودين، الكتب اللي جواهم خرجت من البحث للأبد.
import { githubReleaseStore } from '../runner/gha-corpus.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

function fakeGithub({ states = [] } = {}) {
  let nextId = 100;
  const stored = new Map(); // name -> { id, bytes, state }
  const calls = { uploads: 0, deletes: 0 };
  let stateIdx = 0;
  const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    let m;
    if (u.hostname === 'uploads.github.com') {
      const name = u.searchParams.get('name');
      calls.uploads += 1;
      const st = states[Math.min(stateIdx, states.length - 1)] || 'uploaded';
      stateIdx += 1;
      const id = nextId++;
      stored.set(name, { id: String(id), bytes: opts.body.length, state: st });
      return json({ id, size: opts.body.length, state: st }, 201);
    }
    if ((m = u.pathname.match(/\/releases\/tags\/([^/]+)$/))) return json({ id: 10, tag_name: decodeURIComponent(m[1]) });
    if ((m = u.pathname.match(/\/releases\/assets\/(\d+)$/))) {
      if (method === 'DELETE') {
        calls.deletes += 1;
        for (const [n, a] of stored) if (a.id === m[1]) stored.delete(n);
        return json({}, 204);
      }
      const hit = [...stored.values()].find((a) => a.id === m[1]);
      if (!hit) return json({ message: 'Not Found' }, 404);
      return json({ id: Number(hit.id), size: hit.bytes, state: hit.state });
    }
    if ((m = u.pathname.match(/\/releases\/(\d+)\/assets$/))) {
      const page = Number(u.searchParams.get('page') || 1);
      if (page > 1) return json([]);
      return json([...stored.entries()].map(([name, a]) => ({ id: Number(a.id), name, size: a.bytes, state: a.state })));
    }
    return json({ message: 'Not Found' }, 404);
  }
  return { fetchImpl, calls, stored };
}

// ١) الرد 201 بحالة starter: لازم يتشال ويتعاد، ومايتسجلش على إنه محفوظ
{
  const gh = fakeGithub({ states: ['starter', 'uploaded'] });
  const store = githubReleaseStore({ repo: 'o/r', token: 't', fetchImpl: gh.fetchImpl, log: () => {} });
  const out = await store.upload('seg-0001.enc', Buffer.from('hello world'));
  check('رفع تاني بعد starter ونجح', out && out.bytes === 11, JSON.stringify(out));
  check('اتشال الأصل الفاضي', gh.calls.deletes === 1, String(gh.calls.deletes));
  check('مرفوع مرتين (الفاضي + الصح)', gh.calls.uploads === 2, String(gh.calls.uploads));
}

// ٢) كل المحاولات starter: لازم يفشل بصراحة، مش يسجّل قطعة وهمية
{
  const gh = fakeGithub({ states: ['starter'] });
  const store = githubReleaseStore({ repo: 'o/r', token: 't', fetchImpl: gh.fetchImpl, log: () => {} });
  let err = '';
  try { await store.upload('seg-0002.enc', Buffer.from('x')); } catch (e) { err = String(e?.message || e); }
  check('فشل صريح لما الأصل ما بيتخزنش', /فشل/.test(err), err);
}

// ٣) الأصل اللي حالته starter مايتحسبش «مرفوع قبل كده»
{
  const gh = fakeGithub({ states: ['uploaded'] });
  const store = githubReleaseStore({ repo: 'o/r', token: 't', fetchImpl: gh.fetchImpl, log: () => {} });
  gh.stored.set('seg-0003.enc', { id: '999', bytes: 5, state: 'starter' });
  const out = await store.upload('seg-0003.enc', Buffer.from('abcde'));
  check('رفع جديد رغم وجود اسم فاضي', gh.calls.uploads === 1 && out.bytes === 5, JSON.stringify({ uploads: gh.calls.uploads, out }));
}

// ٤) الرفع العادي (uploaded) مايعملش حذف ولا إعادة
{
  const gh = fakeGithub({ states: ['uploaded'] });
  const store = githubReleaseStore({ repo: 'o/r', token: 't', fetchImpl: gh.fetchImpl, log: () => {} });
  const out = await store.upload('seg-0004.enc', Buffer.from('abcdef'));
  check('رفع نضيف: مرة واحدة ومن غير حذف', gh.calls.uploads === 1 && gh.calls.deletes === 0 && out.bytes === 6, JSON.stringify(gh.calls));
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
