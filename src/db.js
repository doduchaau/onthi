'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VALID_ROLES = ['标题', '称呼', '正文', '祝颂语', '落款', '日期', '落款与日期'];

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

  if (!Array.isArray(payload.segments) || payload.segments.length !== 6) {
    const err = new Error('Mỗi bài thư tín phải có đúng 6 đoạn.');
    err.statusCode = 400;
    throw err;
  }

  const segments = payload.segments.map((seg, idx) => {
    const text = seg && typeof seg.text === 'string' ? seg.text.trim() : '';
    if (!text) {
      const err = new Error(`Đoạn ${idx + 1} không được để trống.`);
      err.statusCode = 400;
      throw err;
    }
    const role = seg && VALID_ROLES.includes(seg.role) ? seg.role : '正文';
    return { role, text };
  });

  return { title, category, segments };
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
        segments_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM letters').get();
    const seedJsonPath = options.jsonPath || path.join(dataDir, 'letters.json');
    if (countRow && countRow.cnt === 0 && !options.skipSeed && fs.existsSync(seedJsonPath)) {
      try {
        const seedRaw = JSON.parse(fs.readFileSync(seedJsonPath, 'utf8'));
        if (Array.isArray(seedRaw) && seedRaw.length > 0) {
          const seedStmt = db.prepare(`
            INSERT OR IGNORE INTO letters (id, title, category, segments_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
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
                JSON.stringify(normalized.segments),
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
      return {
        id: row.id,
        title: row.title,
        category: row.category,
        segments: JSON.parse(row.segments_json),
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
          'SELECT id, title, category, segments_json, created_at, updated_at FROM letters ORDER BY updated_at DESC, created_at DESC'
        ).all();
        return rows.map(mapRow);
      },

      getLetter(id) {
        const row = db.prepare(
          'SELECT id, title, category, segments_json, created_at, updated_at FROM letters WHERE id = ?'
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
          INSERT INTO letters (id, title, category, segments_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, normalized.title, normalized.category, JSON.stringify(normalized.segments), now, now);

        return this.getLetter(id);
      },

      updateLetter(id, payload) {
        const existing = this.getLetter(id);
        if (!existing) return null;

        const normalized = normalizeLetterInput(payload);
        const now = new Date().toISOString();

        db.prepare(`
          UPDATE letters
          SET title = ?, category = ?, segments_json = ?, updated_at = ?
          WHERE id = ?
        `).run(normalized.title, normalized.category, JSON.stringify(normalized.segments), now, id);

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
          INSERT INTO letters (id, title, category, segments_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `);

        items.forEach((item, idx) => {
          try {
            const normalized = normalizeLetterInput(item);
            const now = new Date().toISOString();
            const candidateId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
            const id = candidateId && !this.getLetter(candidateId)
              ? candidateId
              : `imported-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;

            insertStmt.run(id, normalized.title, normalized.category, JSON.stringify(normalized.segments), now, now);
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
      return Array.isArray(parsed) ? parsed : [];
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
        segments: normalized.segments,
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
        segments: normalized.segments,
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
            segments: normalized.segments,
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
  normalizeLetterInput,
  createDatabase
};
