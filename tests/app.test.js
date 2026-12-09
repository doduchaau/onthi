'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../src/db');
const { createAppServer } = require('../server');

function makeSampleLetter(overrides = {}) {
  return {
    title: 'Bài 1 - Thư hỏi giá (询盘信)',
    category: '询盘信 (Hỏi giá)',
    segments: [
      { role: '标题', text: '关于咨询贵公司新款蓝牙耳机的函' },
      { role: '称呼', text: '尊敬的华兴电子有限公司销售部经理：' },
      { role: '正文', text: '您好！我们在广交会上了解到贵公司生产的新款蓝牙耳机。' },
      { role: '正文', text: '烦请贵方尽快提供详细报价单及最早交货期。' },
      { role: '落款', text: '越南明光商贸有限公司采购部' },
      { role: '日期', text: '2025年5月18日' }
    ],
    ...overrides
  };
}

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onthi-test-'));
}

test('SQLite DB supports create, read, update, delete, and import', () => {
  const dir = createTempDir();
  const db = createDatabase({ dataDir: dir });

  try {
    assert.equal(db.engine, 'sqlite');
    assert.deepEqual(db.listLetters(), []);

    const created = db.createLetter(makeSampleLetter());
    assert.ok(created.id);
    assert.equal(created.title, 'Bài 1 - Thư hỏi giá (询盘信)');
    assert.equal(created.segments.length, 6);

    const updated = db.updateLetter(created.id, makeSampleLetter({
      title: 'Bài 1 (Đã sửa) - Thư hỏi giá',
      category: '报盘信 (Báo giá)'
    }));
    assert.ok(updated);
    assert.equal(updated.title, 'Bài 1 (Đã sửa) - Thư hỏi giá');
    assert.equal(updated.category, '报盘信 (Báo giá)');

    const imported = db.importLetters([
      makeSampleLetter({ id: 'imp-1', title: 'Bài nhập 1' }),
      { title: 'Invalid', segments: [] }
    ]);
    assert.equal(imported.addedCount, 1);
    assert.equal(imported.skippedCount, 1);
    assert.equal(db.listLetters().length, 2);

    const deleted = db.deleteLetter(created.id);
    assert.equal(deleted, true);
    assert.equal(db.getLetter(created.id), null);
    assert.equal(db.listLetters().length, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JSON fallback DB supports CRUD operations', () => {
  const dir = createTempDir();
  const db = createDatabase({ dataDir: dir, forceJson: true });

  try {
    assert.equal(db.engine, 'json');
    const created = db.createLetter(makeSampleLetter());
    assert.equal(db.listLetters().length, 1);

    const updated = db.updateLetter(created.id, makeSampleLetter({ title: 'Updated JSON Title' }));
    assert.equal(updated.title, 'Updated JSON Title');

    assert.equal(db.deleteLetter(created.id), true);
    assert.equal(db.listLetters().length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP server serves static index.html and handles full REST CRUD API', async () => {
  const dir = createTempDir();
  const server = createAppServer({ dbOptions: { dataDir: dir } });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Static HTML check
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Kho Giáo Trình/);
    assert.match(html, /app\.js/);

    // Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.count, 0);

    // Create letter
    const createRes = await fetch(`${baseUrl}/api/letters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeSampleLetter())
    });
    assert.equal(createRes.status, 201);
    const createdBody = await createRes.json();
    const id = createdBody.item.id;
    assert.ok(id);

    // Validation error on bad payload
    const badRes = await fetch(`${baseUrl}/api/letters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', segments: [] })
    });
    assert.equal(badRes.status, 400);

    // Update letter
    const putRes = await fetch(`${baseUrl}/api/letters/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeSampleLetter({ title: 'Bài 1 - Đã cập nhật qua API' }))
    });
    assert.equal(putRes.status, 200);
    const putBody = await putRes.json();
    assert.equal(putBody.item.title, 'Bài 1 - Đã cập nhật qua API');

    // List letters
    const listRes = await fetch(`${baseUrl}/api/letters`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].title, 'Bài 1 - Đã cập nhật qua API');

    // Delete letter
    const delRes = await fetch(`${baseUrl}/api/letters/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    assert.equal(delRes.status, 200);

    // Confirm deleted (404 on second delete)
    const delAgainRes = await fetch(`${baseUrl}/api/letters/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    assert.equal(delAgainRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
