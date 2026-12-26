// استقبال رسالة تيليجرام وتنفيذ الأمر.
// الملف ده pure: بيتكلم مع store و messenger بس (شوف ports.js).

import * as T from './text.js';
import { classify } from './classify.js';
import { applyExtractedText } from './extract.js';
import { smartSearch, parseQuery } from './search.js';
import { toMessages, toFileText, flattenGroups } from './render.mjs';
import { normalizeForSearch } from './normalize.js';
import { CATEGORY_AR } from './classify.js';

const WEBHOOK_PATH = '/tg';

// ── نطاق الفهرس: قناة واحدة ──
// الفهرس كله (الملفات، البحث، الكوربس) بيتقفل على قناة واحدة. أول قناة
// البوت بيتعمل فيها أدمن هي اللي بتاخده، وبتتحفظ في الإعدادات فتفضل هي
// النطاق بعد كل تشغيل. القنوات التانية بتتسجل في اللوج ومش بتتفهرس.
export const SCOPE_KEY = 'scope_chat';

export async function getScopeChat(store) {
  try {
    const v = await store.getSetting(SCOPE_KEY);
    const s = String(v || '').trim();
    return s || null;
  } catch {
    return null;
  }
}

export { WEBHOOK_PATH };

// أوامر المنيو اللي بتظهر في تيليجرام. الأسماء إنجليزي (تيليجرام بيفرض كده)
// والوصف عربي قصير.
export const BOT_COMMANDS = [
  { command: 's', description: 'بحث في كل حاجة' },
  { command: 'domain', description: 'بحث بدومين' },
  { command: 'user', description: 'بحث بيوزرنيم' },
  { command: 'email', description: 'بحث بإيميل' },
  { command: 'phone', description: 'بحث برقم تليفون' },
  { command: 'ip', description: 'بحث بـ IP' },
  { command: 'cookie', description: 'بحث بكوكيز' },
  { command: 'pass', description: 'بحث بباسورد أو user:pass' },
  { command: 'index', description: 'فهرس الملفات الجديدة في القناة' },
  { command: 'lines', description: 'إجمالي سطور القناة' },
  { command: 'big', description: 'أكبر ملفات القناة' },
  { command: 'help', description: 'كل الأوامر والشرح' },
];

/**
 * بيتنادى في كل تشغيل، عشان المنيو تفضل موجودة لو حد شالها من إعدادات
 * البوت في تيليجرام. الفشل مش قاتل: البوت بيشتغل عادي من غير منيو.
 */
export async function installCommands(messenger, log = () => {}) {
  const out = { menu: false, button: false };
  try {
    const r = await messenger.setMyCommands(BOT_COMMANDS);
    out.menu = Boolean(r?.ok);
    if (!out.menu) log(`منيو الأوامر: ${r?.description || 'فشلت'}`);
  } catch (err) {
    log(`منيو الأوامر: ${err.message}`);
  }
  try {
    const r = await messenger.setChatMenuButton();
    out.button = Boolean(r?.ok);
    if (!out.button) log(`زرار المنيو: ${r?.description || 'فشل'}`);
  } catch (err) {
    log(`زرار المنيو: ${err.message}`);
  }
  return out;
}

// كل تحديث لازم ياخد رد. لو حصل أي استثناء، بنرد بسببه بدل ما نسكت.
let CURRENT_CONFIG = {};

export async function handleUpdate(ctx, update) {
  CURRENT_CONFIG = ctx?.config || CURRENT_CONFIG;
  try {
    return await handleUpdateInner(ctx, update);
  } catch (err) {
    const chatId = update?.message?.chat?.id ?? update?.channel_post?.chat?.id;
    const why = String(err?.message || err).slice(0, 200);
    if (chatId && typeof ctx?.messenger?.sendText === 'function') {
      try {
        await ctx.messenger.sendText(chatId, T.errorLine(why));
      } catch { /* لو حتى الرد فشل، مفيش حاجة تانية نعملها */ }
    }
    return { error: why };
  }
}

