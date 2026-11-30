import { describe, it, expect } from 'vitest';
import { Block } from '../../src/types';

function simulateBackendRenderBlock(blk: Block): string {
  const escapeHtml = (str: string) =>
    (str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const content = escapeHtml(blk.content);

  switch (blk.type) {
    case 'heading': {
      let level = 2;
      const rawLevel = Number(blk.meta?.level);
      if (rawLevel >= 1 && rawLevel <= 6) {
        level = rawLevel;
      }
      return `<h${level}>${content}</h${level}>\n`;
    }
    case 'paragraph':
      return `<p>${content}</p>\n`;
    case 'code': {
      const lang = blk.meta?.language ? escapeHtml(String(blk.meta.language)) : '';
      return `<pre><code class="language-${lang}">${content}</code></pre>\n`;
    }
    case 'quote':
      return `<blockquote>${content}</blockquote>\n`;
    case 'todo': {
      const checked = Boolean(blk.meta?.checked);
      const state = checked ? 'checked' : '';
      return `<div class="todo-item"><input type="checkbox" ${state} disabled/> <span>${content}</span></div>\n`;
    }
    case 'list': {
      if (blk.meta?.ordered) {
        const orderIdx = Number(blk.meta?.orderIndex) || 1;
        return `<div class="list-item-ordered"><span class="list-num">${orderIdx}.</span> <span>${content}</span></div>\n`;
      }
      return `<ul><li>${content}</li></ul>\n`;
    }
    case 'divider':
      return '<hr class="divider"/>\n';
    case 'card':
    case 'page': {
      const title = blk.meta?.cardTitle ? escapeHtml(String(blk.meta.cardTitle)) : content;
      const subID = blk.meta?.subDocId ? escapeHtml(String(blk.meta.subDocId)) : '';
      return `<div class="card-subpage"><a href="${subID}.html">🪪 ${title}</a></div>\n`;
    }
    default:
      return `<p>${content}</p>\n`;
  }
}

describe('Tier 2 - F12 邊界: 後端渲染與資料相容極端情境 (Backend Data Compatibility Edge Cases)', () => {
  it('TC-F12-E01: 當 meta 為 undefined 或 null 時安全降級渲染，不拋出錯誤', () => {
    const blk: Block = {
      id: 'b-null-meta',
      type: 'heading',
      content: '無 Meta 標題',
      meta: undefined as any,
    };

    const html = simulateBackendRenderBlock(blk);
    // 預設降級為 h2
    expect(html).toBe('<h2>無 Meta 標題</h2>\n');
  });

  it('TC-F12-E02: 含有惡意 JavaScript XSS 字串時，嚴格轉義防禦', () => {
    const maliciousBlock: Block = {
      id: 'b-xss',
      type: 'paragraph',
      content: '<script>alert("XSS")</script><img src=x onerror=alert(1)>',
    };

    const html = simulateBackendRenderBlock(maliciousBlock);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('TC-F12-E03: 極端 level 數值 (如 -5 或 99) 嚴格限制在合法 h1~h6 區間', () => {
    const blkInvalidLow: Block = { id: 'b1', type: 'heading', content: '過低', meta: { level: -5 } };
    const blkInvalidHigh: Block = { id: 'b2', type: 'heading', content: '過高', meta: { level: 99 } };

    expect(simulateBackendRenderBlock(blkInvalidLow)).toBe('<h2>過低</h2>\n');
    expect(simulateBackendRenderBlock(blkInvalidHigh)).toBe('<h2>過高</h2>\n');
  });

  it('TC-F12-E04: 未知的自訂 BlockType 安全降級為普通段落 <p>', () => {
    const unknownBlock: Block = {
      id: 'b-custom',
      type: 'custom_widget' as any,
      content: '未知組件內容',
    };

    const html = simulateBackendRenderBlock(unknownBlock);
    expect(html).toBe('<p>未知組件內容</p>\n');
  });

  it('TC-F12-E05: 超長文字與特殊符號之代碼塊語言標記安全轉義', () => {
    const codeBlock: Block = {
      id: 'b-code',
      type: 'code',
      content: 'SELECT * FROM users;',
      meta: { language: 'sql" onclick="alert(1)' },
    };

    const html = simulateBackendRenderBlock(codeBlock);
    expect(html).not.toContain('onclick="alert(1)"');
    expect(html).toContain('&quot;');
  });
});
