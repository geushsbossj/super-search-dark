// العدّاد كان بيوصل صفر لكل ملف بيتضاف في الوضع اللي بيرفع القطع: القطعة
// بتتقفل وتتشال من segments قبل ما الحروف تتقاس، فالسؤال بيرجع صفر والرقم
// اللي المالك بيقراه كتقدّم ما بيتحركش. التست ده بيفشل على السلوك القديم.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-chars-bump-'));
const manifest = [];
const onManifest = async (m) => { manifest.length = 0; manifest.push(...m); };
// رفع حقيقي: القطعة بتترفع فبتتقفل وتتشال من الذاكرة (وده مربط الفرس).
const up = new Map();
const upload = async (name, buf) => { up.set(name, buf); return { asset: name, bytes: buf.length }; };

try {
  const dir = join(work, 'c');
  const corpus = createCorpus({ dir, upload, segMaxBytes: 4096, onManifest, manifest: [] });
  await corpus.load();
  // الكاش لازم يبقى متملّي، زي ما بيحصل في التشغيل بعد مقارنة الكوربس.
  await corpus.uidChars();
  await corpus.totals();

  const lines = Array.from({ length: 300 }, (_, i) => `سطر رقم ${i} فيه كلام كتير شوية`);
  const expected = lines.join('').length;
  const res = await corpus.add('file-a', lines.join('\n'));
  ok('الملف اتضاف', res && res.added === true, JSON.stringify(res));

  const c = corpus.counts();
  ok('الأرقام موجودة', Boolean(c), String(c));
  const total = c ? Number(c.totals.chars) || 0 : 0;
  ok('إجمالي الحروف مش صفر', total > 0, String(total));
  ok('إجمالي الحروف = حروف الملف', total === expected, `${total} ≠ ${expected}`);
  ok('حروف الملف نفسه مسجّلة', c && Number(c.uidChars['file-a']) === expected, c ? String(c.uidChars['file-a']) : '');

  // ملف تاني على نفس الكوربس: الإجمالي بيزيد بمقداره (مش بيتصفّر ولا بيثبت)
  const lines2 = Array.from({ length: 120 }, (_, i) => `كتاب تاني سطر ${i}`);
  const expected2 = lines2.join('').length;
  await corpus.add('file-b', lines2.join('\n'));
  const c2 = corpus.counts();
  const total2 = c2 ? Number(c2.totals.chars) || 0 : 0;
  ok('الإجمالي زاد بالملف التاني', total2 === expected + expected2, `${total2} ≠ ${expected + expected2}`);
  ok('وحروف الملف التاني مسجّلة', c2 && Number(c2.uidChars['file-b']) === expected2, c2 ? String(c2.uidChars['file-b']) : '');
  await corpus.close();
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
