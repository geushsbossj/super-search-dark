// قياس الزمن اللي المستخدم بيحسه فعلًا: بيمشي على نفس مسار الرد بالظبط —
// نفس `searchAndReply` اللي بتشتغل على رسالة بحث حقيقية، بنفس سقف قطع الشات
// (`CORPUS_CHAT_PIECES`)، ونفس بناء ملف النتائج.
//
// الفرق الوحيد إن الإرسال لتيليجرام مبدّل بـ messenger وهمي، عشان:
//   ١) مفيش رسالة بتتبعت لحد من غير ما صاحب البوت يطلب.
//   ٢) مفيش اسم ملف ولا كويري بيطلع في اللوج — اللوج ده عام وأي حد بيقراه.
//      بنطبع رقم الاستعلام بس، مش نصه.
//
// ليه الملف ده موجود: الزمن ده اتطلب من يوم الأربع (!) وما اتقاسش لسه.
// المسبار القديم (search-probe.mjs) بيقيس عدد النتايج بس، مش الزمن، وبيبصّ
// على `corpus` لوحده من غير المسار الكامل.

// messenger وهمي: نفس الواجهة اللي `searchAndReply` بتنادي عليها.
export function stubMessenger({ log = () => {} } = {}) {
  const sent = [];
  return {
    sent,
    log: (m) => { try { log(m); } catch { /* اللوج مش قاتل */ } },
    async sendText(chatId, text) {
      sent.push({ type: 'text', chars: String(text || '').length });
      return { ok: true };
    },
    async sendDocument(chatId, doc) {
      const bytes = doc && doc.buffer ? Number(doc.buffer.length || 0) : 0;
      sent.push({ type: 'doc', bytes });
      return { ok: true };
    },
  };
}

// استعلامات من أسماء ملفات حقيقية عنده — «اسم كورس هو فعلًا عنده»، مش كلمة
// اختبار. بناخد ٣ كلمات من اسم الملف (زي reltest)، وبنختار الملفات متوزعة
// على الفهرس مش أول ٣، عشان ما نقيسش على نفس الحتة.
export function pickLatencyQueries(rows = [], n = 3, words = 3) {
  const usable = (rows || []).filter((r) => String(r?.text_status || '') === 'done'
    && String(r?.clean_title || r?.title || '').trim().length > 12);
  if (!usable.length) return [];
  const step = Math.max(1, Math.floor(usable.length / Math.max(1, n)));
  const out = [];
  for (let i = 0; i < usable.length && out.length < n; i += step) {
    const t = String(usable[i].clean_title || usable[i].title || '').replace(/\.[A-Za-z0-9]{2,5}$/, '');
    const q = t.split(/\s+/).filter(Boolean).slice(0, words).join(' ');
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

/**
 * جولة أولى = باردة (القطع لسه ما اتنزّلتش في التشغيل ده)، وجولة تانية =
 * دافية (نفس الاستعلام بعد ما القطع بقت على الديسك). الرقمين لازم يبانوا
 * مع بعض: رقم واحد لوحده بيوصف حالة واحدة بس.
 */
export async function measureChatLatency({
  store, searchAndReply, chatId, scope = null, n = 3, rounds = 2, caps = [], log = () => {}, onResult = null,
} = {}) {
  if (typeof searchAndReply !== 'function') return { ok: false, reason: 'searchAndReply مش موجود' };
  if (!store || typeof store.recent !== 'function') return { ok: false, reason: 'مفيش store' };
  let rows = [];
  try {
    rows = await store.recent(600, scope ? { chat_id: scope } : {});
  } catch (err) {
    return { ok: false, reason: `مش قادر أقرا الملفات: ${String(err?.message || err).slice(0, 80)}` };
  }
  const queries = pickLatencyQueries(rows, n);
  if (!queries.length) {
    log('⏱ زمن الرد: مفيش ملف مقروء أقيس عليه — الرقم مش موجود');
    return { ok: false, reason: 'مفيش ملفات مقروءة' };
  }
  // الخطة: يا جولات على نفس السقف (بتثبت إن الجولة التانية بتقرا من
  // الديسك)، يا سقوف مختلفة على نفس الاستعلام (جدول: سقف ← زمن ← نتايج).
  const plan = [];
  if (Array.isArray(caps) && caps.length) {
    for (const c of caps) plan.push({ label: `سقف ${c} ميجا`, capMb: Number(c) });
  } else {
    for (let round = 1; round <= Math.max(1, rounds); round += 1) {
      for (let i = 0; i < queries.length; i += 1) plan.push({ label: `جولة ${round}`, i, round });
    }
  }
  const results = [];
  const capBefore = process.env.CORPUS_CHAT_BYTES;
  try {
    for (const step of plan) {
      if (step.capMb) process.env.CORPUS_CHAT_BYTES = String(Math.max(1, Math.round(step.capMb * 1024 * 1024)));
      const qIndex = step.i !== undefined ? step.i : 0;
      const messenger = stubMessenger({ log });
      const t0 = Date.now();
      let total = null;
      let err = '';
      try {
        const r = await searchAndReply({ store, messenger, chatId }, queries[qIndex]);
        total = r && r.total !== undefined ? r.total : null;
      } catch (e) {
        err = String(e?.message || e).slice(0, 120);
      }
      const ms = Date.now() - t0;
      const doc = messenger.sent.filter((s) => s.type === 'doc').pop();
      const bytes = doc ? doc.bytes : 0;
      const one = { label: step.label, capMb: step.capMb || null, round: step.round || null, i: qIndex + 1, ms, total, bytes, err };
      results.push(one);
      log(`⏱ زمن الرد: ${step.label} · استعلام ${qIndex + 1}/${queries.length} · ${ms} مللي · ${total === null ? '؟' : total} نتيجة · ملف ${bytes} بايت${err ? ` · فشل: ${err}` : ''}`);
      // ⚠️ الرقم بيتسلّم بعد كل استعلام، مش بعد آخر واحد: التشغيل ممكن يخلص
      // في نص القياس، والرقم اللي اتقاس يتضيع معاه.
      if (typeof onResult === 'function') {
        try { await onResult(one); } catch { /* مش قاتل */ }
      }
    }
  } finally {
    if (capBefore === undefined) delete process.env.CORPUS_CHAT_BYTES;
    else process.env.CORPUS_CHAT_BYTES = capBefore;
  }
  return { ok: true, queries: queries.length, results };
}
