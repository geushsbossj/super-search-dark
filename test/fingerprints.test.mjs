import { createFingerprintStore, FP_BLOCK } from '../runner/fingerprints.mjs';
import { createFilter, addToken, toBase64, fromBase64, mayContain } from '../src/core/fingerprint.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const assets = new Map();
const upload = async (name, buf) => { assets.set(name, buf); return { asset: name, bytes: buf.length }; };
const download = async (id, name) => {
  const key = assets.has(name) ? name : id;
  if (!assets.has(key)) { const e = new Error('not found'); e.notFound = true; throw e; }
  return assets.get(key);
};

const a = createFingerprintStore({ upload, download, log: () => {} });
const f1 = createFilter(); addToken(f1, 'بايثون');
a.set(3, toBase64(f1));
ok('اتسجل', a.has(3) && !a.has(4));
ok('رفع بلوك واحد', (await a.save()) === 1, String(assets.size));
ok('مفيش بلوكات زيادة', assets.size === 1, [...assets.keys()].join(','));

const b = createFingerprintStore({ upload, download, log: () => {} });
const loaded = await b.loadAll();
ok('تحميل البلوك', loaded.pieces === 1 && loaded.blocks === 1, JSON.stringify(loaded));
ok('الكلمة لسه موجودة بعد التحميل', mayContain(fromBase64(b.get(3)), 'بايثون'));

// بلوك تاني
b.set(FP_BLOCK + 5, toBase64(f1));
await b.save();
const c = createFingerprintStore({ upload, download, log: () => {} });
await c.loadAll();
ok('بلوكين', c.size() === 2, String(c.size()));

// بلوك ناقص = تحميل بيرجع اللي موجود من غير ما يقع
assets.delete('fp-0001.json.gz');
const d = createFingerprintStore({ upload, download, log: () => {} });
const r = await d.loadAll();
ok('بلوك ناقص مش بيوقف التحميل', r.pieces === 1, JSON.stringify(r));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
