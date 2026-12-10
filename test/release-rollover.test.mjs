// سقف الريلز: الفهرس بيكبر أكتر من 1000 قطعة، فلازم يكتب على أكتر من ريلز
// والمانيڤست يلاقي القطعة في أي ريلز. المطلوب إثباته:
//  1) الريلز لما يمتلي بنفتح اللي بعده، ومفيش قطعة بتضيع ولا بتتكرر.
//  2) كل قطعة بتتقري تاني من أي ريلز، والأرقام المحسوبة من الريلز = عدّ من الأول.
//  3) المانيڤست اللي فيه id قديم بيلاقي القطعة بالاسم.
//  4) القطعة اللي مش موجودة خالص بترمي خطأ باسمها، مش بتتخطى في صمت.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';
import { githubReleaseStore } from '../runner/gha-corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

// ── جيت‌هاب مزيّف بسقف زي الحقيقي ──
function fakeGithub({ cap = 5 } = {}) {
  let nextId = 1000;
  const releases = new Map(); // tag -> { id, assets: Map(name -> {id, bytes}) }
  const byId = new Map(); // assetId -> Buffer
  const calls = { uploads: 0, rollovers: 0 };
  const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = (opts.method || 'GET').toUpperCase();
    let m;
    if (u.hostname === 'uploads.github.com') {
      m = u.pathname.match(/\/releases\/(\d+)\/assets/);
      const rel = [...releases.values()].find((r) => String(r.id) === m[1]);
      const name = u.searchParams.get('name');
      if (rel.assets.has(name)) return json({ message: 'Validation Failed', errors: [{ code: 'already_exists' }] }, 422);
      if (rel.assets.size >= cap) return json({ message: 'Validation Failed' }, 422);
      const id = nextId++;
      rel.assets.set(name, { id: String(id), bytes: opts.body.length });
      byId.set(String(id), Buffer.from(opts.body));
      calls.uploads += 1;
      return json({ id, size: opts.body.length }, 201);
    }
    if ((m = u.pathname.match(/\/releases\/tags\/([^/]+)$/))) {
      const tag = decodeURIComponent(m[1]);
      const rel = releases.get(tag);
      return rel ? json({ id: rel.id, tag_name: tag }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = u.pathname.match(/\/releases\/(\d+)\/assets$/))) {
      const rel = [...releases.values()].find((r) => String(r.id) === m[1]);
      const page = Number(u.searchParams.get('page') || 1);
      const all = [...rel.assets.entries()].map(([name, a]) => ({ id: Number(a.id), name, size: a.bytes }));
      const slice = page === 1 ? all : [];
      return json(slice);
    }
    if ((m = u.pathname.match(/\/releases\/assets\/(\d+)$/))) {
      const buf = byId.get(m[1]);
      if (!buf) return json({ message: 'Not Found' }, 404);
      return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), json: async () => ({}), text: async () => '' };
    }
    if (u.pathname.endsWith('/releases') && method === 'POST') {
      const body = JSON.parse(opts.body);
      const id = nextId++;
      releases.set(body.tag_name, { id, assets: new Map() });
      calls.rollovers += 1;
      return json({ id, tag_name: body.tag_name }, 201);
    }
    return json({ message: `unhandled ${method} ${u.pathname}` }, 500);
  }
  return { fetchImpl, releases, byId, calls };
}

