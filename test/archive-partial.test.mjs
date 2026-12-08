// 7z بيرجّع خطأ لما ملف واحد جوه الأرشيف ما ينفعش (اسم طويل) وبيسيب الباقي.
// لازم نستخدم اللي طلع، مش نرمي الأرشيف كله.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractArchiveAtPath } from '../extractor/archive.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-partial-'));
const zip = join(work, 'bad.zip');
try {
  execFileSync('python3', ['-c', `
import zipfile
z = zipfile.ZipFile(${JSON.stringify(zip)}, 'w')
z.writestr('notes.txt', 'hello from notes\\nsecond line\\n')
z.writestr('b' * 300 + '.bin', b'x' * 100)
z.close()
`]);
  const r = extractArchiveAtPath({ path: zip, ext: 'zip' });
  ok('الأرشيف ما اترماش كله', r.text.includes('hello from notes'), JSON.stringify(r).slice(0, 200));
  ok('الملف الشغال اتقرا', r.files.some((f) => String(f.name).includes('notes.txt')), JSON.stringify(r.files));
  ok('الخطأ متسجل كملاحظة مش كفشل', r.files.some((f) => f.status === 'partial'), JSON.stringify(r.files));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
