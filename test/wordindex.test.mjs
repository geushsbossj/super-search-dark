import { createWordIndexStore, wordsOf, WI_MIN_COUNT } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const assets = new Map();
const upload = async (name, buf) => { assets.set(name, buf); return { asset: name }; };
const download = async (id, name) => { if (!assets.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return assets.get(name); };
const list = async () => [...assets.keys()].map((name) => ({ name, asset: name }));

const s1 = createWordIndexStore({ upload, download, list });
ok('كلمات النص', wordsOf('كتاب بايثون 2024 بايثون').size === 3);
s1.addPiece(3, wordsOf('كتاب بايثون'));
s1.addPiece(4, wordsOf('بايثون شبكات'));
await s1.save();
ok('اترفع', assets.size === 1, [...assets.keys()].join(','));

const s2 = createWordIndexStore({ upload, download, list });
const r = await s2.loadAll();
ok('اتحمّل', r.pieces === 2 && r.words === 3, JSON.stringify(r));
ok('بايثون في القطعتين', [...(s2.piecesFor('بايثون') || [])].sort().join(',') === '3,4');
ok('كتاب في ٣ بس', [...(s2.piecesFor('كتاب') || [])].join(',') === '3');
ok('كلمة مش موجودة', s2.piecesFor('زززز') === null);

// نفس البلوك تاني: نسخة جديدة والتحميل بياخد الأحدث
s2.addPiece(5, wordsOf('بايثون'));
await s2.save();
const s3 = createWordIndexStore({ upload, download, list });
await s3.loadAll();
ok('القطعة الجديدة اتضافت', [...(s3.piecesFor('بايثون') || [])].sort().join(',') === '3,4,5');
ok('عدد القطع', s3.size() === 3, String(s3.size()));
ok('WI_MIN_COUNT', WI_MIN_COUNT === 2);

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
