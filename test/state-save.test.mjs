// الحفظ على فرع الحالة: لازم يشتغل أثناء التشغيل (كل 15 دقيقة) مش في الآخر بس.
// الاختبار بيستخدم مستودع محلي بدل GitHub، فما بيلمسش نت ولا توكن.
//
// الريبو عام، فالقاعدة اللي بيتأكد منها الاختبار: الحالة بتتحفظ مشفّرة بس.
// لو المفتاح مش موجود، مفيش داتابيز بتترفع خالص — نخسر لفة ولا ننشر فهرسه.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { decryptBuffer } from '../runner/state-crypto.mjs';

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
delete process.env.STATE_KEY;

const { saveState } = await import('../runner/gha.mjs');

const dbPath = join(BASE, 'reven.db');
writeFileSync(dbPath, 'db-bytes-1');
const logPath = '/tmp/reven-run.log';
writeFileSync(logPath, 'line one\nline two\n');

const show = (args) => execFileSync('git', ['--git-dir', ORIGIN, ...args], { encoding: 'utf8' });

// ── من غير مفتاح: مفيش نص صريح خالص ──
check('أول حفظ بيرجع نجاح', saveState(dbPath) === true);
const branches = show(['branch', '--list']).trim();
check('فرع الحالة اتكوّن', branches.includes('state'), branches);
const filesNoKey = show(['ls-tree', '-r', '--name-only', 'state']).trim().split('\n').filter(Boolean);
check('الداتابيز المفتوحة ما اترفعتش', !filesNoKey.includes('reven.db'), JSON.stringify(filesNoKey));
check('اللوج المفتوح ما اترفعش', !filesNoKey.includes('log.txt'), JSON.stringify(filesNoKey));
check('النبضة بس اللي اترفعت', filesNoKey.join(',') === 'heartbeat.txt', JSON.stringify(filesNoKey));

// ── بمفتاح: مشفّر، والريبو ما فيهوش غير المشفّر ──
const key = randomBytes(32);
process.env.STATE_KEY = key.toString('base64');
writeFileSync(dbPath, 'db-bytes-2-longer');
check('الحفظ بالمفتاح بيرجع نجاح', saveState(dbPath) === true);
const filesKey = show(['ls-tree', '-r', '--name-only', 'state']).trim().split('\n').filter(Boolean);
check('المشفّر اترفع', filesKey.includes('reven.db.enc') && filesKey.includes('log.txt.enc'), JSON.stringify(filesKey));
check('مفيش نص صريح جنبه', !filesKey.includes('reven.db') && !filesKey.includes('log.txt'), JSON.stringify(filesKey));
check('النبضة موجودة', filesKey.includes('heartbeat.txt'), JSON.stringify(filesKey));

const encDb = execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:reven.db.enc']);
check('الملف مش SQLite خام', encDb.subarray(0, 15).toString('latin1') !== 'SQLite format 3', encDb.subarray(0, 8).toString('hex'));
check('الملف بصيغة التشفير', encDb.subarray(0, 7).toString('latin1') === 'REVEN1\0', encDb.subarray(0, 7).toString('hex'));
check('الفك بيرجّع نفس الداتابيز', decryptBuffer(encDb, key).toString() === 'db-bytes-2-longer');

const commits = show(['rev-list', '--count', 'state']).trim();
check('الحفظ المتكرر ما بيكبّرش الريبو', commits === '1', commits);
check('مفيش توكن في الريبو', !readFileSync(join(BASE, 'state', '.git', 'config'), 'utf8').includes('x-access-token'));

// لوج طويل: بيتقصّر لآخر 200 سطر قبل التشفير
writeFileSync(logPath, Array.from({ length: 400 }, (_, i) => `l${i}`).join('\n'));
saveState(dbPath);
const encLog = execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:log.txt.enc']);
const tail = decryptBuffer(encLog, key).toString().split('\n');
check('اللوج بيتقصّر لآخر 200 سطر', tail.length === 200 && tail[tail.length - 1] === 'l399', `${tail.length} ${tail[0]}..${tail[tail.length - 1]}`);

rmSync(BASE, { recursive: true, force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