async function handleUpdateInner({ store, messenger, config, origin }, update) {
  // البوت اتضاف/اتشال من قناة: أول قناة بيتعمل فيها أدمن بتبقى نطاق الفهرس
  if (update?.my_chat_member) {
    await handleMyChatMember({ store, config }, update.my_chat_member);
    return;
  }
  // زرار الفهرسة (inline): الضغطة بتيجي هنا
  if (update?.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id;
    await messenger.answerCallbackQuery(cq.id, 'تمام، شغال');
    if (chatId) await indexNew({ store, messenger }, chatId);
    return;
  }
  // قناة: كل بوست جديد بيتفهرس لوحده، من غير أي أمر ومن غير رد
  if (update?.channel_post) {
    await handleChannelPost({ store, config }, update.channel_post);
    return;
  }
  // تعديل بوست قديم بيتساب (مش عايزين نسخة تانية من نفس الملف)
  if (update?.edited_channel_post) return;

  const msg = update?.message;
  if (!msg || !msg.chat) return;

  const chatId = msg.chat.id;
  const fromId = msg.from?.id;
  const text = String(msg.text || '').trim();

  // ── أصحاب البوت الجايين من الإعدادات ──
  // ده بيمنع إن كل تشغيل جديد يبدأ من الصفر ويقفل عليه.
  const seeded = (config.allowedIds || []).map(String).filter(Boolean);
  if (seeded.length) {
    const known = (await store.getOwners()).map(String);
    const missing = seeded.filter((id) => !known.includes(id));
    if (missing.length) {
      await store.claimOwner(seeded[0]);
      for (const id of missing) await store.addOwner(id);
    }
  }

  // ── أول تشغيل: التفعيل ──
  let owner = await store.getSetting('owner_id');
  if (!owner) {
    if (!canClaim(config, text, fromId)) {
      await messenger.sendText(chatId, T.LOCKED);
      return;
    }
    owner = await store.claimOwner(fromId);
    const name = msg.from?.first_name || 'يا صاحبي';
    await messenger.sendText(chatId, T.WELCOME(name));
    await messenger.sendText(chatId, T.HELP);
    return;
  }

  // ── تفعيل حساب جديد بنفس كود التفعيل (طارق عنده كذا حساب) ──
  if (/^\/start\b/.test(text) && canClaim(config, text, fromId)) {
    const owners = await store.getOwners();
    if (!owners.map(String).includes(String(fromId))) {
      const list = await store.addOwner(fromId);
      await messenger.sendText(chatId, T.enrolled(fromId, list.length));
      return;
    }
  }

  // ── مين مسموح له ──
  // البوت لطارق بس. أي حد تاني بيتم تجاهله في صمت: مفيش رد،
  // ومفيش أي محتوى من الفهرس ولا أعداد بتتسرّب.
  if (!isAllowed(config, await store.getOwners(), fromId, owner)) {
    await store.log('warn', 'blocked_user', String(fromId));
    return;
  }

  // ── ملف؟ يتفهرس على طول من غير أي أمر ──
  const file = extractFile(msg);
  if (file) {
    await indexFile({ store, messenger }, msg, file);
    return;
  }

  // زرار "افهرس الجديد" في الدردشة بيبعت نصه كرسالة عادية
  if (text === INDEX_LABEL || text.startsWith('🔄')) {
    await indexNew({ store, messenger }, chatId);
    return;
  }

  // أي كلام من غير أمر = بحث في كل حاجة
  if (!text.startsWith('/')) {
    await searchAndReply({ store, messenger, chatId }, text, null);
    return;
  }

  const parts = text.split(/\s+/);
  const cmd = parts[0].replace(/@\w+$/, '').toLowerCase();
  const arg = parts.slice(1).join(' ').trim();

  switch (cmd) {
    case '/start':
    case '/help': {
      if (cmd === '/start') {
        await messenger.sendText(chatId, T.WELCOME(msg.from?.first_name || 'يا صاحبي'));
      }
      // الزرار بيتبعت مع المساعدة عشان يبقى قدامه على طول
      await messenger.sendText(chatId, T.HELP, dmKeyboard());
      return;
    }

    case '/index':
    case '/فهرس': {
      await indexNew({ store, messenger }, chatId);
      return;
    }

    case '/find':
    case '/s':
    case '/domain':
    case '/email':
    case '/user':
    case '/phone':
    case '/ip':
    case '/cookie':
    case '/pass': {
      if (!arg) {
        await messenger.sendText(chatId, T.needArg(`${cmd} مثال`));
        return;
      }
      const kinds = { '/domain': ['domain'], '/email': ['email'], '/user': ['handle'], '/phone': ['phone'], '/ip': ['ip'], '/cookie': ['cookie'], '/pass': ['password'] };
      await searchAndReply({ store, messenger, chatId }, arg, kinds[cmd] || null);
      return;
    }

    case '/cat': {
      if (!arg) {
        await messenger.sendText(chatId, T.needArg(`/cat كتاب\n(التصنيفات: ${Object.values(CATEGORY_AR).join(' · ')})`));
        return;
      }
      const { filters } = parseQuery(arg.includes(':') ? arg : `cat:${arg}`);
      const category = filters.category || arg;
      const rows = await store.listByCategory(category, 20);
      if (!rows.length) {
        await messenger.sendText(chatId, `مفيش حاجة في تصنيف "${T.categoryAr(category)}" لسه.`);
        return;
      }
      await messenger.sendText(
        chatId,
        `${T.catHeader(T.categoryAr(category), rows.length)}\n\n${rows.map(T.found).join('\n')}`,
      );
      return;
    }

    case '/list': {
      const rows = await store.listRecent(20);
      if (!rows.length) {
        await messenger.sendText(chatId, T.listEmpty);
        return;
      }
      await messenger.sendText(
        chatId,
        `${T.listHeader(rows.length)}\n\n${rows.map(T.found).join('\n')}`,
      );
      return;
    }

    case '/review': {
      const rows = await store.listReview(10);
      if (!rows.length) {
        await messenger.sendText(chatId, 'مفيش حاجة محتاجة مراجعة. كل الأسماء واضحة ✅');
        return;
      }
      await messenger.sendText(
        chatId,
        `${T.reviewHeader(rows.length)}\n${rows.map(T.found).join('\n')}`,
      );
      return;
    }

    case '/lines': {
      const t = await store.lineTotal(await getScopeChat(store));
      const fmt = (x) => Number(x || 0).toLocaleString('en-US');
      // الرقم جنب عدد الملفات ومكتوب إنه تقريبي: إعادة قراءة أرشيف بترجّع
      // شريحة تانية، فالعدد بيتحرك. اللي مهم إنه ما ينزلش.
      let msg = `من ${fmt(t.files)} ملف.\nإجمالي السطور: ${fmt(t.lines)} (تقريبي).`;
      if (t.unknown) {
        msg += `\n\n${fmt(t.unknown)} ملف عندهم نص بس العدّ لسه ما اتعملش عليهم — هيتحسبوا بدقة لما يتفكّوا تاني.`;
      }
      await messenger.sendText(chatId, msg);
      return;
    }

    case '/big': {
      const parts = String(arg || '').trim().split(/\s+/).filter(Boolean);
      const runNow = parts[0] === 'تشغيل' || parts[0] === 'run';
      const n = Math.max(1, Math.min(20, Number(runNow ? parts[1] : parts[0]) || 10));
      const rows = await store.topBySize(n);
      if (!rows.length) {
        await messenger.sendText(chatId, 'لسه مفيش ملفات متسجلة.');
        return;
      }
      if (runNow) {
        const queued = await store.queueExtraction(rows.map((r) => r.uid));
        await messenger.sendText(chatId, `حطيت أكبر ${queued} ملف في طابور المعالجة. هتلاقيهم في البحث بعد شوية.`);
        return;
      }
      const body = rows.map((r, i) => `${i + 1}. ${r.title} — ${(Number(r.size || 0) / 1e9).toFixed(2)} GB`).join('\n');
      await messenger.sendText(chatId, `أكبر ${rows.length} ملف في القناة:\n\n${body}\n\nعايز تعالجهم؟ اكتب /big تشغيل ${rows.length}`);
      return;
    }

    case '/stats': {
      const s = await store.stats();
      // الأرقام اللي بتوصف تقدّم الفهرسة نفسها: مقروء / متسجل بالأسماء /
      // لسه ما اتلمسش. من غيرها الرد كان بيعرض عدد الملفات الكلي بس.
      let rq = null;
      let lines = null;
      try {
        const sc = await getScopeChat(store);
        rq = await store.realQueue(sc);
        lines = await store.lineTotal(sc || null);
      } catch { /* الأرقام مش قاتلة */ }
      await messenger.sendText(chatId, T.stats(s, nowSeconds(), rq, lines));
      return;
    }

    case '/del': {
      if (!arg) {
        await messenger.sendText(chatId, T.needArg('/del a1b2c3d4'));
        return;
      }
      const ok = await store.deleteByUid(arg);
      await messenger.sendText(chatId, ok ? T.deleted(arg) : T.notFound(arg));
      return;
    }

    case '/get': {
      if (!arg) {
        await messenger.sendText(chatId, T.needArg('/get a1b2c3d4'));
        return;
      }
      const item = await store.getItem(arg);
      if (!item) {
        await messenger.sendText(chatId, T.notFound(arg));
        return;
      }
      const sent = await messenger.sendItem(chatId, item);
      if (!sent.ok) {
        await messenger.sendText(chatId, `تيليجرام رفض يبعت الملف: ${sent.description || 'خطأ مش معروف'}`);
      }
      return;
    }

    case '/retry': {
      if (!arg) {
        await messenger.sendText(chatId, T.needArg('/retry a1b2c3d4'));
        return;
      }
      const ok = await store.retryByUid(arg);
      await messenger.sendText(chatId, ok ? T.retried(arg) : T.notFound(arg));
      return;
    }

    case '/rename': {
      const [uid, ...rest] = arg.split(/\s+/);
      const newTitle = rest.join(' ').trim();
      if (!uid || !newTitle) {
        await messenger.sendText(chatId, T.needArg('/rename a1b2c3d4 اسم الملف الصح'));
        return;
      }
      const item = await store.getItem(uid);
      if (!item) {
        await messenger.sendText(chatId, T.notFound(uid));
        return;
      }
      const c = classify({
        title: newTitle,
        caption: item.tags,
        mime_type: item.mime_type,
        kind: item.kind,
        size: item.size,
      });
      await store.saveClassification(item.id, { ...c, title: newTitle, classified_at: nowSeconds() });
      await messenger.sendText(chatId, T.renamed(uid, c.clean_title));
      return;
    }

    case '/add': {
      const target = msg.reply_to_message;
      const f = target && extractFile(target);
      if (!f) {
        await messenger.sendText(
          chatId,
          'ردّ على الملف اللي عايز تفهرسه واكتب /add، أو فوروارد الملف نفسه على طول.',
        );
        return;
      }
      await indexFile({ store, messenger }, target, f);
      return;
    }

    // ── إدارة المالكين (المالك بس) ──
    // /owner                 → القايمة
    // /owner add 123456789   → حد بيشوف كل حاجة زي المالك
    // /owner del 123456789   → يتشال في ثانية
    // الآيدي رقم تيليجرام، مش يوزرنيم.
    case '/owner': {
      const bits = String(arg || '').trim().split(/\s+/).filter(Boolean);
      const sub = (bits[0] || '').toLowerCase();
      const target = bits[1] || '';
      const original = String((await store.getSetting('owner_id')) || '');
      if (!sub || sub === 'list' || sub === 'قايمة') {
        const list = await store.getOwners();
        const rows = list.map((x) => `• ${x}${String(x) === original ? ' (الأصلي)' : ''}`);
        await messenger.sendText(
          chatId,
          `المالكين (${list.length}):\n${rows.join('\n')}\n\nزيادة: /owner add الآيدي · شيل: /owner del الآيدي`,
        );
        return;
      }
      if (!target) {
        await messenger.sendText(chatId, T.needArg('/owner add 123456789'));
        return;
      }
      if (!/^\d{3,20}$/.test(target)) {
        await messenger.sendText(
          chatId,
          'المطلوب آيدي رقمي (أرقام بس). اليوزرنيم مش بيتحول لآيدي — أول ما يبعت للبوت أي رسالة، الآيدي بتاعه بيتسجل وأقدر أضيفه.',
        );
        return;
      }
      if (sub === 'add' || sub === 'ضيف') {
        const list = await store.addOwner(target);
        await messenger.sendText(chatId, `اتضاف ${target} كمالك. المالكين بقوا ${list.length}.`);
        return;
      }
      if (sub === 'del' || sub === 'شيل' || sub === 'remove') {
        const r = await store.delOwner(target);
        if (!r.ok && r.why === 'original') {
          await messenger.sendText(chatId, 'الحساب الأصلي ما بيتشالش — ده اللي بيمنع الفهرس إنه يبدأ من الصفر.');
          return;
        }
        await messenger.sendText(chatId, `اتشال ${target}. المالكين بقوا ${r.list.length}.`);
        return;
      }
      await messenger.sendText(chatId, T.needArg('/owner add 123456789  ·  /owner del 123456789  ·  /owner'));
      return;
    }

    case '/setup': {
      const hookUrl = `${origin}${WEBHOOK_PATH}`;
      const r = await setupWebhook({ store, messenger }, hookUrl);
      await messenger.sendText(chatId, r.ok ? T.setup_ok(hookUrl) : T.setup_fail(r.why));
      return;
    }

    case '/ping':
      await messenger.sendText(chatId, 'شغال ✅');
      return;

    default:
      await messenger.sendText(chatId, T.NOT_A_COMMAND);
  }
}

