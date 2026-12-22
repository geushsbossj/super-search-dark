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
// الملفات اللي الحفظ بيضيفها لازم تكون موجودة، زي ما بتحصل في التشغيل الحقيقي:
// botrun.txt بيكتبه الـ runner، وlog-diag.enc بيتكتب لما التوكن موجود. من
// غيرهم `git add` بيفشل كله، والحفظ بيرجع فشل — وده كان سبب فشل التست مش
// سبب حقيقي في الكود.
process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || 'test-token';


const { saveState } = await import('../runner/gha.mjs');

const dbPath = join(BASE, 'reven.db');
writeFileSync(dbPath, 'db-bytes-1');
const logPath = '/tmp/reven-run.log';
writeFileSync(logPath, 'line one\nline two\n');

const show = (args) => execFileSync('git', ['--git-dir', ORIGIN, ...args], { encoding: 'utf8' });

// الدفع بقى في الخلفية (spawn، مش متزامن) عشان الحفظ ما يوقفش الفهرسة. يعني
// القراءة على طول بعد saveState بتسبق الدفع وتشوف فرع لسه ما اتكوّنش — التست
// كان بيقول «فرع الحالة ما اتكوّنش» وهو بيتكوّن بعدها بلحظة. بنستنى الدفع.
const waitFor = async (fn, ms = 8000) => {
  const t0 = Date.now();
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* لسه ما وصلش */ }
    if (Date.now() - t0 > ms) return null;
    await new Promise((r) => setTimeout(r, 40));
  }
};
const waitTree = (what) => waitFor(() => {
  const f = show(['ls-tree', '-r', '--name-only', 'state']).trim().split('\n').filter(Boolean);
  return f.length && f.includes(what) ? f : null;
});

// ── من غير مفتاح: مفيش نص صريح خالص ──
check('أول حفظ بيرجع نجاح', saveState(dbPath) === true);
const branches = (await waitFor(() => { const b = show(['branch', '--list']).trim(); return b.includes('state') ? b : null; })) || '';
check('فرع الحالة اتكوّن', branches.includes('state'), branches);
const filesNoKey = (await waitTree('heartbeat.txt')) || [];
check('الداتابيز المفتوحة ما اترفعتش', !filesNoKey.includes('reven.db'), JSON.stringify(filesNoKey));
check('اللوج المفتوح ما اترفعش', !filesNoKey.includes('log.txt'), JSON.stringify(filesNoKey));
check('النبضة بس اللي اترفعت', filesNoKey.join(',') === 'heartbeat.txt', JSON.stringify(filesNoKey));

// ── بمفتاح: مشفّر، والريبو ما فيهوش غير المشفّر ──
const key = randomBytes(32);
process.env.STATE_KEY = key.toString('base64');
writeFileSync(dbPath, 'db-bytes-2-longer');
// botrun.txt بيكتبه الـ runner في التشغيل الحقيقي؛ من غيره `git add` بيفشل كله.
// (أول حفظ بيمسح مجلد الحالة ويعمل git init، فالمكان هنا بعد أول حفظ.)
writeFileSync(join(BASE, 'state', 'botrun.txt'), 'test');
check('الحفظ بالمفتاح بيرجع نجاح', saveState(dbPath) === true);
const filesKey = (await waitTree('reven.db.enc')) || [];
check('المشفّر اترفع', filesKey.includes('reven.db.enc') && filesKey.includes('log.txt.enc'), JSON.stringify(filesKey));
check('مفيش نص صريح جنبه', !filesKey.includes('reven.db') && !filesKey.includes('log.txt'), JSON.stringify(filesKey));
check('النبضة موجودة', filesKey.includes('heartbeat.txt'), JSON.stringify(filesKey));

const encDb = (await waitFor(() => execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:reven.db.enc']))) || execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:reven.db.enc']);
check('الملف مش SQLite خام', encDb.subarray(0, 15).toString('latin1') !== 'SQLite format 3', encDb.subarray(0, 8).toString('hex'));
check('الملف بصيغة التشفير', encDb.subarray(0, 7).toString('latin1') === 'REVEN1\0', encDb.subarray(0, 7).toString('hex'));
check('الفك بيرجّع نفس الداتابيز', decryptBuffer(encDb, key).toString() === 'db-bytes-2-longer');

const commits = (await waitFor(() => { const c = show(['rev-list', '--count', 'state']).trim(); return c === '1' ? c : null; })) || show(['rev-list', '--count', 'state']).trim();
check('الحفظ المتكرر ما بيكبّرش الريبو', commits === '1', commits);
check('مفيش توكن في الريبو', !readFileSync(join(BASE, 'state', '.git', 'config'), 'utf8').includes('x-access-token'));

// لوج طويل: بيتقصّر لآخر 500 سطر قبل التشفير (السقف في saveLogTail)
writeFileSync(logPath, Array.from({ length: 700 }, (_, i) => `l${i}`).join('\n'));
saveState(dbPath);
const encLog = (await waitFor(() => {
  const b = execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:log.txt.enc']);
  return decryptBuffer(b, key).toString().split('\n').length === 500 ? b : null;
})) || execFileSync('git', ['--git-dir', ORIGIN, 'show', 'state:log.txt.enc']);
const tail = decryptBuffer(encLog, key).toString().split('\n');
check('اللوج بيتقصّر لآخر 500 سطر', tail.length === 500 && tail[0] === 'l200' && tail[tail.length - 1] === 'l699', `${tail.length} ${tail[0]}..${tail[tail.length - 1]}`);

rmSync(BASE, { recursive: true, force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
