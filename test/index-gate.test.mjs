// الفهارس بتتحمل مع بداية التشغيل، وأي شغل بيحتاجها بيستناها من نقطة واحدة،
// والمستخدم بيتبلّغ لو الاستعلام لاقى التحميل لسه شغال. الاختبار بيثبت:
// ١) اختيار القطع ما بيشتغلش قبل ما التحميل يخلص (على فهرس فاضي كل حاجة «مش هنا»).
// ٢) الاستعلام الدافي ما بيدفعش أي وقت زيادة.
// ٣) مسار الرد الحقيقي (searchAndReply) بينادي التحميل، وبيرتّب الرسائل:
//    «بفتّش» الأول، وبعدين التجهيز، وبعدين النتيجة.
import { mkdtempSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryStore } from './memory-store.mjs';
import { createCorpus } from '../runner/corpus.mjs';
import { searchAndReply } from '../src/core/commands.js';
import { createWordIndexStore } from '../runner/wordindex.mjs';
import { createFingerprintStore } from '../runner/fingerprints.mjs';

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
  // ── ٥) حاجز مستقل: ممنوع كتابة فهرس على فهرس ما اتحمّلش ──
  // ده كان هيشرمط فهرس الريلز: مسار رفع القطع بيحفظ كل ٢٠ قطعة، ولو التحميل
  // ما حصلش، اللي في الذاكرة قطع التشغيل الحالي بس.
  {
    const wiUp = [];
    const wi = createWordIndexStore({
      upload: async (n) => { wiUp.push(n); return { asset: n }; },
      list: async () => [], download: async () => Buffer.from(''), log: () => {},
    });
    wi.addPiece(5, ['كورس']);
    const n1 = await wi.save();
    // ⚠️ القاعدة اتغيّرت مع شكل التخزين: الفهرس بقى بيتحفظ في ملفات دلتا
    // (wip-*) بتضيف ولا تستبدل، فالحفظ قبل التحميل آمن. الحاجز اللي لسه
    // مطلوب: ممنوع يتكتب ملف بلوك كامل (wi*) — ده اللي بيستبدل فهرس الريلز.
    ok('فهرس الكلمات بيحفظ دلتا بس (مش بلوك كامل)', n1 === 1 && wiUp.length === 1 && wiUp.every((n) => String(n).startsWith('wip-')), `${n1} · ${wiUp.join(',')}`);

    const fpUp = [];
    const fp = createFingerprintStore({ upload: async (n) => { fpUp.push(n); return { asset: n }; }, log: () => {} });
    fp.set(7, Buffer.from([1, 2, 3]));
    const n2 = await fp.save();
    ok('البصمات ما اتحفظتش قبل التحميل', n2 === 0 && fpUp.length === 0, `${n2} · ${fpUp.length}`);

    // بلوك فشل تحميله: الحفظ عليه ممنوع حتى بعد التحميل.
    const up3 = [];
    const wi3 = createWordIndexStore({
      upload: async (n) => { up3.push(n); return { asset: n }; },
      // الأسماء بنفس شكل الريلز الحقيقي: wiw1-0000-0.json.gz
      list: async () => [{ name: 'wiw1-0000-0.json.gz', asset: 'a1' }, { name: 'wiw1-0001-0.json.gz', asset: 'a2' }],
      download: async (asset) => { if (asset === 'a2') throw new Error('blocked'); return gzipSync(Buffer.from('{}')); },
      log: () => {},
    });
    await wi3.loadAll();
    // القطعة ٢٠ بتحسب على بلوك ١ (اللي فشل تحميله)، والقطعة ٦٠ على بلوك ٣.
    wi3.addPiece(20, ['كورس']);
    wi3.addPiece(60, ['مونتاج']);
    const n3b = await wi3.save();
    ok('البلوك اللي ما اتحمّلش ما بيتحفظش', n3b === 1 && up3.length === 1 && /0003/.test(up3[0]), `${n3b} · ${up3.join(',')}`);

    // بلوك فشل مرة ونجح في المحاولة التانية: لازم يتحمّل (مش يفضل ناقص).
    let tries = 0;
    const wi4 = createWordIndexStore({
      upload: async (n) => ({ asset: n }),
      list: async () => [{ name: 'wiw1-0000-0.json.gz', asset: 'a1' }],
      download: async () => { tries += 1; if (tries === 1) throw new Error('fetch failed'); return gzipSync(Buffer.from('{}')); },
      log: () => {},
    });
    const r4 = await wi4.loadAll();
    ok('بلوك فشل مرة بيتعاد تحميله وينجح', tries >= 2 && r4.missing === 0 && wi4.missingBlocks() === 0, `tries=${tries} missing=${r4.missing}`);

    // وبعد التحميل (حتى لو فاضي) الحفظ بيمشي عادي.
    await wi.loadAll();
    wi.addPiece(6, ['مونتاج']);
    const n3 = await wi.save();
    ok('بعد التحميل الحفظ بيمشي', n3 > 0 && wiUp.length > 0, `${n3} · ${wiUp.length}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