// القائمة المسموحة في مكان واحد: OWNER_ID في الإعدادات، أو المالك اللي اتفعّل،
// زائد ALLOWED_IDS لو حبيت تسمح لحد تاني.
export function isAllowed(config, owners = [], fromId, legacyOwner) {
  const id = String(fromId ?? '');
  if (!id) return false;
  // القائمة ممكن تيجي من الداتابيز (كل حساب اتفعّل بكود) أو من الإعدادات.
  if (owners.map(String).includes(id)) return true;
  if (legacyOwner && id === String(legacyOwner)) return true;
  if (config.ownerId && id === String(config.ownerId)) return true;
  return (config.allowedIds || []).includes(id);
}

export function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

// ── التفعيل ──
function canClaim(config, text, fromId) {
  if (config.ownerId) return String(fromId) === config.ownerId;
  const m = /^\/start(?:@\w+)?(?:\s+(\S+))?/.exec(text);
  if (!m) return false;
  if (!config.setupCode) return true; // مفيش كود → أول واحد يفتح البوت
  return m[1] === config.setupCode;
}

// ── استخراج الملف من أي نوع رسالة ──
export function extractFile(msg) {
  const caption = String(msg.caption || '').trim();
  const capTitle = caption ? caption.split('\n')[0].slice(0, 80) : '';

  const d = msg.document;
  if (d) {
    return {
      kind: 'document',
      file_id: d.file_id,
      file_unique_id: d.file_unique_id,
      title: d.file_name || capTitle || 'ملف',
      mime_type: d.mime_type || '',
      size: d.file_size || 0,
    };
  }

  const v = msg.video;
  if (v) {
    return {
      kind: 'video',
      file_id: v.file_id,
      file_unique_id: v.file_unique_id,
      title: v.file_name || capTitle || 'فيديو',
      mime_type: v.mime_type || 'video/mp4',
      size: v.file_size || 0,
    };
  }

  const a = msg.audio;
  if (a) {
    return {
      kind: 'audio',
      file_id: a.file_id,
      file_unique_id: a.file_unique_id,
      title: a.file_name || a.title || capTitle || 'صوت',
      mime_type: a.mime_type || 'audio/mpeg',
      size: a.file_size || 0,
    };
  }

  const vo = msg.voice;
  if (vo) {
    return {
      kind: 'voice',
      file_id: vo.file_id,
      file_unique_id: vo.file_unique_id,
      title: capTitle || 'رسالة صوتية',
      mime_type: vo.mime_type || 'audio/ogg',
      size: vo.file_size || 0,
    };
  }

  const an = msg.animation;
  if (an) {
    return {
      kind: 'animation',
      file_id: an.file_id,
      file_unique_id: an.file_unique_id,
      title: an.file_name || capTitle || 'صورة متحركة',
      mime_type: an.mime_type || 'video/mp4',
      size: an.file_size || 0,
    };
  }

  if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    return {
      kind: 'photo',
      file_id: p.file_id,
      file_unique_id: p.file_unique_id,
      title: capTitle || 'صورة',
      mime_type: 'image/jpeg',
      size: p.file_size || 0,
    };
  }

  return null;
}

async function indexFile({ store, messenger }, msg, file) {
  const chatId = msg.chat.id;
  const caption = String(msg.caption || '').trim();

  const res = await store.addItem({
    ...file,
    tags: caption, // الكابشن زي ما هو: الباسورد جواه وبيحتاج حالته
    chat_id: msg.chat.id,
    message_id: msg.message_id,
    added_by: msg.from?.id,
  });

  if (res.duplicate) {
    await messenger.sendText(chatId, T.duplicate(res.uid));
    return;
  }

  const row = await store.getItem(res.uid);
  await messenger.sendText(chatId, T.added(row || { ...file, uid: res.uid }));
  const LIMIT = Number(CURRENT_CONFIG.maxDownloadBytes) || 20 * 1024 * 1024;
  if (Number(file.size || 0) > LIMIT) {
    await messenger.sendText(chatId, T.tooBig(file.title || '', (Number(file.size) / 1048576).toFixed(1)));
  }
}

// ── القناة ──
// البوت لازم يكون أدمن في القناة عشان تيليجرام تبعتله channel_post.
// القناة المسموحة بتتحدد في الإعدادات (ALLOWED_CHANNELS)، مش في الكود.
// البحث والرد. قاعدة التسليم: نص عادي لحد 20 نتيجة، وأكتر من كده ملف .txt.
// kinds: لو الأمر محدد نوع (دومين/يوزر/تليفون/IP/كوكي) بنقصر الكيانات عليه.
// السطر المطابق مع اللي حواليه — ده اللي بيتشال من نص الملف الكامل
// نتايج الاسم القوية: الملف اللي اسمه فيه العبارة اللي كتبها أو كل كلماتها.
// ليه؟ لأن رد البحث بيتبني على السطور اللي جوه الملفات، فالملف اللي اسمه زي
// اللي كتبه ومافيهوش الكلمة جواه ما كانش يظهر خالص — وهو أول حاجة يدوّر عليها.
export function strongNameHits(items = [], tokens = [], query = '', max = 5) {
  const ph = normalizeForSearch(String(query || ''));
  const out = [];
  for (const it of items || []) {
    const t = normalizeForSearch(it.clean_title || it.title || '');
    if (!t) continue;
    const allTokens = tokens && tokens.length ? tokens.every((q) => t.includes(q)) : false;
    const hasPhrase = ph ? t.includes(ph) : false;
    if (!hasPhrase && !allTokens) continue;
    out.push({ item: it, why: t === ph ? 'اسم الملف نفسه' : (hasPhrase ? 'العبارة كاملة في الاسم' : 'كل الكلمات في الاسم') });
    if (out.length >= max) break;
  }
  return out;
}

