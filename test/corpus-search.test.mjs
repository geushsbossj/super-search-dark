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
  const docs = [];
  const messenger = {
    sendText: async (c, t) => { msgs.push(String(t)); return { ok: true }; },
    // ⚠️ الرد بقى: العدد في الرسالة والتفاصيل في ملف واحد. فالتفاصيل
    // بتتقرا من الملف، مش من نص الرسالة.
    sendDocument: async (c, d) => { docs.push(new TextDecoder().decode(d.buffer)); return { ok: true }; },
  };
  const out = await searchAndReply({ store, messenger, chatId: 1 }, DEEP);
  const all = [...msgs, ...docs].join('\n');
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

  // ── الترتيب: الملف اللي اسمه زي اللي اتكتب يسبق ملف فيه الكلمة عابرة ──
  const c2 = createCorpus({ dir: join(work, 'c2'), upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [] });
  await c2.add('uid-named', 'مقدمة\nكتاب البرمجه بلغه بايثون', { title: 'كتاب البرمجه بلغه بايثون', ext: 'pdf' });
  const loose = [];
  for (let i = 1; i <= 400; i += 1) loose.push(`ملاحظه ${i}: كتاب البرمجه بلغه بايثون مذكور هنا`);
  await c2.add('uid-loose', loose.join('\n'), { title: 'ملاحظات متفرقه', ext: 'txt' });
  const r2 = c2.search(['كتاب', 'البرمجه', 'بلغه'], { limit: 8 });
  ok('الملف اللي اسمه زي الكويري الأول', String(r2[0] && r2[0].uid) === 'uid-named', JSON.stringify(r2.map((h) => h.uid)));
  ok('كل نتيجة معاها سطر إثبات', r2.every((h) => typeof h.why === 'string' && h.why.length > 0), JSON.stringify(r2.map((h) => h.why)));
  const shown = corpusMessages(r2, 3800, r2.length).join('\n');
  ok('سطر الإثبات بيظهر في الرد', shown.includes('اسم الملف نفسه') || shown.includes('العبارة كاملة في الاسم'), shown.slice(0, 300));

  // ── الملف اللي اسمه زي الكويري بيبان حتى لو الكلمة مش جواه ──
  const store3 = createMemoryStore();
  store3.searchEntities = async () => [];
  store3.searchChunks = async () => [];
  await store3.addItem({
    uid: 'uid-titleonly', title: 'كتاب البرمجه بلغه بايثون', clean_title: 'كتاب البرمجه بلغه بايثون',
    size: 2048, status: 'done', category: 'book', ext: 'pdf', tags: '', search_text: 'كتاب البرمجه بلغه بايثون',
    confidence: 1, added_at: Math.floor(Date.now() / 1000), kind: 'file', needs_review: 0, text_status: 'done',
  });
  // نصه مش فيه كلمات البحث خالص: الملف بيتلقى بالاسم بس
  const row3 = (await store3.recent(5, {}))[0];
  await store3.ingestText(row3.uid, { status: 'done', text_chars: 12, search_text: 'كتاب البرمجه بلغه بايثون مقدمه عامه', text_excerpt: 'مقدمه عامه', extracted_at: 1 });
  const c3 = createCorpus({ dir: join(work, 'c3'), upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [] });
  await c3.add('uid-other', 'كتاب البرمجه بلغه بايثون للمبتدئين\nكتاب البرمجه بلغه بايثون للمبتدئين');
  store3.corpus = c3;
  const msgs3 = [];
  const docs3 = [];
  const msgr3 = { sendText: async (c, t) => { msgs3.push(String(t)); return { ok: true }; }, sendDocument: async (c, d) => { docs3.push(new TextDecoder().decode(d.buffer)); return { ok: true }; } };
  await searchAndReply({ store: store3, messenger: msgr3, chatId: 1 }, 'كتاب البرمجه بلغه بايثون');
  const all3 = [...msgs3, ...docs3].join('\n');
  ok('الملف بالاسم ظهر في الرد', /كتاب البرمجه بلغه بايثون/.test(all3) && !/لقيت 0 مطابقة/.test(all3), JSON.stringify(all3.slice(0, 600)));
  ok('ومعاه سبب المطابقة', /اسم الملف نفسه|العبارة كاملة في الاسم|كل الكلمات في الاسم|كل الكلمات في السطر|الملفات اللي اسمها مطابق/.test(all3), all3.slice(0, 400));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
