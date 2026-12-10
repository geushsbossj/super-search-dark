import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sizeOfFile, sumDirBytes, watchBytes } from '../runner/progress-watch.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('watchBytes بيطبع البايتات الحقيقية كل ما تزيد', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pw-'));
  const f = join(dir, 'x.bin');
  writeFileSync(f, Buffer.alloc(0));
  const lines = [];
  const stop = watchBytes((s) => lines.push(s), 'uid1', [() => sizeOfFile(f)], { every: 1, minStep: 1024 });
  appendFileSync(f, Buffer.alloc(2 * 1024 * 1024));
  await wait(1300);
  appendFileSync(f, Buffer.alloc(3 * 1024 * 1024));
  await wait(1300);
  stop();
  rmSync(dir, { recursive: true, force: true });
  assert.ok(lines.length >= 2, `لازم سطرين على الأقل: ${lines.join(' | ')}`);
  assert.ok(lines.every((l) => l.includes('⬇️')), 'أسطر التقدّم لازم تكون ⬇️');
  assert.match(lines[0], /2 ميجا/);
  assert.match(lines[1], /5 ميجا/);
});

test('watchBytes ما بيدّعيش تقدّم: الملف الواقف بيطلع ⏸', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pw2-'));
  const f = join(dir, 'y.bin');
  writeFileSync(f, Buffer.alloc(1024 * 1024));
  const lines = [];
  const stop = watchBytes((s) => lines.push(s), 'uid2', [() => sizeOfFile(f)], { every: 1, minStep: 1024 });
  await wait(4200);
  stop();
  rmSync(dir, { recursive: true, force: true });
  const stalls = lines.filter((l) => l.includes('⏸'));
  assert.ok(stalls.length >= 1, `لازم سطر وقوف: ${lines.join(' | ')}`);
  // أول سطر بيقول الحجم الحالي مرة واحدة (قراية حقيقية)، وبعد كده مفيش
  // ولا سطر تقدّم تاني لأن الملف ما اتحركش.
  const moves = lines.filter((l) => l.includes('⬇️'));
  assert.ok(moves.length <= 1, `ما ينفعش يطبع تقدّم وهو واقف: ${lines.join(' | ')}`);
  assert.equal(lines[lines.length - 1].includes('⏸'), true, 'آخر سطر لازم يكون وقوف');
});

test('sumDirBytes بيجمع أحجام الملفات في الدير', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pw3-'));
  writeFileSync(join(dir, 'a'), Buffer.alloc(1000));
  writeFileSync(join(dir, 'b'), Buffer.alloc(2000));
  assert.equal(sumDirBytes(dir), 3000);
  assert.equal(sumDirBytes(''), 0);
  assert.equal(sumDirBytes(join(dir, 'nope')), 0);
  rmSync(dir, { recursive: true, force: true });
});
