-- ═══════════════════════════════════════════════════════════════
--  REVEN Archive Bot — D1 schema (v2: فهرسة + تصنيف + بحث سريع)
--  شغّله مرة واحدة:  npx wrangler d1 execute reven_archive --remote --file=schema.sql -y
--  كل الأوامر هنا آمنة تتشغل أكتر من مرة (IF NOT EXISTS)
-- ═══════════════════════════════════════════════════════════════

-- ── الفهرس: كل صف = ملف واحد في تيليجرام (مش الملف نفسه) ──────
CREATE TABLE IF NOT EXISTS items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,

  -- ── تيليجرام ──
  uid            TEXT    NOT NULL UNIQUE,           -- الكود اللي بيشوفه المستخدم (8 حروف)
  file_id        TEXT    NOT NULL,                  -- file_id بتاع تيليجرام
  file_unique_id TEXT,                              -- ثابت لكل ملف، بيمنع التكرار
  kind           TEXT    NOT NULL DEFAULT 'document', -- document | video | audio | voice | photo | animation
  chat_id        INTEGER,
  message_id     INTEGER,
  added_by       INTEGER,
  added_at       INTEGER NOT NULL,                  -- unix seconds

  -- ── الملف نفسه ──
  title          TEXT    NOT NULL,                  -- الاسم الخام زي ما جه من تيليجرام
  clean_title    TEXT    NOT NULL DEFAULT '',       -- الاسم بعد التنظيف (اللي بيتعرض في البحث)
  mime_type      TEXT    NOT NULL DEFAULT '',
  ext            TEXT    NOT NULL DEFAULT '',       -- pdf / mp4 / zip …
  size           INTEGER NOT NULL DEFAULT 0,

  -- ── التصنيف (بيتعمل في اللوب) ──
  category       TEXT    NOT NULL DEFAULT 'other',  -- book | pdf | course | video | audio | archive | image | document | other
  tags           TEXT    NOT NULL DEFAULT '',       -- كلمات مفتاحية مفصولة بمسافة (مطبعّة)
  search_text    TEXT    NOT NULL DEFAULT '',       -- نص البحث المطبع (مصدر الـ FTS)
  confidence     INTEGER NOT NULL DEFAULT 0,        -- 0-100
  needs_review   INTEGER NOT NULL DEFAULT 0,        -- 1 = الاسم مش واضح، محتاج مراجعة
  classified_at  INTEGER,

  -- ── النص المستخرج (البحث جوه الملفات) ──
  -- queued: مستني الـ extractor | done: النص اتخزن | skipped: مش قابل للاستخراج
  text_status    TEXT    NOT NULL DEFAULT 'none',
  text_excerpt   TEXT    NOT NULL DEFAULT '',       -- أول EXTRACT_MAX_CHARS حرف من المحتوى
  text_chars     INTEGER NOT NULL DEFAULT 0,
  lines          INTEGER NOT NULL DEFAULT 0,       -- عدد سطور الملف الأصلي بالظبط (64-بت)
  extracted_at   INTEGER,
  extract_error  TEXT,

  -- ── حالة اللوب ──
  status         TEXT    NOT NULL DEFAULT 'pending', -- pending | working | done | failed
  cursor         TEXT,                              -- JSON: مكان الشغلة لو اتقسمت لكذا لفة
  ticks          INTEGER NOT NULL DEFAULT 0,        -- عدد اللفات اللي اشتغلت على الصف
  attempts       INTEGER NOT NULL DEFAULT 0,        -- عدد المرات اللي فشلت فيها
  stranded_tries INTEGER NOT NULL DEFAULT 0,        -- مرات ترجيع النص المركون (مش ticks)
  locked_at      INTEGER,                           -- امتى اللفة الحالية قفلت على الصف
  result         TEXT,                              -- JSON: نتيجة الشغلة
  last_error     TEXT,
  updated_at     INTEGER NOT NULL DEFAULT 0
);

-- ملف واحد ما يتكررش حتى لو فورواردته 100 مرة
CREATE UNIQUE INDEX IF NOT EXISTS idx_items_unique
  ON items(file_unique_id) WHERE file_unique_id IS NOT NULL;

-- أسرع اختيار للشغلة الجاية في اللوب
CREATE INDEX IF NOT EXISTS idx_items_queue ON items(status, id);

-- /list و /cat و /stats
CREATE INDEX IF NOT EXISTS idx_items_added ON items(added_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category, added_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_review ON items(needs_review) WHERE needs_review = 1;
-- نطاق الفهرس (قناة واحدة): كل بحث وعدّ بيتقفل على القناة دي
CREATE INDEX IF NOT EXISTS idx_items_chat ON items(chat_id, added_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_text ON items(text_status, id);

-- ── بحث النص الكامل (FTS5) ─────────────────────────────────────
-- جدول وهمي متزامن مع items أوتوماتيك بالـ triggers، فمفيش أي كتابة زيادة.
-- بيخلي البحث بكلمة واحدة يلمس عشرات الصفوف بدل ما يقرا 300 ألف صف.
CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  search_text,
  content='items',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS items_fts_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;

CREATE TRIGGER IF NOT EXISTS items_fts_au AFTER UPDATE OF search_text ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  INSERT INTO items_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;

-- ── مقاطع النص: كل مقطع له مكانه جوه الملف ────────────────────
-- البحث بيرجّع المقطع اللي فيه الكلمة (ومكانه) بدل ما يرجع الملف كله.
CREATE TABLE IF NOT EXISTS chunks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL,
  ord         INTEGER NOT NULL,
  char_start  INTEGER NOT NULL,
  text        TEXT    NOT NULL,
  search_text TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_item ON chunks(item_id);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  search_text,
  content='chunks',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS chunks_fts_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, search_text) VALUES (new.id, new.search_text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_fts_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;

-- ── الكيانات: الحاجات اللي بتتربط بالملف ───────────────────────
-- لينك، دومين، إيميل، رقم، يوزرنيم، مبلغ، بيانات دخول… وكل واحدة
-- بمكانها جوه الملف والجملة اللي حواليها.
CREATE TABLE IF NOT EXISTS entities (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL,
  value      TEXT    NOT NULL,
  norm       TEXT    NOT NULL,
  char_start INTEGER NOT NULL DEFAULT 0,
  context    TEXT    NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_entities_norm ON entities(norm);
CREATE INDEX IF NOT EXISTS idx_entities_item ON entities(item_id);
CREATE INDEX IF NOT EXISTS idx_entities_kind ON entities(kind, norm);

-- ── إعدادات البوت (مالك، الويبهوك، آخر لفة) ───────────────────
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- ── سجل الأخطاء ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  level  TEXT    NOT NULL DEFAULT 'info',
  event  TEXT    NOT NULL,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_log_ts ON log(ts DESC);