// ترتيب واحد للنتايج: الاسم اللي فيه كلمات الاستعلام كاملة فوق، وبعده
// مطابقات المحتوى، وبعده بقية ترتيب الداتابيز، وبعده سطور المحتوى.
// ليه دالة واحدة؟ لأن الترتيب قبل كده كان بيتكتب مرتين — مرة في الرد ومرة
// في القياس — والاتنين اتفرّقوا: القياس كان بيحط مطابقات المحتوى فوق ترتيب
// الداتابيز والرد كان بيحطها بعده. رقم القياس لازم يوصف اللي المستخدم بيشوفه.
// القياس (٢٥ ديسمبر): متوسط رتبة الهدف ٧٠.٢ والمطابقات بتتضاف بترتيب
// المجموعات؛ بالترتيب ده بقى ٧.٥، واللي فاضل إن مطابقة المحتوى كانت لسه
// بتتزق ورا خمس مطابقات اسم.
// ⚠️ تجربة (٢٦ ديسمبر): طبقة «الاستعلام كله في الاسم» فوق طبقة «كل الكلمات
// في الاسم». الافتراضي مقفول لحد ما القياس على نفس الـ١٢ استعلام يثبت إنه
// بيرفع «أول واحد صح» من غير ما ينزّل «اتلقى» أو «المحتوى».
const ORDER_PHRASE = String(process.env.ORDER_PHRASE || '') === '1';

export function orderResults({ tokens = [], ranked = [], map = [], hits = [], phrase = '' } = {}) {
  const toks = (tokens || []).map((t) => String(t).toLowerCase()).filter(Boolean);
  const tokHits = (o) => {
    const t = String(o && (o.clean_title || o.title) || '').toLowerCase();
    if (!t || !toks.length) return 0;
    let n = 0;
    for (const q of toks) if (t.includes(q)) n += 1;
    return n;
  };
  // أول ظهور لكل ملف، ومصدره: ترتيب الداتابيز الأول (هو الوحيد اللي فيه
  // بيانات كاملة)، وبعده الخريطة، وبعده سطور المحتوى.
  const info = new Map();
  let seq = 0;
  const add = (arr) => {
    for (const o of arr || []) {
      const k = String(o && o.uid != null ? o.uid : '');
      if (!k) continue;
      const prev = info.get(k);
      const n = tokHits(o);
      if (prev) {
        if (n > prev.n) prev.n = n;
        continue;
      }
      info.set(k, { uid: k, obj: o, n, seq: seq++ });
    }
  };
  add(ranked);
  add(map);
  add(hits);
  const list = [...info.values()];
  const full = toks.length ? list.filter((e) => e.n === toks.length) : [];
  const some = list.filter((e) => e.n > 0 && e.n !== toks.length);
  const none = list.filter((e) => !e.n);
  // مفيش كسر تعادل بعدد القطع المطابقة: القياس (٢٦ ديسمبر) قال إنه نزّل
  // «أول واحد صح» من ٥ لـ٤ من غير أي مكسب في «اتلقى» — فاتشال. اللي بيفرّق
  // فعلًا هو إن الاسم فيه كل الكلمات، وبعده ترتيب المصدر (الداتابيز الأول).
  const ph = String(phrase || '').trim().toLowerCase() || toks.join(' ');
  const phraseHit = (e) => {
    const t = String(e && e.obj && (e.obj.clean_title || e.obj.title) || '').toLowerCase();
    return ph && t && t.includes(ph) ? 1 : 0;
  };
  if (ORDER_PHRASE) full.sort((a, b) => phraseHit(b) - phraseHit(a) || a.seq - b.seq);
  else full.sort((a, b) => a.seq - b.seq);
  some.sort((a, b) => b.n - a.n || a.seq - b.seq);
  none.sort((a, b) => a.seq - b.seq);
  return [...full, ...some, ...none].map((e) => e.obj);
}

export function nameHitMessages(hits = [], maxLen = 3800) {
  if (!hits.length) return [];
  const clip = (t, n = 160) => {
    const x = String(t || '').replace(/\s+/g, ' ').trim();
    return x.length > n ? `${x.slice(0, n)}…` : x;
  };
  const blocks = hits.map(({ item, why }) => {
    const title = item.clean_title || item.title || item.uid;
    const snip = clip(item.snippet || item.line || '');
    return `📄 ${title} · ${why}${snip ? `\n   ${snip}` : ''}`;
  });
  const out = [];
  let buf = 'أقرب ملف للي كتبته:\n';
  for (const b of blocks) {
    if ((buf + b).length > maxLen) { out.push(buf); buf = ''; }
    buf += `${b}\n\n`;
  }
  if (buf.trim()) out.push(buf);
  return out;
}

// ── الرد المرتّب ──
// قايمة واحدة مرتّبة بالأحسن الأول: اسم الملف، سبب اختياره، والسطر اللي
// جواه لو موجود. مفيش قسمين (أسماء فوق وسطور تحت) بيتنافسوا على مكان الرد،
// ومفيش "أي مطابقة" بتتعرض لو ملهاش علاقة.
export function answerMessages(items = [], lineByUid = new Map(), maxLen = 3800, opts = {}) {
  if (!items.length) return [];
  const tokens = opts.tokens || [];
  const phrase = normalizeForSearch(String(opts.query || ''));
  const clip = (t, n = 300) => {
    const x = String(t || '').replace(/\s+/g, ' ').trim();
    return x.length > n ? `${x.slice(0, n)}…` : x;
  };
  // سبب اختيار الملف: من اسمه الأول (ده أقوى دليل)، وبعده من سطر المحتوى.
  const whyFor = (it, hit) => {
    const t = normalizeForSearch(it.clean_title || it.title || '');
    if (t) {
      if (phrase && t === phrase) return 'اسم الملف نفسه';
      if (phrase && t.includes(phrase)) return 'العبارة كاملة في الاسم';
      if (tokens.length && tokens.every((q) => t.includes(q))) return 'كل الكلمات في الاسم';
    }
    if (hit && hit.why) return hit.why;
    return '';
  };
  const blocks = items.map((it, i) => {
    const title = it.clean_title || it.title || it.uid;
    const hit = lineByUid.get(String(it.uid));
    const why = whyFor(it, hit);
    const pending = it.text_status && it.text_status !== 'done' ? 'لسه بيتفكّ' : '';
    const tag = [why, pending].filter(Boolean).join(' · ');
    const line = hit && hit.line ? hit.line : (it.line || it.snippet || '');
    const ev = [];
    if (hit && hit.before) ev.push(`   ${clip(hit.before, 160)}`);
    if (line) ev.push(`   ▶ ${clip(line)}${hit && hit.lineno ? ` · سطر ${hit.lineno}` : ''}`);
    if (hit && hit.after) ev.push(`   ${clip(hit.after, 160)}`);
    return `${i + 1}. ${title}${tag ? ` · ${tag}` : ''}${ev.length ? `\n${ev.join('\n')}` : ''}`;
  });
  const head = items.length === 1 ? 'أقرب نتيجة للي كتبته:\n' : `أقرب ${items.length} نتيجة للي كتبته:\n`;
  const out = [];
  let buf = head;
  for (const b of blocks) {
    if ((buf + b).length > maxLen) { out.push(buf); buf = ''; }
    buf += `${b}\n\n`;
  }
  if (buf.trim()) out.push(buf);
  return out;
}

