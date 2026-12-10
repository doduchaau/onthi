'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  detectSegmentRole,
  splitLetterIntoSixSegments,
  stripColons,
  splitLetterByDifficulty
} = require('../public/splitter');

const LETTERS_PATH = path.join(__dirname, '..', 'data', 'letters.json');

test('all curriculum letters in data/letters.json store full rawText without pre-split segments', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));
  assert.equal(letters.length, 24);

  letters.forEach((item) => {
    assert.ok(typeof item.rawText === 'string' && item.rawText.trim().length > 20, `${item.id} must have rawText`);
    assert.equal(item.segments, undefined, `${item.id} should not store pre-split segments in DB`);
  });
});

test('splitLetterIntoSixSegments preserves 100% of raw text on all 24 curriculum letters', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));

  letters.forEach((item) => {
    const result = splitLetterIntoSixSegments(item.rawText);

    assert.equal(result.length, 6, `${item.id}: expected 6 split segments`);
    assert.deepEqual(
      result.map((s) => s.role),
      ['标题', '称呼', '正文', '正文', '正文', '落款与日期'],
      `${item.id}: unexpected roles from splitter`
    );

    const expectedNoNewlines = item.rawText.replace(/\r?\n+/g, '');
    const actualNoNewlines = result.map((s) => s.text).join('').replace(/\r?\n+/g, '');
    assert.equal(actualNoNewlines, expectedNoNewlines, `${item.id}: splitter must not alter content`);
  });
});

test('splitLetterByDifficulty supports easy, medium, and hard (without colons) across all 24 letters', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));

  letters.forEach((item) => {
    const expectedNoNewlines = item.rawText.replace(/\r?\n+/g, '');

    ['easy', 'medium', 'hard'].forEach((diff) => {
      const { examSegments, standardSegments } = splitLetterByDifficulty(item.rawText, diff);

      assert.equal(examSegments.length, 6, `${item.id} (${diff}) must produce 6 exam segments`);
      assert.equal(standardSegments.length, 6, `${item.id} (${diff}) must produce 6 standard segments`);

      examSegments.forEach((seg, idx) => {
        assert.ok(seg.text && seg.text.trim().length > 0, `${item.id} (${diff}) seg ${idx} empty`);
        if (diff === 'hard') {
          assert.equal(/[：:]/.test(seg.text), false, `${item.id} hard mode must remove all colons`);
        }
      });

      const stdNoNewlines = standardSegments.map((s) => s.text).join('').replace(/\r?\n+/g, '');
      assert.equal(stdNoNewlines, expectedNoNewlines, `${item.id} (${diff}) standardSegments must preserve rawText`);
    });
  });
});

test('splitLetterByDifficulty produces varied random partitions across runs on multi-sentence letters', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));
  const sample = letters.find((l) => l.id === 'vd-3-1');
  assert.ok(sample);

  const signatures = new Set();
  for (let i = 0; i < 20; i++) {
    const { examSegments } = splitLetterByDifficulty(sample.rawText, 'hard');
    signatures.add(examSegments.map((s) => s.text).join('|'));
  }
  assert.ok(signatures.size >= 2, 'Hard mode random splitting should produce multiple distinct partitions');
});

test('stripColons cleans trailing and inline colons cleanly', () => {
  assert.equal(stripColons('尊敬的先生/女士：'), '尊敬的先生/女士');
  assert.equal(stripColons('商品：君山毛尖茶\n单价：每包15元'), '商品 君山毛尖茶\n单价 每包15元');
  assert.equal(stripColons('请按下列条款和条件报盘：'), '请按下列条款和条件报盘');
});

test('splitLetterIntoSixSegments preserves numbered list items and handles omitted title', () => {
  const noTitleRaw = `尊敬的华兴电子有限公司销售部经理：
您好！我们在广交会上了解到贵公司生产的新款蓝牙耳机。
烦请贵方尽快提供详细报价单、最低起订量以及付款方式。
如果价格具有竞争力，我司计划先试订2000套。
期待您的早日回复！
越南明光商贸有限公司采购部
2025年5月18日`;

  const result = splitLetterIntoSixSegments(noTitleRaw);
  assert.equal(result.length, 6);
  assert.deepEqual(
    result.map((s) => s.role),
    ['称呼', '正文', '正文', '正文', '正文', '落款与日期']
  );
  assert.equal(
    result.map((s) => s.text).join('').replace(/\r?\n+/g, ''),
    noTitleRaw.replace(/\r?\n+/g, '')
  );
});

test('detectSegmentRole recognizes combined sign-off + placeholder dates', () => {
  assert.equal(detectSegmentRole('越南明仁有限公司\n20XX年X月X日', 5, 6), '落款与日期');
  assert.equal(detectSegmentRole('越南明仁有限公司（印章）\nxx年XX月xx日', 5, 6), '落款与日期');
  assert.equal(detectSegmentRole('20××年××月××日', 5, 6), '日期');
  assert.equal(detectSegmentRole('邀请参加客户答谢会', 0, 6), '标题');
  assert.equal(detectSegmentRole('尊敬的先生/女士：', 1, 6), '称呼');
});
