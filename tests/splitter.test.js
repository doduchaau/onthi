'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  detectSegmentRole,
  splitLetterIntoSixSegments
} = require('../public/splitter');

const LETTERS_PATH = path.join(__dirname, '..', 'data', 'letters.json');

test('all curriculum letters in data/letters.json follow 1-title 1-greeting 3-body 1-sign+date structure', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));
  assert.equal(letters.length, 24);

  letters.forEach((item) => {
    assert.equal(item.segments.length, 6, `${item.id} must have 6 segments`);
    assert.deepEqual(
      item.segments.map((s) => s.role),
      ['标题', '称呼', '正文', '正文', '正文', '落款与日期'],
      `${item.id} must have exact 5-component role distribution`
    );
    item.segments.forEach((seg, idx) => {
      assert.ok(seg.text && seg.text.trim().length > 0, `${item.id} segment ${idx + 1} must be non-empty`);
    });
    assert.ok(item.segments[5].text.includes('\n'), `${item.id} sign+date segment should combine 落款 and 日期`);
  });
});

test('splitLetterIntoSixSegments preserves 100% of raw text on all 24 curriculum letters', () => {
  const letters = JSON.parse(fs.readFileSync(LETTERS_PATH, 'utf8'));

  letters.forEach((item) => {
    const raw = item.segments.map((s) => s.text).join('\n');
    const result = splitLetterIntoSixSegments(raw);

    assert.equal(result.length, 6, `${item.id}: expected 6 split segments`);
    assert.deepEqual(
      result.map((s) => s.role),
      ['标题', '称呼', '正文', '正文', '正文', '落款与日期'],
      `${item.id}: unexpected roles from splitter`
    );

    const expectedNoNewlines = raw.replace(/\r?\n+/g, '');
    const actualNoNewlines = result.map((s) => s.text).join('').replace(/\r?\n+/g, '');
    assert.equal(actualNoNewlines, expectedNoNewlines, `${item.id}: splitter must not alter content`);
  });
});

test('splitLetterIntoSixSegments preserves numbered list items and handles fillSampleToEditor text', () => {
  const sampleRaw = `关于咨询贵公司新款蓝牙耳机的函
尊敬的华兴电子有限公司销售部经理：
您好！我们在今年春季广交会上了解到贵公司生产的新款降噪蓝牙耳机，其外观设计和音质表现都非常出色，非常符合我司在越南市场的销售需求。
烦请贵方尽快提供该产品的详细报价单、最低起订量、付款方式以及最早交货期。如果价格具有竞争力，我司计划先试订2000套。期待您的早日回复！
越南明光商贸有限公司采购部
2025年5月18日`;

  const result = splitLetterIntoSixSegments(sampleRaw);
  assert.equal(result.length, 6);
  assert.deepEqual(
    result.map((s) => s.role),
    ['标题', '称呼', '正文', '正文', '正文', '落款与日期']
  );
  assert.equal(
    result.map((s) => s.text).join('').replace(/\r?\n+/g, ''),
    sampleRaw.replace(/\r?\n+/g, '')
  );
  assert.equal(result[4].text, '期待您的早日回复！');
  assert.equal(result[5].text, '越南明光商贸有限公司采购部\n2025年5月18日');

  const numberedRaw = `天坛牌男衬衫询盘
中国上海进出口公司：
贵公司五月五日来函，询问天坛牌男衬衫在我地市场能否找到销路。
请按下列条款和条件报盘：
1. 商品规格
2. 包装
3. 最低到岸价格
4. 最早装运期
5. 每批可供货数量
6. 付款条件
盼望尽早报来最优惠实盘。
越南明仁有限公司
2023年5月18日`;

  const numberedResult = splitLetterIntoSixSegments(numberedRaw);
  assert.equal(numberedResult.length, 6);
  assert.ok(numberedResult[3].text.includes('1. 商品规格'));
  assert.ok(numberedResult[3].text.includes('6. 付款条件'));
});

test('splitLetterIntoSixSegments allocates 4 body segments when 标题 is omitted', () => {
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
