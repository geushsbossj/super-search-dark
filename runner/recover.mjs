// استرجاع ملفات القناة اللي اترفعت قبل ما البوت يبقى أدمن.
// تيليجرام مابيديش للبوتات تاريخ القناة، فبنحوّل الرسالة لنفس القناة، بناخد
// الـ file_id من الرد، وبنمسح النسخة على طول، وبعدها بنمرّرها على مسار
// الاستقبال العادي كأنها بوست جديد. مفيش أي خطوة على المستخدم.
export async function recoverChannelFiles({ chatId, token, app, store, log = () => {}, env = {}, scan = 25, deep = false }) {
  if (!chatId || !token) return 0;
  const base = String(env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  const call = async (method, params) => {
    try {
      const res = await fetch(`${base}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30000),
      });
      return await res.json().catch(() => ({ ok: false }));
    } catch (err) {
      return { ok: false, description: String(err?.message || err) };
    }
  };
  const anchor = Number((await store.getSetting('recover_upto')) || 0);
  // عادي: من آخر نقطة اتفحصت لقدام. الزرار (deep): بنرجع لورا كمان، عشان نلقط
  // أي رسالة البوت عمره ما شافها — اترفعت وهو واقف أو التحديث ضاع قبل ما يتحفظ.
  const back = deep ? Math.max(0, Number(env.RECOVER_BACK || 40)) : 0;
  const from = Math.max(1, anchor + 1 - back);
  const to = Math.max(anchor, from) + (deep ? Math.max(scan, 60) : scan);
  let found = 0;
  let requeued = 0;
  let misses = 0;
  for (let id = from; id <= to; id += 1) {
    const fw = await call('forwardMessage', { chat_id: chatId, from_chat_id: chatId, message_id: id });
    if (!fw?.ok) {
      misses += 1;
      // في المسح العادي بنقف بعد 5 فاضي (خلصت القناة). في الزرار بنكمّل النافذة
      // كلها، عشان فجوة في الأرقام ما تمنعش ملف جديد بعدها.
      if (!deep && misses >= 5) break;
      continue;
    }
    misses = 0;
    if (id > anchor) await store.setSetting('recover_upto', String(id));
    const msg = fw.result;
    // النسخة بتتمسح على طول: القناة مابتفضلش فيها حاجة زيادة
    try { await call('deleteMessage', { chat_id: chatId, message_id: msg.message_id }); } catch { /* مش قاتل */ }
    const hasFile = Boolean(msg.document || msg.video || msg.audio || msg.voice);
    if (!hasFile) continue;
    const uniq = msg.document?.file_unique_id || msg.video?.file_unique_id
      || msg.audio?.file_unique_id || msg.voice?.file_unique_id || '';
    const post = { ...msg, message_id: id, chat: { ...(msg.chat || {}), id: Number(chatId), type: 'channel' } };
    delete post.forward_origin;
    delete post.forward_from_chat;
    delete post.forward_from_message_id;
    delete post.forward_date;
    delete post.forward_sender_name;
    try {
      await app.handleUpdate({ update_id: 0, channel_post: post });
      found += 1;
      // الملف كان عندنا بالفعل بس نصه ما اتعملش، أو اتسجّل على نطاق تاني:
      // بنرجّعه الطابور. من غير ده الاسترجاع بيقول "دخل الطابور" والطابور فاضي.
      try {
        const row = await store.itemByUniqueId?.(uniq);
        // ⚠️ 'listed' مش "نصه ما اتعملش": الملف ده اتسجل اسمه وقايمة اللي جوّه
        // ومستني القراية الكاملة في دوره. رجوعه للطابور هنا كان بيمسح الحالة
        // ويرجّع نفس الملفات تتنزّل من الأول كل تشغيل — نفس العشرة ملفات
        // بتتنزّل ٣٠٠ ميجا كل مرة وما حدش بيتقدّم.
        const needsQueue = row && row.text_status !== 'done' && row.text_status !== 'listed';
        if (needsQueue) {
          if (await store.requeueExtract?.(row.uid, chatId)) requeued += 1;
        } else if (row && row.text_status === 'done' && !Number(row.corpus_at) && Number(row.lines) > 0) {
          await store.requeueCorpus?.([row.uid]);
          requeued += 1;
        }
      } catch { /* مش قاتل */ }
    } catch (err) {
      log(`⚠️ استرجاع ${id} فشل: ${String(err?.message || err).slice(0, 120)}`);
    }
  }
  if (requeued) log(`♻️ استرجاع: ${requeued} ملف رجعوا الطابور`);
  if (found) log(`♻️ استرجاع: ${found} ملف من القناة دخل الطابور`);
  return found;
}
