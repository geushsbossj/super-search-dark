// ═══════════════════════════════════════════════════════════════════════
//  adapter المراسلة على Telegram Bot API
//  بينفّذ واجهة messenger اللي في core/ports.js.
//  TELEGRAM_API_BASE موجود عشان الاختبارات المحلية توجّه النداءات لسيرفر وهمي.
// ═══════════════════════════════════════════════════════════════════════

const DEFAULT_BASE = 'https://api.telegram.org';

const SEND_METHOD = {
  document: ['sendDocument', 'document'],
  video: ['sendVideo', 'video'],
  audio: ['sendAudio', 'audio'],
  voice: ['sendVoice', 'voice'],
  photo: ['sendPhoto', 'photo'],
  animation: ['sendAnimation', 'animation'],
};

export function createTelegramMessenger(env) {
  const base = String(env.TELEGRAM_API_BASE || DEFAULT_BASE).replace(/\/+$/, '');
  const token = env.TELEGRAM_BOT_TOKEN;

  async function call(method, params = {}, timeoutMs = Number(process.env.TG_TIMEOUT_MS || 30000)) {
    if (!token) return { ok: false, description: 'TELEGRAM_BOT_TOKEN مش متظبط' };
    try {
      // مهلة صريحة: من غيرها أي تعليق في الشبكة بيسيب البوت واقف من غير نبضة
      const res = await fetch(`${base}/bot${token}/${method}`, {
        signal: AbortSignal.timeout(timeoutMs),
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json().catch(() => ({ ok: false, description: 'رد مش JSON' }));
      return data;
    } catch (err) {
      return { ok: false, description: String(err?.message || err) };
    }
  }

  return {
    sendText(chatId, text, extra = {}) {
      return call('sendMessage', {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...extra,
      });
    },

    // زرار inline: لازم نرد على الضغطة نفسها وإلا تيليجرام يفضل يدوّر
    answerCallbackQuery(id, text = '') {
      return call('answerCallbackQuery', { callback_query_id: id, text: String(text || '').slice(0, 190) });
    },

    // بيبعت الملف نفسه من غير تحميل: تيليجرام بيبعت بالـ file_id
    sendItem(chatId, item) {
      const [method, field] = SEND_METHOD[item.kind] || SEND_METHOD.document;
      return call(method, {
        chat_id: chatId,
        [field]: item.file_id,
        caption: `${item.clean_title || item.title} · ${item.uid}`,
      });
    },

    // بيبعت نتايج البحث كملف نصي (مفيش حد لعدد الرسائل، الملف بياخد الكل)
    async sendDocument(chatId, { buffer, filename, caption = '' }) {
      try {
        const form = new FormData();
        form.set('chat_id', String(chatId));
        if (caption) form.set('caption', caption.slice(0, 1000));
        form.set('document', new Blob([buffer], { type: 'text/plain; charset=utf-8' }), filename);
        const res = await fetch(`${base}/bot${token}/sendDocument`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(Number(process.env.TG_TIMEOUT_MS || 60000)),
        });
        const j = await res.json().catch(() => ({}));
        return { ok: Boolean(j.ok), description: j.description };
      } catch (err) {
        return { ok: false, description: String(err?.message || err) };
      }
    },

    setWebhook(url, secretToken) {
      return call('setWebhook', {
        url,
        secret_token: secretToken,
        allowed_updates: ['message', 'channel_post', 'my_chat_member', 'callback_query'],
        drop_pending_updates: false,
        max_connections: 1,
      });
    },

    // قايمة الأوامر اللي بتظهر في زرار المنيو جنب خانة الكتابة
    setMyCommands(commands) {
      return call('setMyCommands', { commands });
    },

    setChatMenuButton() {
      return call('setChatMenuButton', { menu_button: { type: 'commands' } });
    },

    async getMe() {
      const r = await call('getMe', {});
      return { ok: Boolean(r.ok), username: r.result?.username, description: r.description };
    },

    getWebhookInfo() {
      return call('getWebhookInfo', {});
    },

    // للـ runner المحلي: سحب الرسائل بدل الويبهوك (بيشتغل ورا أي NAT أو موبايل)
    getUpdates(offset, timeoutSec = 25) {
      // ⚠️ مهلة السحب لازم تكون أطول من long polling نفسه. كانت 30 ثانية
      // ثابتة، وgetUpdates(25) بيرجع بعد 25 ثانية في أحسن الأحوال — وأي
      // تأخير بسيط في الشبكة كان بيقطع الطلب ويطلع "The operation was aborted
      // due to timeout"، والسحب يفضل يلف على الفاضي والتحديثات تتكدس.
      const ms = Number(process.env.TG_POLL_TIMEOUT_MS || (Number(timeoutSec) + 20) * 1000);
      return call('getUpdates', {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message', 'channel_post', 'my_chat_member', 'callback_query'],
      }, ms);
    },

    deleteWebhook() {
      return call('deleteWebhook', { drop_pending_updates: false });
    },
  };
}
