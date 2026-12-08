// ═══════════════════════════════════════════════════════════════════════
//  التطبيق نفسه — من غير أي حاجة خاصة بمنصة.
//  بياخد store و messenger و config، وبيرجّع معالجات جاهزة:
//    handleFetch(request)  ← ويبهوك تيليجرام (Request/Response قياسيين)
//    handleUpdate(update)  ← لو بتسحب الرسائل بـ long polling
//    handleTick()          ← اللوب
//  كلاودفلير بينده التلاتة من index.js، والـ runner المحلي بينده نفس التلاتة.
// ═══════════════════════════════════════════════════════════════════════

import { handleUpdate as handleUpdateCore, firstRun, WEBHOOK_PATH } from './core/commands.js';
import { handleJobs, handleIngest, handleExtractFail } from './core/api.js';
import { runTick } from './core/loop.js';

function text(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function createApp({ store, messenger, config }) {
  const ctx = { store, messenger, config };

  async function handleFetch(request) {
    const url = new URL(request.url);
    ctx.origin = url.origin;

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return text(await firstRun(ctx));
    }

    // ── واجهة الـ extractor (سكربت على جهاز المستخدم) ──
    if (url.pathname === '/jobs' || url.pathname === '/ingest' || url.pathname === '/extract-fail') {
      const expected = String(config.extractToken || '');
      if (!expected) return text('extractor مش متظبط: حط EXTRACT_TOKEN', 503);
      const given = request.headers.get('x-extract-token') || url.searchParams.get('token') || '';
      if (given !== expected) return text('forbidden', 403);

      if (url.pathname === '/jobs') {
        return json(await handleJobs({ store }, url.searchParams.get('limit')));
      }
      if (request.method !== 'POST') return text('method not allowed', 405);
      let body;
      try {
        body = await request.json();
      } catch {
        return text('bad json', 400);
      }
      const handler = url.pathname === '/ingest' ? handleIngest : handleExtractFail;
      return json(await handler({ store, config }, body));
    }

    if (url.pathname !== WEBHOOK_PATH) return text('not found', 404);
    if (request.method !== 'POST') return text('method not allowed', 405);

    // الويبهوك متحمي بهيدر سري بيحطه تيليجرام في كل رسالة
    const secret = await store.getSetting('webhook_secret');
    if (secret && request.headers.get('x-telegram-bot-api-secret-token') !== secret) {
      return text('forbidden', 403);
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return text('bad json', 400);
    }

    try {
      await handleUpdateCore(ctx, update);
    } catch (err) {
      await store.log('error', 'update_failed', err?.stack || String(err));
    }

    // دايماً 200: لو رجّعنا خطأ، تيليجرام هيبعت نفس الرسالة تاني ونتكرر
    return text('ok');
  }

  async function handleUpdate(update) {
    try {
      await handleUpdateCore(ctx, update);
    } catch (err) {
      await store.log('error', 'update_failed', err?.stack || String(err));
    }
  }

  async function handleTick() {
    try {
      return await runTick(ctx);
    } catch (err) {
      const msg = String(err?.message || err);
      await store.log('error', 'tick_failed', err?.stack || msg);
      await store.setSetting('last_error', msg.slice(0, 300));
      return { processed: 0, state: 'error' };
    }
  }

  return { handleFetch, handleUpdate, handleTick, ctx };
}
