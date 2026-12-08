// ═══════════════════════════════════════════════════════════════════════
//  REVEN Archive Bot — مدخل Cloudflare Workers
//  رفيع عن قصد: بيركّب الـ adapters وبيسلّم لـ app.js
//  نفس التطبيق بيشتغل محلياً من runner/local.mjs (شوف README).
// ═══════════════════════════════════════════════════════════════════════

import { createApp } from './app.js';
import { readConfig } from './core/ports.js';
import { createD1Store } from './adapters/cloudflare/store-d1.js';
import { createTelegramMessenger } from './adapters/telegram-api.js';

function build(env) {
  return createApp({
    store: createD1Store(env),
    messenger: createTelegramMessenger(env),
    config: readConfig(env),
  });
}

export default {
  async fetch(request, env) {
    return build(env).handleFetch(request);
  },

  // اللوب: كرون تريجر كل دقيقة
  async scheduled(event, env) {
    await build(env).handleTick();
  },
};
