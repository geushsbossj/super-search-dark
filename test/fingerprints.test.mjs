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
assets.delete([...assets.keys()].find((k) => k.includes('-0001-0')) || 'fp-0001-0.json.gz');
const d = createFingerprintStore({ upload, download, log: () => {} });
const r = await d.loadAll();
ok('بلوك ناقص مش بيوقف التحميل', r.pieces === 1, JSON.stringify(r));

// بلوكات مش متسلسلة: بلوك ٢٢ موجود وباقي الأرقام لأ. لازم يتلاقى.
const assets2 = new Map();
const up2 = async (name, buf) => { assets2.set(name, buf); return { asset: name }; };
const down2 = async (id, name) => { if (!assets2.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return assets2.get(name); };
const list2 = async () => [...assets2.keys()].map((name) => ({ name }));
const e1 = createFingerprintStore({ upload: up2, download: down2, list: list2 });
e1.set(2254, toBase64(f1));
await e1.save();
const e2 = createFingerprintStore({ upload: up2, download: down2, list: list2 });
const r2 = await e2.loadAll();
ok('بلوك ٢٢ لوحده بيتلاقى', r2.pieces === 1 && e2.has(2254), JSON.stringify(r2));

// نفس البلوك بيتحفظ تاني: لازم النسخة الجديدة تتحفظ وتتقرا، مش تترفض.
const assets3 = new Map();
const up3 = async (name, buf) => { assets3.set(name, buf); return { asset: name }; };
const down3 = async (id, name) => { if (!assets3.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return assets3.get(name); };
const list3 = async () => [...assets3.keys()].map((name) => ({ name }));
const g1 = createFingerprintStore({ upload: up3, download: down3, list: list3 });
g1.set(7, toBase64(f1));
await g1.save();
const g2 = createFingerprintStore({ upload: up3, download: down3, list: list3 });
await g2.loadAll();
ok('النسخة الأولى وصلت', g2.has(7));
const f2 = createFilter(); addToken(f2, 'شبكات');
g2.set(8, toBase64(f2));
const upCount = await g2.save();
ok('حفظ تاني لنفس البلوك', upCount === 1 && assets3.size === 2, `${upCount} · ${[...assets3.keys()].join(',')}`);
const g3 = createFingerprintStore({ upload: up3, download: down3, list: list3 });
const r3 = await g3.loadAll();
ok('القطعتين موجودين بعد التحميل', g3.has(7) && g3.has(8), JSON.stringify(r3));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
