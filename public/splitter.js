(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.LetterSplitter = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DATE_LINE_RE = /^(?:\d{2,4}|[Xx×]{2,4}|\d{2}[Xx×]{2})\s*年\s*(?:\d{1,2}|[Xx×]{1,2})\s*月\s*(?:\d{1,2}|[Xx×]{1,2})\s*日$|^(?:\d{4}|[Xx×]{2,4})[./-](?:\d{1,2}|[Xx×]{1,2})[./-](?:\d{1,2}|[Xx×]{1,2})$/;
  const DATE_SEARCH_RE = /(?:\d{2,4}|[Xx×]{2,4}|\d{2}[Xx×]{2})\s*年\s*(?:\d{1,2}|[Xx×]{1,2})\s*月\s*(?:\d{1,2}|[Xx×]{1,2})\s*日|(?:\d{4}|[Xx×]{2,4})[./-](?:\d{1,2}|[Xx×]{1,2})[./-](?:\d{1,2}|[Xx×]{1,2})/;
  const WISH_LINE_RE = /^(?:此致|敬礼[！!]?|(?:顺颂|顺致|谨颂|敬颂|恭祝|祝)?\s*商祺[！!]?)$/;
  const SIGN_OFF_HINT_RE = /(?:公司|部|经理|厂|中心|贸易|商贸|有限公司|集团|代表处)(?:[（(]印章[）)])?$/;
  const NUMBERED_ITEM_RE = /^(?:[（(]?\d+[）).、]|[（(]?[一二三四五六七八九十]+[）).、]|第[一二三四五六七八九十]+[,，、])/;
  const KEY_VALUE_RE = /^[\u4e00-\u9fa5A-Za-z0-9（()）]{1,12}[：:]/;
  const DOC_ITEM_RE = /(?:发票|提[货]?单|保险单|装箱单|检验单).{0,20}(?:一份|壹份|一张|以份|一式两份)[。；;]?$/;
  const PHRASE_LEAD_IN_RE = /^特此(?:函达|致函|奉告)[。！!]?$/;
  const LEAD_IN_COLON_RE = /[：:]$/;
  const CLOSING_SENTENCE_RE = /^(?:希望|期待|盼望|恭候|欢迎|诚邀|届时|祝|顺颂|顺致|特此|让我们|如何处理|感谢贵|如贵方认为|本报盘以|因此，特请|为维护合同)/;

  function isDateLine(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 35 || /[。！？!?]/.test(t)) return false;
    return DATE_LINE_RE.test(t) || (DATE_SEARCH_RE.test(t) && t.length <= 25);
  }

  function isWishSalutationLine(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 30) return false;
    const normalized = t.replace(/\r?\n/g, '');
    return WISH_LINE_RE.test(normalized) || /^此致\s*敬礼[！!]?$/.test(normalized);
  }

  function isGreetingLine(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 45) return false;
    if (!/[：:]$/.test(t)) return false;
    if (/[。！？!?]/.test(t)) return false;
    if (/(?:如下|以下)[：:]$/.test(t)) return false;
    return true;
  }

  function isTitleLine(text, nextLine) {
    const t = String(text || '').trim();
    if (!t || t.length > 45) return false;
    if (/[：:。！？!?]$/.test(t)) return false;
    if (isDateLine(t) || isWishSalutationLine(t)) return false;
    if (nextLine && isGreetingLine(nextLine)) return true;
    return /(?:函|信|询盘|报盘|报价|邀请|催款|索赔|指示|通知|确认)$/.test(t);
  }

  function isSignOffLine(text, hasDateAfter) {
    const t = String(text || '').trim();
    if (!t || t.length > 45) return false;
    if (/[。！？!?：:]$/.test(t)) return false;
    if (isDateLine(t) || isWishSalutationLine(t)) return false;
    if (SIGN_OFF_HINT_RE.test(t)) return true;
    return Boolean(hasDateAfter && t.length <= 28);
  }

  function isCombinedSignAndDate(text) {
    const lines = String(text || '').trim().split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return false;
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    return isDateLine(last) && isSignOffLine(prev, true);
  }

  function detectSegmentRole(text, idx, total) {
    const t = String(text || '').trim();
    if (!t) return '正文';
    if (isCombinedSignAndDate(t)) return '落款与日期';
    if (isDateLine(t)) return '日期';
    if (idx === 0 && t.length <= 45 && !/[：:。！？!?]$/.test(t) && !isWishSalutationLine(t)) {
      return '标题';
    }
    if (idx <= 1 && isGreetingLine(t)) return '称呼';
    if (isWishSalutationLine(t)) return '祝颂语';
    if (idx >= total - 2 && isSignOffLine(t, idx === total - 2)) return '落款';
    if (idx === total - 1 && isDateLine(t)) return '日期';
    return '正文';
  }

  function splitSentences(text) {
    const parts = String(text || '').trim().match(/[^。！？!?]+[。！？!?]?/g);
    if (!parts) return [String(text || '').trim()].filter(Boolean);
    return parts.map((p) => p.trim()).filter(Boolean);
  }

  function splitBalanced(text) {
    const sentences = splitSentences(text);
    if (sentences.length >= 2) {
      const halfLen = text.length / 2;
      let acc = '';
      let splitIdx = 1;
      for (let i = 0; i < sentences.length - 1; i++) {
        acc += sentences[i];
        splitIdx = i + 1;
        if (acc.length >= halfLen) break;
      }
      return [
        sentences.slice(0, splitIdx).join(''),
        sentences.slice(splitIdx).join('')
      ];
    }

    const commaParts = String(text || '').match(/[^，,；;]+[，,；;]?/g);
    if (commaParts && commaParts.length >= 2) {
      const mid = Math.ceil(commaParts.length / 2);
      return [
        commaParts.slice(0, mid).join('').trim(),
        commaParts.slice(mid).join('').trim()
      ];
    }

    const midChar = Math.ceil(text.length / 2);
    return [text.slice(0, midChar).trim(), text.slice(midChar).trim()];
  }

  function splitOpeningFromBody(text) {
    const sentences = splitSentences(text);
    if (sentences.length < 2) return splitBalanced(text);

    // Prefer splitting after introductory/acknowledgment sentences (~25%-55% of block)
    let splitIdx = 1;
    for (let i = 0; i < sentences.length - 1; i++) {
      const s = sentences[i];
      const prefixLen = sentences.slice(0, i + 1).join('').length;
      if (i === 0 && /(?:您好|收悉|来函|获悉|告知|今已收到)/.test(s) && sentences.length >= 3) {
        // If second sentence is still part of the initial greeting/fact, keep them together
        if (prefixLen < text.length * 0.28 && /(?:没有任何责任|感兴趣|打算|情况)/.test(sentences[i + 1])) {
          splitIdx = i + 2;
          break;
        }
        splitIdx = i + 1;
        break;
      }
      if (prefixLen >= text.length * 0.35) {
        splitIdx = i + 1;
        break;
      }
    }
    splitIdx = Math.min(Math.max(1, splitIdx), sentences.length - 1);
    return [
      sentences.slice(0, splitIdx).join(''),
      sentences.slice(splitIdx).join('')
    ];
  }

  function splitClosingFromBody(text) {
    const sentences = splitSentences(text);
    if (sentences.length < 2) return splitBalanced(text);

    let splitIdx = sentences.length - 1;
    for (let i = 1; i < sentences.length; i++) {
      if (CLOSING_SENTENCE_RE.test(sentences[i])) {
        splitIdx = i;
        break;
      }
    }
    splitIdx = Math.min(Math.max(1, splitIdx), sentences.length - 1);
    return [
      sentences.slice(0, splitIdx).join(''),
      sentences.slice(splitIdx).join('')
    ];
  }

  function splitSingleBodyIntoThree(text) {
    const sentences = splitSentences(text);
    if (sentences.length >= 3) {
      let closingStart = sentences.length - 1;
      for (let i = 2; i < sentences.length; i++) {
        if (CLOSING_SENTENCE_RE.test(sentences[i])) {
          closingStart = i;
          break;
        }
      }
      const beforeClosing = sentences.slice(0, closingStart).join('');
      const [openPart, detailPart] = splitOpeningFromBody(beforeClosing);
      const closingPart = sentences.slice(closingStart).join('');
      return [openPart, detailPart, closingPart];
    }

    const [left, right] = splitBalanced(text);
    const [mid, end] = splitBalanced(right);
    return [left, mid, end];
  }

  function extractTrailingWish(bodyLines) {
    if (bodyLines.length < 2) {
      return { coreLines: [...bodyLines], wishSuffix: '' };
    }
    const lines = [...bodyLines];
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];

    if (lines.length >= 3 && prev === '此致' && /^敬礼[！!]?$/.test(last)) {
      lines.splice(lines.length - 2, 2);
      return { coreLines: lines, wishSuffix: `${prev}\n${last}` };
    }
    if (isWishSalutationLine(last)) {
      lines.pop();
      return { coreLines: lines, wishSuffix: last };
    }
    return { coreLines: lines, wishSuffix: '' };
  }

  function groupAtomicBlocks(lines) {
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (PHRASE_LEAD_IN_RE.test(line) && i + 1 < lines.length && KEY_VALUE_RE.test(lines[i + 1])) {
        const group = [line];
        while (i + 1 < lines.length && KEY_VALUE_RE.test(lines[i + 1])) {
          i++;
          group.push(lines[i]);
        }
        blocks.push({ text: group.join('\n'), isBlock: true });
        i++;
        continue;
      }

      if (NUMBERED_ITEM_RE.test(line)) {
        const group = [line];
        while (i + 1 < lines.length && NUMBERED_ITEM_RE.test(lines[i + 1])) {
          i++;
          group.push(lines[i]);
        }
        blocks.push({ text: group.join('\n'), isBlock: true });
        i++;
        continue;
      }

      if (KEY_VALUE_RE.test(line) && i + 1 < lines.length && KEY_VALUE_RE.test(lines[i + 1])) {
        const group = [line];
        while (i + 1 < lines.length && KEY_VALUE_RE.test(lines[i + 1])) {
          i++;
          group.push(lines[i]);
        }
        blocks.push({ text: group.join('\n'), isBlock: true });
        i++;
        continue;
      }

      if (DOC_ITEM_RE.test(line) && i + 1 < lines.length && DOC_ITEM_RE.test(lines[i + 1])) {
        const group = [line];
        while (i + 1 < lines.length && DOC_ITEM_RE.test(lines[i + 1])) {
          i++;
          group.push(lines[i]);
        }
        blocks.push({ text: group.join('\n'), isBlock: true });
        i++;
        continue;
      }

      blocks.push({ text: line, isBlock: false });
      i++;
    }

    return blocks;
  }

  function mergeBlocksDownToTarget(initialBlocks, targetCount) {
    const blocks = initialBlocks.map((b) => ({ ...b }));

    // Pass 1: attach a colon lead-in line directly onto the list/spec block below it
    for (let i = 0; i < blocks.length - 1 && blocks.length > targetCount; i++) {
      if (LEAD_IN_COLON_RE.test(blocks[i].text) && blocks[i + 1].isBlock) {
        blocks.splice(i, 2, {
          text: `${blocks[i].text}\n${blocks[i + 1].text}`,
          isBlock: true
        });
        i = Math.max(-1, i - 1);
      }
    }

    // Pass 2: if first line is a very short preamble without greeting/ack, attach to second non-list block
    if (
      blocks.length >= targetCount + 2 &&
      blocks[0].text.length < 25 &&
      !/(?:您好|收悉|来函)/.test(blocks[0].text) &&
      !blocks[1].isBlock
    ) {
      blocks.splice(0, 2, {
        text: `${blocks[0].text}\n${blocks[1].text}`,
        isBlock: false
      });
    }

    // Pass 2b: if the trailing line is a tiny closing postscript (<= 12 chars) right after another closing sentence, group them
    if (
      blocks.length > targetCount &&
      blocks.length >= 3 &&
      blocks[blocks.length - 1].text.length <= 12 &&
      !blocks[blocks.length - 2].isBlock &&
      CLOSING_SENTENCE_RE.test(blocks[blocks.length - 2].text)
    ) {
      const last = blocks.pop();
      blocks[blocks.length - 1] = {
        text: `${blocks[blocks.length - 1].text}\n${last.text}`,
        isBlock: false
      };
    }

    // Pass 3: keep opening (index 0) and closing (last index) intact, merge middle blocks
    while (blocks.length > targetCount) {
      if (blocks.length <= 2) break;
      let mergeIdx = 1;
      let minCombined = Infinity;
      const maxStart = Math.max(1, blocks.length - 3);
      for (let i = 1; i <= maxStart; i++) {
        const combinedLen = blocks[i].text.length + blocks[i + 1].text.length;
        if (combinedLen < minCombined) {
          minCombined = combinedLen;
          mergeIdx = i;
        }
      }
      blocks.splice(mergeIdx, 2, {
        text: `${blocks[mergeIdx].text}\n${blocks[mergeIdx + 1].text}`,
        isBlock: blocks[mergeIdx].isBlock || blocks[mergeIdx + 1].isBlock
      });
    }

    return blocks.map((b) => b.text);
  }

  function expandBlocksUpToTarget(initialBlocks, targetCount) {
    let chunks = initialBlocks.map((b) => ({ ...b }));

    if (targetCount === 3 && chunks.length === 1) {
      return splitSingleBodyIntoThree(chunks[0].text);
    }

    if (targetCount === 3 && chunks.length === 2) {
      const [first, second] = chunks;
      if (!first.isBlock && (second.isBlock || (splitSentences(first.text).length >= 3 && first.text.length > second.text.length * 1.6))) {
        const [openPart, detailPart] = splitOpeningFromBody(first.text);
        return [openPart, detailPart, second.text];
      }
      if (!second.isBlock && splitSentences(second.text).length >= 2) {
        const [detailPart, closePart] = splitClosingFromBody(second.text);
        return [first.text, detailPart, closePart];
      }
      if (!first.isBlock) {
        const [openPart, detailPart] = splitOpeningFromBody(first.text);
        return [openPart, detailPart, second.text];
      }
    }

    let guard = 0;
    while (chunks.length < targetCount && guard < 15) {
      guard++;
      let bestIdx = -1;
      let maxLen = -1;
      chunks.forEach((c, i) => {
        if (!c.isBlock && c.text.length > maxLen) {
          maxLen = c.text.length;
          bestIdx = i;
        }
      });
      if (bestIdx === -1) {
        chunks.forEach((c, i) => {
          if (c.text.length > maxLen) {
            maxLen = c.text.length;
            bestIdx = i;
          }
        });
      }
      if (bestIdx === -1 || chunks[bestIdx].text.length < 4) {
        break;
      }
      const [left, right] = bestIdx === chunks.length - 1
        ? splitClosingFromBody(chunks[bestIdx].text)
        : splitOpeningFromBody(chunks[bestIdx].text);
      if (!left || !right) break;
      chunks.splice(bestIdx, 1, { text: left, isBlock: false }, { text: right, isBlock: false });
    }

    return chunks.map((c) => c.text);
  }

  function splitBodyIntoTargetSegments(bodyLines, targetCount) {
    const { coreLines, wishSuffix } = extractTrailingWish(bodyLines);
    const blocks = groupAtomicBlocks(coreLines);

    let bodyParts;
    if (blocks.length === targetCount) {
      bodyParts = blocks.map((b) => b.text);
    } else if (blocks.length > targetCount) {
      bodyParts = mergeBlocksDownToTarget(blocks, targetCount);
    } else {
      bodyParts = expandBlocksUpToTarget(blocks, targetCount);
    }

    if (wishSuffix && bodyParts.length > 0) {
      bodyParts[bodyParts.length - 1] = `${bodyParts[bodyParts.length - 1]}\n${wishSuffix}`;
    } else if (wishSuffix) {
      bodyParts.push(wishSuffix);
    }

    return bodyParts;
  }

  function splitLetterIntoSixSegments(rawText) {
    const lines = String(rawText || '')
      .split(/\r?\n+/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) return [];

    // 1. Identify optional 标题 and 称呼 at the top
    let bodyStart = 0;
    let titleLine = null;
    let greetingLine = null;

    if (lines.length >= 3 && isTitleLine(lines[0], lines[1])) {
      titleLine = lines[0];
      bodyStart = 1;
      if (isGreetingLine(lines[1])) {
        greetingLine = lines[1];
        bodyStart = 2;
      }
    } else if (lines.length >= 2 && isGreetingLine(lines[0])) {
      greetingLine = lines[0];
      bodyStart = 1;
    } else if (lines.length >= 3 && lines[0].length <= 45 && !/[。！？!?]$/.test(lines[0])) {
      titleLine = lines[0];
      bodyStart = 1;
      if (isGreetingLine(lines[1])) {
        greetingLine = lines[1];
        bodyStart = 2;
      }
    }

    // 2. Identify 落款与日期 (or standalone 落款 / 日期) at the bottom
    let bodyEnd = lines.length;
    let dateLine = null;
    let signLine = null;

    if (bodyEnd > bodyStart && isDateLine(lines[bodyEnd - 1])) {
      dateLine = lines[bodyEnd - 1];
      bodyEnd--;
      if (bodyEnd > bodyStart && isSignOffLine(lines[bodyEnd - 1], true)) {
        signLine = lines[bodyEnd - 1];
        bodyEnd--;
      }
    } else if (bodyEnd > bodyStart && isSignOffLine(lines[bodyEnd - 1], false)) {
      signLine = lines[bodyEnd - 1];
      bodyEnd--;
    }

    let closingSegment = null;
    if (signLine && dateLine) {
      closingSegment = { role: '落款与日期', text: `${signLine}\n${dateLine}` };
    } else if (signLine) {
      closingSegment = { role: '落款', text: signLine };
    } else if (dateLine) {
      closingSegment = { role: '日期', text: dateLine };
    }

    // 3. Split 正文 into 3 segments (when 标题 exists) or 4 segments (when 标题 is omitted)
    const headerCount = (titleLine ? 1 : 0) + (greetingLine ? 1 : 0);
    const footerCount = closingSegment ? 1 : 0;
    const targetBodyCount = Math.max(1, 6 - headerCount - footerCount);

    const bodyLines = lines.slice(bodyStart, bodyEnd);
    const bodyTexts = splitBodyIntoTargetSegments(bodyLines, targetBodyCount);

    const segments = [];
    if (titleLine) segments.push({ role: '标题', text: titleLine });
    if (greetingLine) segments.push({ role: '称呼', text: greetingLine });
    bodyTexts.forEach((text) => {
      if (text) segments.push({ role: '正文', text });
    });
    if (closingSegment) segments.push(closingSegment);

    return segments.slice(0, 6);
  }

  return {
    isDateLine,
    isWishSalutationLine,
    isGreetingLine,
    isTitleLine,
    isSignOffLine,
    detectSegmentRole,
    splitSentences,
    splitLetterIntoSixSegments
  };
}));
