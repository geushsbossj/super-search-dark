// البحث لازم يلاقي كلمة جوّه ملف كبير (مش في أول صفحة) ويرجّع السطر
// اللي فيه واللي حواليه — من خلال مسار البحث الحقيقي اللي البوت بيستخدمه.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore } from './memory-store.mjs';
import { createCorpus } from '../runner/corpus.mjs';
import { searchAndReply, corpusMessages } from '../src/core/commands.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const DEEP = 'kryptonite42';
const work = mkdtempSync(join(tmpdir(), 'reven-csearch-'));

try {
  const store = createMemoryStore();
  store.searchEntities = async () => [];
  store.searchChunks = async () => [];
  await store.addItem({
    uid: 'uid-deep', title: 'server logs', clean_title: 'server logs', size: 1024, status: 'done',
    category: 'logs', ext: 'txt', tags: '', search_text: 'server logs', confidence: 1,
    added_at: 1, kind: 'file', needs_review: 0, text_status: 'done',
  });

  const lines = [];
  for (let i = 1; i <= 50000; i += 1) {
    lines.push(i === 43210 ? `2026-01-01 auth ${DEEP} accepted` : `2026-01-01 routine event number ${i}`);
  }
  const corpus = createCorpus({ dir: join(work, 'c'), upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [] });
  await corpus.add('uid-deep', lines.join('\n'));
  store.corpus = corpus;

  const msgs = [];
  const messenger = {
    sendText: async (c, t) => { msgs.push(String(t)); return { ok: true }; },
    sendDocument: async () => ({ ok: true }),
  };
  const out = await searchAndReply({ store, messenger, chatId: 1 }, DEEP);
  const all = msgs.join('\n');
  ok('البحث رجّع نتيجة', out.total > 0, String(out.total));
  ok('الكلمة الجوّه ظهرت في الرد', all.includes(DEEP), all.slice(0, 200));
  ok('السطر اللي حواليه ظهر', all.includes('routine event number 43209'), all.slice(0, 400));
  ok('رقم السطر ظاهر', all.includes('43210'), all.slice(0, 400));

  // الكلمة اللي مش موجودة أصلاً ما بترجعش سطر
  const none = await searchAndReply({ store, messenger, chatId: 1 }, 'zzzznotthere');
  ok('كلمة مش موجودة مفيش ليها سطر', none.total === 0, String(none.total));

  // تقسيم الرسايل: مفيش رسالة أطول من حد تيليجرام
  const many = corpusMessages(Array.from({ length: 40 }, (_, i) => ({ uid: 'u', lineno: i, line: 'x'.repeat(300), before: null, after: null })));
  ok('الرسايل متقسمة تحت الحد', many.every((m) => m.length <= 3900), many.map((m) => m.length).join(','));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
