// ═══════════════════════════════════════════════════════════════════════
//  تخزين في الذاكرة — بينفّذ نفس واجهة store اللي في core/ports.js
//  من غير أي داتابيز. منه بتشوف إن الـ core مش مربوط بكلاودفلير،
//  وده نفس الشكل اللي تكتب بيه adapter لأي داتابيز تانية.
//  بيستخدم في اختبارات المنطق (test/unit.test.mjs).
// ═══════════════════════════════════════════════════════════════════════

import { normalizeForSearch } from '../src/core/normalize.js';

const nowS = () => Math.floor(Date.now() / 1000);

export function createMemoryStore() {
  const rows = [];
  const settings = new Map();
  let nextId = 1;

  const pick = (r) => ({ ...r });

  function matches(row, tokens, mode) {
    if (!tokens.length) return true;
    const text = ` ${row.search_text} `;
    const hit = (t) => text.includes(t);
    return mode === 'any' ? tokens.some(hit) : tokens.every(hit);
  }

  function withFilters(row, filters) {
    if (filters.category && row.category !== filters.category) return false;
    if (filters.ext && row.ext !== filters.ext) return false;
    if (filters.kind && row.kind !== filters.kind) return false;
    if (filters.tag && !String(row.tags).includes(filters.tag)) return false;
    return true;
  }

  return {
    async getSetting(key) {
      return settings.has(key) ? settings.get(key) : null;
    },
    async setSetting(key, value) {
      settings.set(key, String(value));
    },
    async delSetting(key) {
      settings.delete(key);
    },
    async getOwners() {
      const raw = this.settings?.owners;
      try { return JSON.parse(raw || '[]'); } catch { return []; }
    },
    async addOwner(userId) {
      const list = await this.getOwners();
      const legacy = await this.getSetting('owner_id');
      if (legacy && !list.includes(String(legacy))) list.unshift(String(legacy));
      if (!list.includes(String(userId))) list.push(String(userId));
      await this.setSetting('owners', JSON.stringify(list));
      await this.claimOwner(userId);
      return list;
    },
    async claimOwner(userId) {
      if (!settings.has('owner_id')) settings.set('owner_id', String(userId));
      return settings.get('owner_id');
    },

    async addItem(it) {
      const dup = it.file_unique_id
        ? rows.find((r) => r.file_unique_id === it.file_unique_id)
        : null;
      if (dup) return { uid: dup.uid, duplicate: true };

      const row = {
        id: nextId++,
        uid: Math.random().toString(16).slice(2, 10),
        file_id: it.file_id,
        file_unique_id: it.file_unique_id || null,
        kind: it.kind || 'document',
        title: it.title,
        clean_title: '',
        mime_type: it.mime_type || '',
        ext: '',
        size: it.size || 0,
        category: 'other',
        tags: it.tags || '',
        search_text: normalizeForSearch(`${it.title} ${it.tags || ''}`),
        confidence: 0,
        needs_review: 0,
        classified_at: null,
        status: 'pending',
        text_status: 'none',
        text_excerpt: '',
        text_chars: 0,
        cursor: null,
        ticks: 0,
        attempts: 0,
        locked_at: null,
        result: null,
        last_error: null,
        added_at: it.added_at || nowS(),
        updated_at: nowS(),
      };
      rows.push(row);
      return { uid: row.uid, duplicate: false };
    },

    async getItem(uid) {
      const row = rows.find((r) => r.uid === uid);
      return row ? pick(row) : null;
    },

    async saveClassification(id, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      for (const [k, v] of Object.entries(patch)) {
        row[k] = Array.isArray(v) ? v.join(' ') : v;
      }
      row.needs_review = row.needs_review ? 1 : 0;
      row.updated_at = nowS();
    },

    async deleteByUid(uid) {
      const i = rows.findIndex((r) => r.uid === uid);
      if (i === -1) return false;
      rows.splice(i, 1);
      return true;
    },

    async retryByUid(uid) {
      const row = rows.find((r) => r.uid === uid);
      if (!row || !['failed', 'done'].includes(row.status)) return false;
      row.status = 'pending';
      row.attempts = 0;
      row.cursor = null;
      row.last_error = null;
      row.locked_at = null;
      return true;
    },

    async claimNext(staleBefore) {
      const row = rows.find(
        (r) => r.status === 'pending' || (r.status === 'working' && (r.locked_at || 0) < staleBefore),
      );
      if (!row) return null;
      row.status = 'working';
      row.locked_at = nowS();
      row.ticks += 1;
      return pick(row);
    },

    async finishItem(id, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      if (patch.status) row.status = patch.status;
      if ('result' in patch) row.result = patch.result;
      if ('cursor' in patch) row.cursor = patch.cursor;
      if ('error' in patch) row.last_error = patch.error;
      if ('attempts' in patch) row.attempts = patch.attempts;
      row.locked_at = null;
      row.updated_at = nowS();
    },

    async searchCandidates({ tokens = [], mode = 'all', filters = {}, limit = 40 }) {
      return rows
        .filter((r) => withFilters(r, filters) && matches(r, tokens, mode))
        .sort((a, b) => b.added_at - a.added_at)
        .slice(0, limit)
        .map(pick);
    },

    async recent(limit = 300, filters = {}) {
      return rows
        .filter((r) => withFilters(r, filters))
        .sort((a, b) => b.added_at - a.added_at)
        .slice(0, limit)
        .map(pick);
    },

    async listRecent(limit = 20) {
      return [...rows].sort((a, b) => b.added_at - a.added_at).slice(0, limit).map(pick);
    },

    async listByCategory(category, limit = 20) {
      return rows.filter((r) => r.category === category).slice(0, limit).map(pick);
    },

    async listReview(limit = 10) {
      return rows.filter((r) => r.needs_review).slice(0, limit).map(pick);
    },

    async takeJobs(limit = 20) {
      const t = Math.floor(Date.now() / 1000);
      return rows
        .filter((r) => r.text_status === 'queued' && !(Number(r.retry_after || 0) > t))
        .slice(0, limit)
        .map((r) => ({
          uid: r.uid, file_id: r.file_id, title: r.title, clean_title: r.clean_title,
          mime_type: r.mime_type, size: r.size, ext: r.ext, kind: r.kind, attempts: r.attempts || 0,
        }));
    },

    async deferItem(uid, seconds) {
      const row = rows.find((r) => r.uid === uid);
      if (!row) return 0;
      row.retry_after = Math.floor(Date.now() / 1000) + Math.max(0, Number(seconds) || 0);
      return 1;
    },

    async ingestText(uid, patch) {
      const row = rows.find((r) => r.uid === uid);
      if (!row) return;
      if (patch.status) row.text_status = patch.status;
      if ('text_excerpt' in patch) row.text_excerpt = patch.text_excerpt || '';
      if ('text_chars' in patch) row.text_chars = patch.text_chars || 0;
      if ('search_text' in patch) row.search_text = patch.search_text;
      if ('extracted_at' in patch) row.extracted_at = patch.extracted_at;
      if ('error' in patch) row.extract_error = patch.error;
      if (patch.chunks) row._chunks = patch.chunks;
      if (patch.entities) row._entities = patch.entities;
    },

    async searchChunks({ tokens = [], mode = 'all', limit = 30 }) {
      const out = [];
      for (const r of rows) {
        for (const c of r._chunks || []) {
          const hit = mode === 'any'
            ? tokens.some((t) => c.search_text.includes(t))
            : tokens.every((t) => c.search_text.includes(t));
          if (!hit) continue;
          if (Array.isArray(kinds) && kinds.length && !kinds.includes(e.kind)) continue;
          out.push({
            char_start: c.char_start, chunk_text: c.text, uid: r.uid,
            clean_title: r.clean_title, title: r.title, category: r.category,
            ext: r.ext, size: r.size, added_at: r.added_at, status: r.status,
          });
        }
      }
      return out.slice(0, limit);
    },

    async searchEntities({ tokens = [], phrase = '', kinds = null, mode = 'all', limit = 30 }) {
      const out = [];
      for (const r of rows) {
        for (const e of r._entities || []) {
          const byPhrase = phrase ? (e.norm === phrase || e.norm.includes(phrase)) : false;
          const hit = byPhrase || (mode === 'any'
            ? tokens.some((t) => e.norm === t || e.norm.startsWith(t))
            : tokens.every((t) => e.norm === t || e.norm.startsWith(t)));
          if (!hit) continue;
          if (Array.isArray(kinds) && kinds.length && !kinds.includes(e.kind)) continue;
          out.push({
            kind: e.kind, value: e.value, norm: e.norm, char_start: e.char_start,
            context: e.context, uid: r.uid, clean_title: r.clean_title, title: r.title,
            category: r.category, size: r.size, added_at: r.added_at,
          });
        }
      }
      return out.slice(0, limit);
    },

    async stats() {
      const out = { total: rows.length, bytes: 0, pending: 0, working: 0, done: 0, failed: 0, categories: [] };
      const cats = new Map();
      for (const r of rows) {
        out.bytes += r.size || 0;
        if (r.status in out) out[r.status] += 1;
        cats.set(r.category, (cats.get(r.category) || 0) + 1);
      }
      out.categories = [...cats].map(([category, n]) => ({ category, n }));
      out.lastTickAt = Number(settings.get('last_tick_at')) || 0;
      out.lastTick = settings.get('last_tick') || '';
      out.lastError = settings.get('last_error') || '';
      return out;
    },

    async log() {},

    // للاختبار بس
    _rows: rows,
    _settings: settings,
  };
}
