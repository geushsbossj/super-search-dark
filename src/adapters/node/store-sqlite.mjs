// ═══════════════════════════════════════════════════════════════════════
//  adapter التخزين على SQLite محلي (Node / Termux على أندرويد)
//  بيستخدم node:sqlite اللي جوه Node نفسه — مفيش أي مكتبة تتسطّب.
//  نفس الـ SQL ونفس فهرس FTS5 اللي على D1، فالسلوك واحد في المكانين.
// ═══════════════════════════════════════════════════════════════════════

import { DatabaseSync } from 'node:sqlite';
import { createSqlStore } from '../sql-store.js';

/**
 * بيلفّ node:sqlite في نفس شكل واجهة D1:
 *   db.prepare(sql).bind(...).all() / .first() / .run()
 * عشان نفس كود التخزين يشتغل في المكانين من غير أي تفريع.
 */
function d1LikeShim(file) {
  const db = new DatabaseSync(file);

  return {
    raw: db,
    exec(sql) {
      db.exec(sql);
    },
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        bind(...args) {
          return {
            // D1 بيرجّع { results }, و node:sqlite بيرجّع مصفوفة.
            // من غير اللف ده كل قراءة في المسار المحلي بترجع فاضية.
            all: () => ({ results: stmt.all(...args) }),
            first: () => {
              const row = stmt.get(...args);
              return row === undefined ? null : row;
            },
            run: () => {
              const r = stmt.run(...args);
              return { meta: { changes: Number(r.changes || 0), last_row_id: Number(r.lastInsertRowid || 0) } };
            },
          };
        },
      };
    },
  };
}

export function createSqliteStore(file, options = {}) {
  const db = d1LikeShim(file);
  const store = createSqlStore(db, { searchMode: options.searchMode || 'auto' });
  return { ...store, _db: db };
}

// بتنشئ الجداول لو مش موجودة (schema.sql آمن يتنفذ كل مرة)
export function ensureSchema(db, schemaSql) {
  db.exec(schemaSql);
  // ترقية الداتابيز القديمة: الأعمدة الجديدة بتتضاف من غير ما نمسح حاجة
  for (const sql of [
    'ALTER TABLE items ADD COLUMN lines INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE items ADD COLUMN extract_tries INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE items ADD COLUMN retry_after INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE items ADD COLUMN corpus_at INTEGER NOT NULL DEFAULT 0',
    // عدّاد ترجيع الملفات المركونة. ⚠️ مش `ticks`: ده بيزيد في كل لفة عادية
    // (claimNext)، فاستخدامه هنا علّم ملفات سليمة "فاشلة" بعد ٦ لفات عادية.
    'ALTER TABLE items ADD COLUMN stranded_tries INTEGER NOT NULL DEFAULT 0',
    // نطاق الفهرس: قناة واحدة. الفهرس ده اللي بيخلي فلترة البحث بالقناة سريعة
    'CREATE INDEX IF NOT EXISTS idx_items_chat ON items(chat_id, added_at DESC)',
  ]) {
    try { db.exec(sql); } catch { /* العمود موجود خلاص */ }
  }
}
