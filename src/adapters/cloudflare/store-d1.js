// adapter التخزين على Cloudflare D1 — رفيع عن قصد:
// كل الـ SQL في adapters/sql-store.js عشان نفس الكود يشتغل على SQLite محلي كمان.

import { createSqlStore } from '../sql-store.js';

export function createD1Store(env) {
  return createSqlStore(env.DB, { searchMode: env.SEARCH_MODE });
}