export function corpusMessages(hits = [], maxLen = 3800, total = 0) {
  if (!hits.length) return [];
  const clip = (t, n = 220) => {
    const x = String(t || '').replace(/\s+/g, ' ').trim();
    return x.length > n ? `${x.slice(0, n)}…` : x;
  };
  const blocks = hits.map((h) => {
    const rows = [];
    if (h.before) rows.push(`  ${clip(h.before)}`);
    rows.push(`▶ ${clip(h.line, 400)}`);
    if (h.after) rows.push(`  ${clip(h.after)}`);
    const why = h.why ? ` · ${h.why}` : '';
    return `📄 ${h.title || h.uid} · سطر ${h.lineno}${why}\n${rows.join('\n')}`;
  });
  const out = [];
  let buf = total
    ? `جوّه الملفات — ${total} مطابقة · السطر اللي فيه الكلمة:\n`
    : 'جوّه الملفات — السطر اللي فيه الكلمة:\n';
  for (const b of blocks) {
    if ((buf + b).length > maxLen) { out.push(buf); buf = ''; }
    buf += `${b}\n\n`;
  }
  if (buf.trim()) out.push(buf);
  return out;
}

export function corpusFileText(hits = []) {
  if (!hits.length) return '';
  const rows = hits.map((h) => {
    const around = [h.before ? `  ${h.before}` : null, `▶ ${h.line}`, h.after ? `  ${h.after}` : null].filter(Boolean).join('\n');
    const why = h.why ? ` · ${h.why}` : '';
    return `📄 ${h.title || h.uid} · سطر ${h.lineno}${why}\n${around}`;
  });
  return `\n${'─'.repeat(60)}\nجوّه الملفات (السطر المطابق):\n${rows.join('\n\n')}\n`;
}

// ── زرار الفهرسة ──
// بيدخّل اللي لسه مش في الفهرس بس. الملف اللي ات indexed مرة مابيتلمسش تاني،
// فضغط الزرار مرتين مش بيكرر سطور ولا بيعيد فهرسة حاجة.
export const INDEX_LABEL = '🔄 افهرس الجديد';
const INDEX_CALLBACK = 'index_new';

function dmKeyboard() {
  return { reply_markup: { keyboard: [[{ text: INDEX_LABEL }]], resize_keyboard: true, is_persistent: true } };
}

function channelKeyboard() {
  return { reply_markup: { inline_keyboard: [[{ text: INDEX_LABEL, callback_data: INDEX_CALLBACK }]] } };
}

export async function indexNew({ store, messenger }, chatId) {
  const scope = String((await store.getSetting('scope_chat')) || '').trim();
  const inline = String(chatId).startsWith('-100');
  if (!scope) {
    await messenger.sendText(chatId, 'مفيش قناة متثبتة لسه — مش هفهرس حاجة.', inline ? channelKeyboard() : dmKeyboard());
    return { queued: 0 };
  }
  // كل ملف في القناة لسه ما اتقراش — مش بس اللي نصه ناقص في الكوربس.
  // السؤال الغلط كان بيخلّي الزرار يقول "مفيش جديد" والملفات الجديدة موجودة.
  let need = [];
  try {
    need = await store.unreadForIndex(500, scope);
  } catch { need = []; }
  if (need.length) {
    try { await store.nudgeForIndex(need.map((r) => r.uid)); } catch { /* الطابور هيمشي لوحده */ }
  }
  // بنرفع طلب للـ runner: يسترجع أي ملف القناة ما وصلش للبوت (اترفع وهو واقف)
  try { await store.setSetting('index_requested', String(Date.now())); } catch { /* مش قاتل */ }
  const msg = need.length
    ? `🧾 لقيت ${need.length} ملف في القناة لسه ما اتفهرسوش — حطيتهم في الطابور من غير ما ألمس القناة. هبعتلك هنا اللي خلص منهم.`
    : '✅ كل ملفات القناة متقرّية ومفهرسة — مفيش ملف جديد.';
  await messenger.sendText(chatId, msg, inline ? channelKeyboard() : dmKeyboard());
  return { queued: need.length };
}

