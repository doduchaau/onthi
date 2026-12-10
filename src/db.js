'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VALID_ROLES = ['标题', '称呼', '正文', '祝颂语', '落款', '日期', '落款与日期'];

/**
 * Normalizes raw curriculum text into clean non-empty lines joined by `\n`.
 */
function normalizeRawText(raw) {
  return String(raw || '')
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Derives rawText from legacy segments array when rawText is absent.
 */
function extractRawTextFromPayload(payload) {
  if (payload && typeof payload.rawText === 'string' && payload.rawText.trim()) {
    return normalizeRawText(payload.rawText);
  }
  if (payload && Array.isArray(payload.segments) && payload.segments.length > 0) {
    const joined = payload.segments
      .map((seg) => (seg && typeof seg.text === 'string' ? seg.text.trim() : ''))
      .filter(Boolean)
      .join('\n');
    return normalizeRawText(joined);
  }
  return '';
}

/**
 * Validates and normalizes a letter payload.
 * Throws an Error with `statusCode = 400` if invalid.
 */
function normalizeLetterInput(payload) {
  if (!payload || typeof payload !== 'object') {
    const err = new Error('Dữ liệu bài ôn tập không hợp lệ.');
    err.statusCode = 400;
    throw err;
  }

  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  if (!title) {
    const err = new Error('Tên bài ôn tập không được để trống.');
    err.statusCode = 400;
    throw err;
  }

  const category = typeof payload.category === 'string' && payload.category.trim()
    ? payload.category.trim()
    : 'Tự thêm (Giáo trình)';

  const rawText = extractRawTextFromPayload(payload);
  if (!rawText) {
    const err = new Error('Nội dung giáo trình không được để trống.');
    err.statusCode = 400;
    throw err;
  }

  if (rawText.replace(/\s+/g, '').length < 12) {
    const err = new Error('Nội dung giáo trình quá ngắn để luyện tập (tối thiểu 12 ký tự).');
    err.statusCode = 400;
    throw err;
  }

  return { title, category, rawText };
}

function hydrateJsonRecord(item) {
  if (!item || typeof item !== 'object') return null;
  const rawText = extractRawTextFromPayload(item);
  if (!item.title || !rawText) return null;
  return {
    id: item.id,
    title: String(item.title).trim(),
    category: item.category || 'Tự thêm (Giáo trình)',
    rawText,
    createdAt: item.createdAt || '',
    updatedAt: item.updatedAt || '',
    isCustom: true
  };
}

/**
 * Simple persistent database layer using Node's built-in `node:sqlite`
 * with automatic fallback to a JSON file if `node:sqlite` is unavailable.
 */
function createDatabase(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, '..', 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  let sqliteModule = null;
  if (!options.forceJson) {
    try {
      sqliteModule = require('node:sqlite');
    } catch {
      sqliteModule = null;
    }
  }

  if (sqliteModule && sqliteModule.DatabaseSync) {
    const dbPath = options.dbPath || path.join(dataDir, 'onthi.db');
    const db = new sqliteModule.DatabaseSync(dbPath);

    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS letters (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        raw_text TEXT NOT NULL DEFAULT '',
        segments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const cols = db.prepare('PRAGMA table_info(letters)').all();
    if (!cols.some((col) => col.name === 'raw_text')) {
      db.exec("ALTER TABLE letters ADD COLUMN raw_text TEXT NOT NULL DEFAULT ''");
    }

    // Backfill raw_text for any legacy SQLite rows that only had segments_json
    const legacyRows = db.prepare("SELECT id, segments_json FROM letters WHERE raw_text = '' OR raw_text IS NULL").all();
    if (legacyRows.length > 0) {
      const updateRawStmt = db.prepare('UPDATE letters SET raw_text = ? WHERE id = ?');
      legacyRows.forEach((row) => {
        try {
          const parsedSegs = JSON.parse(row.segments_json || '[]');
          const derived = extractRawTextFromPayload({ segments: parsedSegs });
          if (derived) {
            updateRawStmt.run(derived, row.id);
          }
        } catch {
          // Ignore malformed legacy row
        }
      });
    }

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM letters').get();
    const seedJsonPath = options.jsonPath || path.join(dataDir, 'letters.json');
    if (countRow && countRow.cnt === 0 && !options.skipSeed && fs.existsSync(seedJsonPath)) {
      try {
        const seedRaw = JSON.parse(fs.readFileSync(seedJsonPath, 'utf8'));
        if (Array.isArray(seedRaw) && seedRaw.length > 0) {
          const seedStmt = db.prepare(`
            INSERT OR IGNORE INTO letters (id, title, category, raw_text, segments_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, '[]', ?, ?)
          `);
          seedRaw.forEach((item, idx) => {
            try {
              const normalized = normalizeLetterInput(item);
              const now = new Date().toISOString();
              const id = typeof item.id === 'string' && item.id.trim()
                ? item.id.trim()
                : `seed-${Date.now()}-${idx}`;
              seedStmt.run(
                id,
                normalized.title,
                normalized.category,
                normalized.rawText,
                item.createdAt || now,
                item.updatedAt || now
              );
            } catch {
              // Skip invalid seed item
            }
          });
        }
      } catch {
        // Ignore unreadable seed JSON
      }
    }

    const mapRow = (row) => {
      if (!row) return null;
      let rawText = row.raw_text || '';
      if (!rawText && row.segments_json) {
        try {
          rawText = extractRawTextFromPayload({ segments: JSON.parse(row.segments_json) });
        } catch {
          rawText = '';
        }
      }
      return {
        id: row.id,
        title: row.title,
        category: row.category,
        rawText,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        isCustom: true
      };
    };

    return {
      engine: 'sqlite',
      filePath: dbPath,

      listLetters() {
        const rows = db.prepare(
          'SELECT id, title, category, raw_text, segments_json, created_at, updated_at FROM letters ORDER BY updated_at DESC, created_at DESC'
        ).all();
        return rows.map(mapRow);
      },

      getLetter(id) {
        const row = db.prepare(
          'SELECT id, title, category, raw_text, segments_json, created_at, updated_at FROM letters WHERE id = ?'
        ).get(id);
        return mapRow(row);
      },

      createLetter(payload) {
        const normalized = normalizeLetterInput(payload);
        const now = new Date().toISOString();
        const rawId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : null;
        let id = rawId || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        if (this.getLetter(id)) {
          id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        }

        db.prepare(`
          INSERT INTO letters (id, title, category, raw_text, segments_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, '[]', ?, ?)
        `).run(id, normalized.title, normalized.category, normalized.rawText, now, now);

        return this.getLetter(id);
      },

      updateLetter(id, payload) {
        const existing = this.getLetter(id);
        if (!existing) return null;

        const normalized = normalizeLetterInput(payload);
        const now = new Date().toISOString();

        db.prepare(`
          UPDATE letters
          SET title = ?, category = ?, raw_text = ?, updated_at = ?
          WHERE id = ?
        `).run(normalized.title, normalized.category, normalized.rawText, now, id);

        return this.getLetter(id);
      },

      deleteLetter(id) {
        const info = db.prepare('DELETE FROM letters WHERE id = ?').run(id);
        return info.changes > 0;
      },

      importLetters(items) {
        if (!Array.isArray(items)) {
          const err = new Error('Dữ liệu nhập phải là một mảng JSON.');
          err.statusCode = 400;
          throw err;
        }

        const inserted = [];
        const skipped = [];
        const insertStmt = db.prepare(`
          INSERT INTO letters (id, title, category, raw_text, segments_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, '[]', ?, ?)
        `);

        items.forEach((item, idx) => {
          try {
            const normalized = normalizeLetterInput(item);
            const now = new Date().toISOString();
            const candidateId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
            const id = candidateId && !this.getLetter(candidateId)
              ? candidateId
              : `imported-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;

            insertStmt.run(id, normalized.title, normalized.category, normalized.rawText, now, now);
            inserted.push(this.getLetter(id));
          } catch (e) {
            skipped.push({ index: idx, reason: e.message });
          }
        });

        return { addedCount: inserted.length, skippedCount: skipped.length, items: inserted };
      },

      close() {
        db.close();
      }
    };
  }

  // JSON file fallback for environments without node:sqlite
  const jsonPath = options.jsonPath || path.join(dataDir, 'letters.json');
  if (!fs.existsSync(jsonPath)) {
    fs.writeFileSync(jsonPath, '[]', 'utf8');
  }

  const readAll = () => {
    try {
      const raw = fs.readFileSync(jsonPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(hydrateJsonRecord).filter(Boolean) : [];
    } catch {
      return [];
    }
  };

  const writeAll = (rows) => {
    fs.writeFileSync(jsonPath, JSON.stringify(rows, null, 2), 'utf8');
  };

  return {
    engine: 'json',
    filePath: jsonPath,

    listLetters() {
      return readAll().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    },

    getLetter(id) {
      return readAll().find((item) => item.id === id) || null;
    },

    createLetter(payload) {
      const normalized = normalizeLetterInput(payload);
      const rows = readAll();
      const now = new Date().toISOString();
      const rawId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : null;
      const id = rawId && !rows.some((r) => r.id === rawId)
        ? rawId
        : `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const record = {
        id,
        title: normalized.title,
        category: normalized.category,
        rawText: normalized.rawText,
        createdAt: now,
        updatedAt: now,
        isCustom: true
      };
      rows.unshift(record);
      writeAll(rows);
      return record;
    },

    updateLetter(id, payload) {
      const rows = readAll();
      const idx = rows.findIndex((r) => r.id === id);
      if (idx === -1) return null;

      const normalized = normalizeLetterInput(payload);
      const updated = {
        ...rows[idx],
        title: normalized.title,
        category: normalized.category,
        rawText: normalized.rawText,
        updatedAt: new Date().toISOString()
      };
      rows[idx] = updated;
      writeAll(rows);
      return updated;
    },

    deleteLetter(id) {
      const rows = readAll();
      const next = rows.filter((r) => r.id !== id);
      if (next.length === rows.length) return false;
      writeAll(next);
      return true;
    },

    importLetters(items) {
      if (!Array.isArray(items)) {
        const err = new Error('Dữ liệu nhập phải là một mảng JSON.');
        err.statusCode = 400;
        throw err;
      }
      const rows = readAll();
      const existingIds = new Set(rows.map((r) => r.id));
      const inserted = [];
      let skippedCount = 0;

      items.forEach((item, idx) => {
        try {
          const normalized = normalizeLetterInput(item);
          const now = new Date().toISOString();
          const candidateId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
          const id = candidateId && !existingIds.has(candidateId)
            ? candidateId
            : `imported-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
          existingIds.add(id);

          const record = {
            id,
            title: normalized.title,
            category: normalized.category,
            rawText: normalized.rawText,
            createdAt: now,
            updatedAt: now,
            isCustom: true
          };
          rows.push(record);
          inserted.push(record);
        } catch {
          skippedCount++;
        }
      });

      writeAll(rows);
      return { addedCount: inserted.length, skippedCount, items: inserted };
    },

    close() {}
  };
}

module.exports = {
  VALID_ROLES,
  normalizeRawText,
  extractRawTextFromPayload,
  normalizeLetterInput,
  createDatabase
};