const work = mkdtempSync(join(tmpdir(), 'reven-roll-'));
try {
  // ── 1) الرفع بيعدّي السقف ──
  const gh = fakeGithub({ cap: 5 });
  const store = githubReleaseStore({ repo: 'o/r', token: 't', tag: 'corpus-1', fetchImpl: gh.fetchImpl, maxAssetsPerRelease: 5, log: () => {} });
  const made = [];
  for (let i = 1; i <= 12; i += 1) {
    const buf = Buffer.from(`piece-${i}-`.repeat(50));
    const r = await store.upload(`seg-${String(i).padStart(4, '0')}.enc`, buf);
    made.push({ name: `seg-${String(i).padStart(4, '0')}.enc`, ...r, buf });
  }
  ok('12 قطعة اترفعوا', made.length === 12 && made.every((x) => x.asset));
  ok('الكتابة عدّت أكتر من ريلز', gh.releases.size >= 3, `ريلز: ${gh.releases.size}`);
  ok('مفيش ريلز عدّى السقف', [...gh.releases.values()].every((r) => r.assets.size <= 5), [...gh.releases.values()].map((r) => r.assets.size).join(','));
  const listed = await store.list();
  ok('القايمة فيها كل القطع مرة واحدة', listed.length === 12 && new Set(listed.map((a) => a.name)).size === 12, String(listed.length));
  ok('القايمة بتقول كل قطعة في أي ريلز', listed.every((a) => a.release), '');
  let allBack = true;
  for (const p of made) {
    const back = await store.download(p.asset, p.name);
    if (!back.equals(p.buf)) allBack = false;
  }
  ok('كل قطعة رجعت بنفس بايتاتها', allBack);

  // ── 2) رفع نفس الاسم تاني ما بيعملش نسخة ──
  const before = gh.calls.uploads;
  const again = await store.upload(made[0].name, made[0].buf);
  ok('الاسم المكرر رجّع نفس القطعة', again.asset === made[0].asset, `${again.asset} vs ${made[0].asset}`);
  ok('الاسم المكرر ما زوّدش قطعة', gh.calls.uploads === before, `${gh.calls.uploads} vs ${before}`);

  // ── 3) id قديم في المانيڤست: بيلاقي القطعة بالاسم ──
  const stale = await store.download('999999', made[7].name);
  ok('id قديم + اسم: القطعة اتلقت', stale.equals(made[7].buf));

  // ── 4) قطعة مش موجودة خالص: خطأ باسمها ──
  let msg = '';
  try { await store.download('999999', 'seg-9999.enc'); } catch (err) { msg = String(err.message || err); }
  ok('قطعة مش موجودة بترمي خطأ باسمها', msg.includes('seg-9999.enc'), msg);

  // ── 5) كوربس حقيقي فوق الريلز: نفس الأرقام بعد إعادة التحميل ──
  const dir = join(work, 'c');
  const manifest = [];
  const onManifest = async (m) => { manifest.length = 0; manifest.push(...m); };
  const gh2 = fakeGithub({ cap: 2 });
  const store2 = githubReleaseStore({ repo: 'o/r', token: 't', tag: 'corpus-2', fetchImpl: gh2.fetchImpl, maxAssetsPerRelease: 2, log: () => {} });
  const body = (tag, n) => Array.from({ length: n }, (_, i) => `${tag} سطر ${i} فيه كلام`).join('\n');
  const corpus = createCorpus({ dir, segMaxBytes: 2048, upload: store2.upload, download: store2.download, onManifest, manifest: [], log: () => {} });
  for (let k = 0; k < 6; k += 1) await corpus.add(`file-${k}`, body(`ف${k}`, 80));
  const tot = await corpus.totals();
  const chars = Object.fromEntries([...(await corpus.uidChars())].sort());
  const segs = corpus._segments.length;
  await corpus.close();
  ok('القطع اتكتبت على أكتر من ريلز', gh2.releases.size >= 2, `ريلز: ${gh2.releases.size} · قطع: ${segs}`);
  const dir2 = join(work, 'c2');
  const fresh = createCorpus({ dir: dir2, upload: store2.upload, download: store2.download, manifest: manifest.slice(), log: () => {} });
  const loaded = await fresh.load();
  ok('كل القطع اتحمّلت من الريلز', loaded.loaded === segs && loaded.failed === 0, JSON.stringify(loaded));
  const tot2 = await fresh.totals();
  const chars2 = Object.fromEntries([...(await fresh.uidChars())].sort());
  ok('الأرقام بعد إعادة التحميل = عدّ من الأول', JSON.stringify(tot) === JSON.stringify(tot2), `${JSON.stringify(tot)} vs ${JSON.stringify(tot2)}`);
  ok('حروف كل ملف زي ما هي', JSON.stringify(chars) === JSON.stringify(chars2));
  await fresh.close();
} catch (err) {
  fail += 1;
  console.log(`  FAIL  استثناء: ${String((err && err.stack) || err).split('\n').slice(0, 5).join(' | ')}`);
} finally {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* مش مهم */ }
}

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
