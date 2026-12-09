// رفع القطعة لو فشل بخطأ عابر (408 من GitHub) لازم يتعاد، مش يضيّع نص الملف.
// قبل كده كانت محاولة واحدة بس: أي 408 كان بيرجّع الملف كله للطابور.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-corpus-retry-'));
const store = new Map();
const download = async (name) => { if (!store.has(name)) throw new Error('مش موجود'); return store.get(name); };

try {
  // ── 408 مرة واحدة وبعدها نجاح ──
  let calls = 0;
  const flaky = async (name, buf) => {
    calls += 1;
    if (calls === 1) throw new Error('رفع seg-0001.enc فشل: 408 {"message":"Upload body timed out due to inactivity"}');
    store.set(name, Buffer.from(buf));
    return { asset: name, bytes: buf.length };
  };
  const c1 = createCorpus({ dir: join(work, 'run1'), upload: flaky, download, onManifest: async () => {} });
  await c1.load();
  await c1.add('uid-one', 'alpha line\nbeta line');
  const meta = await c1.close();
  ok('القطعة اترفعت بعد إعادة المحاولة', Boolean(meta && meta.asset && store.has(meta.asset)), JSON.stringify(meta));
  ok('اتصل بـ GitHub أكتر من مرة', calls >= 2, String(calls));

  // ── فشل دائم: ما بيعتبرهوش محفوظ ──
  const alwaysFails = async () => { throw new Error('رفع seg-0002.enc فشل: 500 server error'); };
  const c2 = createCorpus({ dir: join(work, 'run2'), upload: alwaysFails, download, onManifest: async () => {} });
  await c2.load();
  await c2.add('uid-two', 'gamma line');
  await c2.add('uid-three', 'delta line\nepsilon line');
  let threw = false;
  try { await c2.close(); } catch { threw = true; }
  ok('فشل الرفع الدائم بيرجع خطأ صريح', threw, String(threw));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
