// الحفظ على فرع الحالة: لازم يشتغل أثناء التشغيل (كل 15 دقيقة) مش في الآخر بس.
// الاختبار بيستخدم مستودع محلي بدل GitHub، فما بيلمسش نت ولا توكن.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const BASE = '/tmp/state-save-test';
rmSync(BASE, { recursive: true, force: true });
mkdirSync(BASE, { recursive: true });
const ORIGIN = join(BASE, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', ORIGIN]);

process.env.STATE_REMOTE = ORIGIN;
process.env.STATE_DIR = join(BASE, 'state');
process.env.STATE_BRANCH = 'state';

const { saveState } = await import('../runner/gha.mjs');

// داتابيز وهمية + لوج
const dbPath = join(BASE, 'reven.db');
writeFileSync(dbPath, 'db-bytes-1');
const logPath = '/tmp/reven-run.log';
writeFileSync(logPath, 'line one\nline two\n');

check('أول حفظ بيرجع نجاح', saveState(dbPath) === true);

const show = (args) => execFileSync('git', ['--git-dir', ORIGIN, ...args], { encoding: 'utf8' });
const branches = show(['branch', '--list']).trim();
check('فرع الحالة اتكوّن', branches.includes('state'), branches);
const files = show(['ls-tree', '-r', '--name-only', 'state']).trim().split('\n');
check('الداتابيز محفوظة في الفرع', files.includes('reven.db'), JSON.stringify(files));
check('اللوج محفوظ معاها', files.includes('log.txt'), JSON.stringify(files));
const commitsAfterFirst = show(['rev-list', '--count', 'state']).trim();
check('حفظ واحد = كوميت واحد', commitsAfterFirst === '1', commitsAfterFirst);

// حفظ تاني (زي اللي بيحصل كل 15 دقيقة) — المفروض يفضل كوميت واحد
writeFileSync(dbPath, 'db-bytes-2-longer');
check('الحفظ التاني بيرجع نجاح', saveState(dbPath) === true);
const commitsAfterSecond = show(['rev-list', '--count', 'state']).trim();
check('الحفظ المتكرر ما بيكبّرش الريبو', commitsAfterSecond === '1', commitsAfterSecond);
const content = show(['show', 'state:reven.db']);
check('النسخة الأخيرة هي اللي محفوظة', content === 'db-bytes-2-longer', content);
check('مفيش توكن في الريبو', !readFileSync(join(BASE, 'state', '.git', 'config'), 'utf8').includes('x-access-token'));

// لوج طويل: بيتقصّر لآخر 200 سطر
writeFileSync(logPath, Array.from({ length: 400 }, (_, i) => `l${i}`).join('\n'));
saveState(dbPath);
const tail = show(['show', 'state:log.txt']).split('\n');
check('اللوج بيتقصّر لآخر 200 سطر', tail.length === 200 && tail[tail.length - 1] === 'l399', `${tail.length} ${tail[0]}..${tail[tail.length - 1]}`);

rmSync(BASE, { recursive: true, force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