export async function searchAndReply({ store, messenger, chatId, search = smartSearch }, query, kinds = null) {
  const FULL = 1000;
  // رد فوري قبل أي حاجة: مفيش رسالة من غير جواب
  const q = String(query || '').trim();
  if (!q) {
    await messenger.sendText(chatId, T.emptyQuery());
    return { total: 0 };
  }
  const quiet = Array.isArray(kinds) && kinds.includes('password');
  await messenger.sendText(chatId, quiet ? T.searchingQuiet() : T.searching(q));
  // أول استعلام بعد تشغيل جديد: فهرس الكلمات/البصمات بيتحمّل هنا، مش عند
  // بداية التشغيل. التحميل بياخد دقايق، فالبوت بيقول «بجهّز» ويبعت تقدّم
  // بدل ما يسكت. الاستعلام الدافي بيعدّي من هنا في ميكروثانية.
  try { await store.corpus?.beforeIndex?.(chatId); } catch { /* الفشل بيتقال في اللوج */ }
  const t0 = Date.now();
  // نطاق البحث = نطاق الفهرس. لو فيه قناة متثبتة، مفيش حاجة من براها بتظهر.
  const scope = await getScopeChat(store);
  const scopeFilters = scope ? { chat_id: scope } : {};
  const full = await search(store, query, { limit: FULL, answerLimit: 8, kinds, filters: scopeFilters });
  // ── كوربس النص الكامل ──
  // البحث هنا بيدور جوّه كل سطر من كل ملف، مش في أول صفحة منه بس، وكل
  // نتيجة بترجع السطر اللي فيه الكلمة والسطر اللي قبله واللي بعده.
  let lineHits = [];
  let mapHit = null;
  try {
    if (store.corpus && full.tokens && full.tokens.length) {
      // ── الخريطة الأول، التنزيل بعدين ──
      // الخريطة بتقول أي كتب فيها الكلمات من غير ما تنزّل حاجة. التنزيل بقى
      // للسطور بس، وبيتنزّل لما المرشحين قليلين بجد — مش ٥٠٠ ميجا عشان
      // الاستعلام يرد «مفيش نتيجة» والكلمة موجودة جوه عشرات الكتب.
      const mapFlag = String(process.env.CORPUS_MAP_ANSWER ?? '1');
      const mapOn = mapFlag !== '0' && mapFlag !== 'off';
      if (mapOn && store.corpus.mapMatches) {
        try {
          // أسماء الملفات اللي الفهرس مش حاملها بتيجي من خريطة «قطعة ← ملفات»
          // المحفوظة في الحالة — من غير تنزيل ولا مسح.
          const resolveUids = async (pieces) => {
            if (typeof store.settingsByKeys !== 'function') return [];
            const rows = await store.settingsByKeys((pieces || []).map((n) => `piece_uids_${n}`));
            const out = [];
            for (const r of rows || []) {
              for (const u of String(r.value || '').split(' ')) if (u) out.push(u);
            }
            return out;
          };
          mapHit = await store.corpus.mapMatches(full.tokens, { resolveUids });
          // القطع اللي الاستعلام وصّلها بتتعدّ، عشان تعبئة الأسماء تبدأ بيها.
          try { store.corpus.notePieces?.(mapHit?.pieces || []); } catch { /* العدّ مش قاتل */ }
          messenger.log?.(`بحث/خريطة: ${mapHit.groups} مجموعة · ${mapHit.uids.length} ملف · ${mapHit.pieces.length} قطعة · ${mapHit.complete ? 'كل الكلمات' : 'بعض الكلمات'}`);
        } catch { mapHit = null; }
      }
      const snippetMax = Math.max(1, Number(process.env.CORPUS_SNIPPET_MAX_PIECES || 50) || 50);
      // أسماء الملفات من الخريطة. لو الخريطة عارفة القطع بس مش أسماءها
      // (بلوكات قديمة)، مفيش إجابة بلا تنزيل — فبننزّل بالمسار القديم.
      const mayDownload = !mapHit || mapHit.pieces.length <= snippetMax || mapHit.noUids;
      if (!mayDownload) messenger.log?.(`بحث/قطع: اتخطى التنزيل — ${mapHit.groups} ملف من الخريطة، والقطع ${mapHit.pieces.length} أكتر من ${snippetMax}`);
      // التحميل الانتقائي: بننزّل بس القطع اللي البصمة قالت إن فيها الكلمات.
      // لما يكون مقفول، الدالة بترجع على طول ومفيش أي تغيير.
      if (mayDownload && store.corpus.ensurePiecesFor) {
        // سقف الشات ثابت ومستقل عن سقف القياس في الخلفية: الرد لازم ييجي
        // في ثواني، ورفع سقف القياس ما بيبطّئش ردود المستخدم.
        const chatPieces = Math.max(1, Number(process.env.CORPUS_CHAT_PIECES || 60) || 60);
        // ⚠️ السقف الحقيقي هو البايتات: ٦٠ قطعة بقوا ٦-١٢ جيجا (١٢-٣٠ دقيقة)
        // بعد ما الفهرس كبر. ٥٠٠ ميجا = ~١٥ ثانية على ٣٥ ميجا/ثانية.
        const chatBytes = Math.max(1, Number(process.env.CORPUS_CHAT_BYTES || 500 * 1024 * 1024) || 500 * 1024 * 1024);
        // قياس قبل خطوة القطع: كام كلمة وكام مرشح من الترتيب.
        try { messenger.log?.(`بحث/ترتيب: ${Date.now() - t0} مللي · ${(full.tokens || []).length} كلمة`); } catch { /* القياس مش قاتل */ }
        const tPieces = Date.now();
        // ⚠️ الرد ما يستناش التنزيل كله: ٤٧٢ ميجا على ~١.٨ ميجا/ثانية = ١٩١
        // ثانية (مقاس في التشغيل 49653596347)، والمسح نفسه ٥٩ مللي. فبنستنى
        // لحد مهلة قصيرة، والباقي بيكمّل في الخلفية عشان البحث اللي بعده
        // يلاقيه على الديسك. الرد بيطلع باللي مفتوح دلوقتي.
        // ⚠️ الرد ما بينزّلش قطع خالص. المقاس: كل استعلام بيحتاج ٣٠٠-٥٠٠ ميجا
        // قطع، وبأسرع سرعة (١٢-١٤ ميجا/ث بعد التوازي) ده ١٠-٢٥ ثانية انتظار
        // قبل أي كلمة تظهر. فبنستخدم القطع اللي مفتوحة دلوقتي بس، والتنزيل
        // بيكمّل في الخلفية عشان البحث اللي بعده يلاقيها على الديسك.
        // ⚠️ مهلة ٨ ثواني مش صفر: الداتابيز بتفهرس أول ١٢٠٠ حرف بس من كل ملف
        // (CHUNK_SIZE 400 × MAX_CHUNKS 3)، فأي كلمة أعمق من كده مش موجودة فيها
        // — الكوربس هو اللي بيلاقيها. «صفر انتظار» كان معناه رد «مفيش نتيجة»
        // من غير ما ندور في المحتوى أصلاً.
        const chatDeadline = Math.max(0, Number(process.env.CORPUS_CHAT_DEADLINE_MS || 8000) || 0);
        let pieces = null;
        try { pieces = await store.corpus.ensurePiecesFor(full.tokens, { maxPieces: chatPieces, maxBytes: chatBytes, deadlineMs: chatDeadline, noWait: chatDeadline === 0 }); } catch { /* البحث بيكمل بالقطع اللي موجودة */ }
        // التنزيل في الخلفية: نفس الاختيار، من غير مهلة ومن غير ما الرد يستناه.
        if (pieces && pieces.late) {
          Promise.resolve()
            .then(() => store.corpus.ensurePiecesFor(full.tokens, { maxPieces: chatPieces, maxBytes: chatBytes }))
            .catch(() => { /* التنزيل الخلفي مش قاتل */ });
        }
        // قياس بعد خطوة القطع: الوقت والبايتات والقطع — الرقم اللي بيشرح الانتظار.
        try {
          const mb = Math.round((Number(pieces?.bytes) || 0) / 1048576);
          const dl = Math.round((Number(pieces?.downloaded) || 0) / 1048576);
          messenger.log?.(`بحث/قطع: ${Date.now() - tPieces} مللي · ${Number(pieces?.opened) || 0} جديدة · ${Number(pieces?.reused) || 0} من الديسك · ${mb} ميجا (نزّل ${dl}) · ${Number(pieces?.candidates) || 0} مرشح${pieces?.capped ? ' (سقف)' : ''}`);
        } catch { /* القياس مش قاتل */ }
      }
      // قياس المسح نفسه (بعد ما القطع بقت مفتوحة): ده اللي بيفرّق بين
      // «التنزيل» و«البحث جوّه القطع» — اتنين زمن مختلفين تمامًا.
      const tScan = Date.now();
      lineHits = mayDownload ? store.corpus.search(full.tokens, { limit: 8, weights: full.weights }) : [];
      try {
        const segs = store.corpus._segments ? store.corpus._segments.length : 0;
        messenger.log?.(`بحث/مسح: ${Date.now() - tScan} مللي · ${segs} قطعة مفتوحة · ${lineHits.length} سطر`);
      } catch { /* القياس مش قاتل */ }
    }
  } catch { lineHits = []; }
  // ── الرد = الترتيب ──
  // قبل كده الرد كان بيتغيّر لسطور المحتوى لما تلاقي أي سطر، فالترتيب
  // (أحسن ملف) كان بيتشال من قدام المستخدم. دلوقتي في قايمة واحدة مرتبة:
  // الملفات اللي عدّت حكم الصلة، وكل واحدة معاها السطر اللي جواها لو موجود.
  const isEntity = Array.isArray(kinds) && kinds.length > 0;
  const ranked = isEntity ? flattenGroups(full.groups) : [...(full.items || []), ...flattenGroups(full.groups)];
  // السطر الأقوى لكل ملف: بيتحط تحت اسمه كدليل، مش كبديل عن الترتيب.
  const lineByUid = new Map();
  for (const h of lineHits) {
    const k = String(h.uid);
    const prev = lineByUid.get(k);
    if (!prev || (h.score || 0) > (prev.score || 0)) lineByUid.set(k, h);
  }
  // لو الفهرس النصي لقى ملفات ما دخلتش الترتيب، دي نتيجة كمان — بس برضه
  // بترتيبها، ومحدودة، ومش بتزقّ الترتيب برّا الصورة.
  const rankedUids = new Set(ranked.map((r) => String(r.uid)));
  const contentOnly = [...lineByUid.values()]
    .filter((h) => !rankedUids.has(String(h.uid)))
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .slice(0, 3)
    .map((h) => ({ uid: h.uid, title: h.title, clean_title: h.title, line: h.line, snippet: h.line }));
  // مطابقات الخريطة: كتب فيها الكلمات نفسها، من غير أي تنزيل
  const mapOnly = [];
  let mapCandidates = [];
  if (mapHit && mapHit.uids && mapHit.uids.length) {
    const seen = new Set(ranked.map((r) => String(r.uid)));
    const pool = mapHit.uids.filter((u) => !seen.has(String(u))).slice(0, 300);
    // مطابقات الخريطة كلها بتدخل الترتيب، والترتيب هو اللي بيقرر مين فوق
    // (شوف orderResults): الاسم اللي فيه كل الكلمات، وبعده الدليل من المحتوى.
    // قبل كده كانت بتتقص لخمسة بترتيب اسم بس، فالكتاب اللي اسمه مش فيه
    // الكلمات كان بيتشال قبل ما حد يشوفه.
    const toks = (full.tokens || []).map((t) => String(t).toLowerCase()).filter(Boolean);
    const scoreOf = (it) => {
      const t = String(it?.clean_title || it?.title || '').toLowerCase();
      if (!t || !toks.length) return 0;
      let n = 0;
      for (const q of toks) if (t.includes(q)) n += 1;
      return n === toks.length ? n + 2 : n;
    };
    let items = [];
    try {
      items = typeof store.itemsByUids === 'function' ? await store.itemsByUids(pool) : [];
    } catch { items = []; }
    if (!items.length) {
      for (const u of pool.slice(0, 5)) {
        try { const it = await store.getItem(u); if (it) items.push(it); } catch { /* مش قاتل */ }
      }
    }
    mapCandidates = items.map((it) => ({ uid: it.uid, title: it.clean_title || it.title, clean_title: it.clean_title || it.title, inside: true }));
    mapCandidates
      .slice()
      .sort((a, b) => scoreOf(b) - scoreOf(a))
      .slice(0, 5)
      .forEach((it) => mapOnly.push(it));
  }
  // الترتيب واحد للرد والقياس: نفس الدالة، عشان الرقم اللي بنقيسه يوصف
  // اللي المستخدم بيشوفه.
  const answer = isEntity
    ? [...ranked, ...mapOnly, ...contentOnly].slice(0, 8)
    : orderResults({ tokens: full.tokens, phrase: query, ranked, map: mapCandidates.length ? mapCandidates : mapOnly, hits: contentOnly }).slice(0, 8);
  // العدد اللي في الملف المرفق: كل اللي عدّى حكم الصلة، مش الخمسة اللي في الرد.
  const inFile = (full.fileItems || full.items || []).length + full.groups.length;
  const total = Math.max(answer.length, inFile + mapOnly.length);
  // قياس حقيقي لزمن البحث: بيتسجل في لوج التشغيل (من غير نص الكويري).
  // التالت من التلات سطور: بعد ما الرد اتجمّع، قبل ما يتبعت.
  try {
    messenger.log?.(`بحث/رد: ${Date.now() - t0} مللي · ${total} نتيجة · ${lineHits.length} سطر`);
    messenger.log?.(`بحث · ${Date.now() - t0} مللي · ${total} نتيجة · ${lineHits.length} سطر من الملفات`);
  } catch { /* القياس مش قاتل */ }

  if (!total) {
    await messenger.sendText(chatId, T.findNone(query));
    return { total: 0 };
  }

  const all = { ...full, items: isEntity ? flattenGroups(full.groups) : [...mapOnly, ...(full.fileItems || full.items || []), ...flattenGroups(full.groups)] };
  const lines2 = lineHits;
  // ── شكل الرد: العدد وملف واحد بس ──
  // البحث بيرد برقم واحد وملف واحد: العدد في الرسالة، وكل التفاصيل جوه
  // الملف (اسم الملف والسطر اللي فيه الكلمة). مفيش قايمة في الشات، ومفيش
  // سطر "وفيه كذا نتيجة كمان" — كانوا بيخلوا الرد أطول من الإجابة نفسها.
  // الاستثناء: البحث في الكيانات (تليفون/باسورد) بيفضل زي ما هو، لأن
  // الإجابة هي الكيان نفسه، مش ملف يتفتح.
  if (!isEntity) {
    await messenger.sendText(chatId, `${total} نتيجة`);
    let ok = false;
    if (typeof messenger.sendDocument === 'function') {
      // الملف لازم يقول نفس رقم الرسالة. قسم الترتيب بيتشال لما يكون فاضي
      // وفيه سطور مطابقة، وإلا الملف بيقول "٢ نتيجة" وبعده "لقيت ٠ مطابقة".
      const rankedBody = toFileText(all, total);
      // الترتيب من غير ولا سطر مطابق: بدل ما نكتب "لقيت ٠ مطابقة" تحت رقم
      // فوقه ٢، بنكتب أسماء الملفات اللي طلعت بالاسم. الملف ما يناقضش نفسه.
      const emptyRanked = /^لقيت 0 مطابقة/.test(rankedBody);
      // الاسم لوحده مش كفاية: الملف اللي محتواه لسه ما اتفكّش لازم يقول كده
      // في الملف كمان، زي ما كان بيقوله في الشات — وإلا «1 نتيجة» بتبان
      // إجابة كاملة وهي من الاسم بس.
      const nameList = emptyRanked && (all.items || []).length
        ? `الملفات اللي اسمها مطابق:\n${(all.items || []).map((it, i) => {
            const pending = it.text_status && it.text_status !== 'done' ? ' · لسه بيتفكّ' : '';
            return `${i + 1}. ${it.clean_title || it.title}${pending}`;
          }).join('\n')}\n`
        : '';
      const body = `${total} نتيجة\n${corpusFileText(lines2)}${emptyRanked ? nameList : rankedBody}`;
      const sent = await messenger.sendDocument(chatId, {
        buffer: new TextEncoder().encode(body),
        filename: `results-${String(query).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 30)}.txt`,
      });
      ok = Boolean(sent?.ok);
      if (!ok) {
        try { await store.log('error', 'results_file_failed', String(sent?.description || 'من غير سبب').slice(0, 300)); } catch { /* اللوج مش قاتل */ }
      }
    }
    return { total, file: ok };
  }
  const msgs = answerMessages(answer, lineByUid, 3800, { tokens: full.tokens, query });
  for (const msg of msgs) await messenger.sendText(chatId, msg);
  // لو فيه مطابقات حقيقية أكتر من اللي اتعرض، بنقول كده في سطر واحد — عشان
  // ما يفتكرش إن دي كل النتايج.
  const shownCount = answer.length;
  const moreCount = Math.max(0, (full.fileItems || []).length - shownCount);
  if (moreCount > 0) {
    try { await messenger.sendText(chatId, `…وفيه ${moreCount} نتيجة مطابقة كمان. ضيّق البحث بكلمة زيادة أو شوف الملف المرفق.`); } catch { /* الرد مش قاتل */ }
  }

  let fileOk = false;
  if (typeof messenger.sendDocument === 'function') {
    const sent = await messenger.sendDocument(chatId, {
      buffer: new TextEncoder().encode(`${corpusFileText(lines2)}${toFileText(all, total)}`),
      filename: `results-${query.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 30)}.txt`,
      caption: `${total} نتيجة لـ "${query}" — الترتيب في الرسالة، والملف فيه التفاصيل`,
    });
    fileOk = Boolean(sent?.ok);
    // الملف مش قاتل: النص كله اتبعت خلاص فوق، والسبب بيتسجل
    if (!fileOk) {
      try { await store.log('error', 'results_file_failed', String(sent?.description || 'من غير سبب').slice(0, 300)); } catch { /* اللوج مش قاتل */ }
    }
  }
  return { total, file: fileOk };
}

