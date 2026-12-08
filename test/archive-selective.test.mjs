// القراية الانتقائية: بنفكّ الملفات النصية بس، بأسماء صريحة (-i!)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractArchiveAtPath } from '../extractor/archive.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-sel-'));
const zip = join(work, 'mix.zip');
try {
  execFileSync('python3', ['-c', `
import zipfile
z = zipfile.ZipFile(${JSON.stringify(zip)}, 'w')
z.writestr('readme.txt', 'alpha beta gamma\\nsecond line of text\\n')
z.writestr('data.csv', 'a,b,c\\n1,2,3\\n')
z.writestr('video.mp4', b'\\x00' * 5000)
z.close()
`]);
  const r = extractArchiveAtPath({ path: zip, ext: 'zip', selective: true });
  ok('النص اتقرا', r.text.includes('alpha beta gamma') && r.text.includes('a,b,c'), JSON.stringify(r).slice(0, 160));
  ok('الملف الكبير مش مستخرج', !r.text.includes('\\x00'), 'binary leaked');
  ok('الملفين النصيين اتقروا', r.files.filter((f) => f.status === 'done').length === 2, JSON.stringify(r.files));
  // أرشيف فيه ملفات نصية أكتر من السقف: الرقم اللي في اللوج لازم يساوي
  // عدد الملفات اللي اتقرت فعلاً، وإلا بنقول للمالك حاجة مش صحيحة
  const many = join(work, 'many.zip');
  execFileSync('python3', ['-c', `
import zipfile
z = zipfile.ZipFile(${JSON.stringify(many)}, 'w')
for i in range(100):
    z.writestr('n%03d.txt' % i, 'line %d\\n' % i)
z.close()
`]);
  const m = extractArchiveAtPath({ path: many, ext: 'zip', selective: true });
  const claimed = Number((m.method.match(/· (\d+)\/(\d+)/) || [0, 0])[1]);
  const read = m.files.filter((f) => f.status === 'done').length;
  ok('رقم اللوج = عدد الملفات المقروءة', claimed === read && claimed > 0, `log=${claimed} read=${read}`);
  ok('سقف الملفات محترم', read <= 200, String(read));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('\nالنتيجة: ' + pass + ' نجح، ' + fail + ' فشل');
process.exit(fail ? 1 : 0);
