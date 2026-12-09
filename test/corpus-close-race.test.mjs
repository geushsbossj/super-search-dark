// حفظ الحالة بيقفل قطعة الكوربس، وإضافة ملف ممكن تكون لسه بتكتب فيها.
// زمان ده كان بيرجّع "database is not open" والنص كله بيضيع. الإضافة دلوقتي
// بتكمّل على قطعة جديدة بدل ما تضيع.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-race-'));
const store = new Map();
const upload = async (name, buf) => { store.set(name, Buffer.from(buf)); return { asset: name, bytes: buf.length }; };
const download = async (name) => { if (!store.has(name)) throw new Error('مش موجود'); return store.get(name); };

// أكتر من دفعة واحدة (الدفعة 5000 سطر) عشان الإضافة تسيب النَفَس في النص
const lines = [];
for (let i = 1; i <= 30000; i += 1) lines.push(`line ${i} has an ordinary word inside it`);
const text = lines.join('\n');

const c = createCorpus({
  dir: join(work, 'run'),
  upload,
  download,
  segMaxBytes: 1024 * 1024 * 1024,
  onManifest: async () => {},
});
await c.load();

// الإضافة تبدأ، والقفل يحصل وهي بين الدفعات
const adding = c.add('uid-race', text);
await c.close();
let r = null;
let err = '';
try { r = await adding; } catch (e) { err = String(e?.message || e); }
ok('الإضافة خلصت بعد ما القطعة اتقفلت', Boolean(r) && r.added === true, err || JSON.stringify(r));
ok('كل السطور اتسجلت', Boolean(r) && r.lines === 30000, JSON.stringify(r));
const found = c.search(['ordinary']);
ok('النص اللي اتضاف بعد القفل بيتلاقى في البحث', Array.isArray(found) && found.length >= 1, JSON.stringify(found));

await c.close();
console.log(`  ${pass} pass · ${fail} fail`);
if (fail) process.exitCode = 1;