// ملف النتايج: كل اللي طلع، بالاسم والكود والتصنيف والحجم والمقتطف
export function resultsFile(query, res) {
  const lines = [
    `نتايج البحث عن: ${query}`,
    `العدد: ${res.items.length + res.groups.length}`,
    `التاريخ: ${new Date().toISOString()}`,
    '─'.repeat(60),
    '',
  ];
  res.items.forEach((it, i) => {
    lines.push(`${i + 1}. ${it.clean_title || it.title}`);
    lines.push(`   الكود: ${it.uid} · ${T.categoryAr(it.category)} · ${T.fmtSize(it.size)}`);
    if (it.snippet) lines.push(`   جوه الملف: ${String(it.snippet).replace(/\s+/g, ' ').slice(0, 200)}`);
    lines.push('');
  });
  for (const g of res.groups) {
    lines.push(`■ ${g.label} (${g.kind}) — ${g.hits.length} ملف`);
    for (const h of g.hits) {
      lines.push(`   • ${h.title} · ${h.uid} · موضع ${h.char_start}`);
      if (h.snippet) lines.push(`     ${String(h.snippet).replace(/\s+/g, ' ').slice(0, 200)}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function isAllowedChannel(config, chatId) {
  const list = (config?.allowedChannels || []).map(String);
  return list.includes(String(chatId));
}

// ── تثبيت النطاق ──
// البوت لما بيتعمل أدمن في قناة، تيليجرام بيبعت my_chat_member. أول قناة
// بتحصل على النطاق لو لسه فاضي؛ أي قناة تانية بتتسجل ومش بتتفهرس.
async function handleMyChatMember({ store }, m) {
  const chat = m?.chat;
  if (!chat || chat.type !== 'channel') return;
  const status = String(m?.new_chat_member?.status || '');
  if (status !== 'administrator' && status !== 'creator') return;
  const current = await getScopeChat(store);
  if (current) {
    if (String(current) !== String(chat.id)) await store.log('info', 'scope_ignored', String(chat.id));
    return;
  }
  await store.setSetting(SCOPE_KEY, String(chat.id));
  await store.log('info', 'scope_bound', String(chat.id));
}

// القناة دي داخل النطاق؟ لو النطاق لسه ما اتثبتش، أول قناة مش من القوايم
// القديمة بتاخده (عشان لو تحديث الأدمن اتأخر أو ضاع، البوت ما يقفش).
const SCOPE_TITLE = 'ميكو';

async function channelInScope(store, config, chat) {
  const chatId = chat?.id;
  const scope = await getScopeChat(store);
  if (scope) return String(scope) === String(chatId);
  // ما بناخدش أي قناة وخلاص: لازم تكون القناة المطلوبة بالاسم، عشان
  // البوست الجاي من قناة تانية ما يخطفش النطاق.
  const title = String(chat?.title || '').trim();
  if (!title.includes(SCOPE_TITLE)) return false;
  await store.setSetting(SCOPE_KEY, String(chatId));
  await store.log('info', 'scope_bound', String(chatId));
  return true;
}

async function handleChannelPost({ store, config }, post) {
  const chatId = post?.chat?.id;
  if (!chatId) return;
  if (!(await channelInScope(store, config, post?.chat))) {
    await store.log('warn', 'blocked_channel', String(chatId));
    return;
  }

  const owner = await store.getSetting('owner_id');
  const base = {
    chat_id: chatId,
    message_id: post.message_id,
    added_by: owner ? Number(owner) : null,
  };

  const file = extractFile(post);
  if (file) {
    const res = await store.addItem({
      ...file,
      tags: String(post.caption || '').toLowerCase(),
      ...base,
    });
    await store.log('info', res.duplicate ? 'channel_dup' : 'channel_add', res.uid);
    return;
  }

  // أمر في القناة: /index بيدي زرار الفهرسة
  const cmdText = String(post.text || '').trim().toLowerCase();
  if (cmdText === '/index' || cmdText === '/فهرس' || cmdText.startsWith('/index@')) {
    const need = await store.unreadForIndex(500, chatId).catch(() => []);
    const msg = need.length
      ? `🧾 ${need.length} ملف في القناة لسه ما اتفهرسوش. اضغط الزرار.`
      : '✅ كل ملفات القناة متقرّية ومفهرسة — مفيش ملف جديد.';
    await messenger.sendText(chatId, msg, channelKeyboard());
    return;
  }

  // بوست نصي: النص نفسه بيتفهرس كأنه محتوى ملف
  const text = String(post.text || '').trim();
  if (text.length < 40) return;
  const key = `ch:${chatId}:${post.message_id}`;
  const res = await store.addItem({
    kind: 'post',
    file_id: `text:${key}`,
    file_unique_id: key,
    title: text.split('\n')[0].slice(0, 80),
    mime_type: 'text/plain',
    size: text.length,
    tags: '',
    ...base,
  });
  if (res.duplicate) return;
  const row = await store.getItem(res.uid);
  const out = applyExtractedText(row || {}, text, config.extractMaxChars);
  await store.ingestText(res.uid, { ...out, extracted_at: nowSeconds() });
  await store.log('info', 'channel_text', res.uid);
}

// ── ظبط الويبهوك ──
export async function setupWebhook({ store, messenger }, hookUrl) {
  const secret = randomHex(24);
  const r = await messenger.setWebhook(hookUrl, secret);
  if (!r.ok) return { ok: false, why: r.description || 'خطأ مش معروف' };
  await store.setSetting('webhook_secret', secret);
  await store.setSetting('webhook_url', hookUrl);
  await store.setSetting('last_heal', nowSeconds());
  return { ok: true };
}

export function randomHex(bytes = 4) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

// صفحة أول فتحة: بتظبط الويبهوك لوحدها، لأن البوت من غير ويبهوك
// ما بيستقبلش أي رسالة، فمفيش /start يشتغل من الأساس.
export async function firstRun({ store, messenger, origin }) {
  const hookUrl = `${origin}${WEBHOOK_PATH}`;
  const stored = await store.getSetting('webhook_url');
  const secret = await store.getSetting('webhook_secret');

  let note = 'الويبهوك كان متظبط خلاص.';
  if (stored !== hookUrl || !secret) {
    const r = await setupWebhook({ store, messenger }, hookUrl);
    note = r.ok ? `الويبهوك اتظبط على:\n${hookUrl}` : `الويبهوك مظبطش. تيليجرام قال: ${r.why}`;
  }

  const me = await messenger.getMe();
  const owner = await store.getSetting('owner_id');

  // مفيش أي محتوى من الفهرس ولا أعداد هنا: الصفحة دي مفتوحة لأي حد يعرف الرابط
  return [
    'reven archive bot',
    '',
    note,
    me.ok && me.username ? `البوت: @${me.username}` : 'البوت: معرفتش أجيب اسمه، راجع توكن البوت.',
    owner
      ? 'البوت متفعّل ومقفول على صاحبه.'
      : 'لسه مفيش مالك. ابعت /start ومعاه كود التفعيل من حسابك في تيليجرام.',
    '',
    'كود التفعيل في SETUP_CODE جوه wrangler.toml.',
  ].join('\n');
}
