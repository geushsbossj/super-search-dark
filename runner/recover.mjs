// استرجاع ملفات القناة اللي اترفعت قبل ما البوت يبقى أدمن.
// تيليجرام مابيديش للبوتات تاريخ القناة، فبنحوّل الرسالة لنفس القناة، بناخد
// الـ file_id من الرد، وبنمسح النسخة على طول، وبعدها بنمرّرها على مسار
// الاستقبال العادي كأنها بوست جديد. مفيش أي خطوة على المستخدم.
export async function recoverChannelFiles({ chatId, token, app, store, log = () => {}, env = {}, scan = 25 }) {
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
  let from = Number((await store.getSetting('recover_upto')) || 0) + 1;
  if (!Number.isFinite(from) || from < 1) from = 1;
  let found = 0;
  let misses = 0;
  for (let id = from; id <= from + scan; id += 1) {
    const fw = await call('forwardMessage', { chat_id: chatId, from_chat_id: chatId, message_id: id });
    if (!fw?.ok) {
      await store.setSetting('recover_upto', String(id));
      misses += 1;
      if (misses >= 5) break; // خلصنا آخر القناة
      continue;
    }
    misses = 0;
    const msg = fw.result;
    // النسخة بتتمسح على طول: القناة مابتفضلش فيها حاجة زيادة
    try { await call('deleteMessage', { chat_id: chatId, message_id: msg.message_id }); } catch { /* مش قاتل */ }
    await store.setSetting('recover_upto', String(id));
    const hasFile = Boolean(msg.document || msg.video || msg.audio || msg.voice);
    if (!hasFile) continue;
    const post = { ...msg, message_id: id, chat: { ...(msg.chat || {}), id: Number(chatId), type: 'channel' } };
    delete post.forward_origin;
    delete post.forward_from_chat;
    delete post.forward_from_message_id;
    delete post.forward_date;
    delete post.forward_sender_name;
    try {
      await app.handleUpdate({ update_id: 0, channel_post: post });
      found += 1;
    } catch (err) {
      log(`⚠️ استرجاع ${id} فشل: ${String(err?.message || err).slice(0, 120)}`);
    }
  }
  if (found) log(`♻️ استرجاع: ${found} ملف من القناة دخل الطابور`);
  return found;
}
