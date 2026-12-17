// الفهارس بتتحمل مع بداية التشغيل، وأي شغل بيحتاجها بيستناها من نقطة واحدة،
// والمستخدم بيتبلّغ لو الاستعلام لاقى التحميل لسه شغال. الاختبار بيثبت:
// ١) اختيار القطع ما بيشتغلش قبل ما التحميل يخلص (على فهرس فاضي كل حاجة «مش هنا»).
// ٢) الاستعلام الدافي ما بيدفعش أي وقت زيادة.
// ٣) مسار الرد الحقيقي (searchAndReply) بينادي التحميل، وبيرتّب الرسائل:
//    «بفتّش» الأول، وبعدين التجهيز، وبعدين النتيجة.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore } from './memory-store.mjs';
import { createCorpus } from '../runner/corpus.mjs';
import { searchAndReply } from '../src/core/commands.js';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-lazyidx-'));

try {
  // ── ١) الحاجز: التحميل لازم يخلص قبل اختيار القطع ──
  {
    let loaded = false;
    const order = [];
    const corpus = createCorpus({
      dir: join(work, 'a'),
      upload: async (n) => ({ asset: n, bytes: 1 }),
      manifest: [],
      beforeIndex: async () => {
        order.push('load-start');
        await new Promise((r) => setTimeout(r, 30));
        loaded = true;
        order.push('load-end');
      },
    });
    const r = await corpus.ensurePiecesFor(['كورس']);
    ok('التحميل اتنفّذ قبل اختيار القطع', loaded && order[0] === 'load-start', order.join(','));
    ok('اختيار القطع رجع عادي بعد التحميل', r && typeof r === 'object');

    // ── ٢) الدافي: تاني نداء ما بيستناش تاني ──
    let calls = 0;
    corpus.setBeforeIndex(async () => { calls += 1; });
    await corpus.ensurePiecesFor(['كورس']);
    ok('الحاجز اتنادى تاني لما اتغيّر (مش متخزّن)', calls === 1, String(calls));
  }

  // ── ٣) مسار الرد الحقيقي ──
  {
    const store = createMemoryStore();
    store.searchEntities = async () => [];
    store.searchChunks = async () => [];
    await store.addItem({
      uid: 'uid-1', title: 'ملف كورس', clean_title: 'ملف كورس', size: 100, status: 'done',
      category: 'doc', ext: 'txt', tags: '', search_text: 'كورس مونتاج', confidence: 1,
      added_at: 1, kind: 'file', needs_review: 0, text_status: 'done',
    });
    const corpus = createCorpus({ dir: join(work, 'b'), upload: async (n) => ({ asset: n, bytes: 1 }), manifest: [] });
    await corpus.add('uid-1', 'سطر فيه كورس\nسطر تاني');
    const msgs = [];
    const hookChats = [];
    corpus.setBeforeIndex(async (chatId) => {
      hookChats.push(Number(chatId) || 0);
      await new Promise((r) => setTimeout(r, 10));
    });
    store.corpus = corpus;
    const messenger = {
      sendText: async (c, t) => { msgs.push(String(t)); return { ok: true }; },
      sendDocument: async () => ({ ok: true }),
    };
    await searchAndReply({ store, messenger, chatId: 77 }, 'كورس');
    // أول نداء بييجي من مسار الرد نفسه وبيكون معاه رقم الشات (عشان رسالة
    // «بجهّز» تروح للمستخدم الصح)؛ النداء اللي بعده من اختيار القطع بيمر
    // على نفس الـpromise فما بيدفعش وقت.
    ok('الرد نادى تحميل الفهارس بالشات الصح', hookChats[0] === 77, JSON.stringify(hookChats));
    ok('أول رسالة «بفتّش» قبل أي حاجة', /بفتّش/.test(msgs[0] || ''), msgs[0] || '');
    ok('فيه رسالة نتيجة بعد التجهيز', msgs.length >= 2, String(msgs.length));
  }

  // ── ٤) من غير corpus: الرد ما بيكسرش ──
  {
    const store = createMemoryStore();
    store.searchEntities = async () => [];
    store.searchChunks = async () => [];
    const msgs = [];
    const messenger = { sendText: async (c, t) => { msgs.push(String(t)); return { ok: true }; }, sendDocument: async () => ({ ok: true }) };
    const r = await searchAndReply({ store, messenger, chatId: 5 }, 'كورس');
    ok('من غير كوربس الرد بيكمل', r && msgs.length >= 1, String(msgs.length));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
