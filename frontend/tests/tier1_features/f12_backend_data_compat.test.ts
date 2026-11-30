import { describe, it, expect } from 'vitest';
import { Block, BlockType, Document } from '../../src/types';

// 模擬後端 publish.go 的 renderBlock 行為以驗證前端資料與後端發布契約完全對齊
function simulateBackendRenderBlock(blk: Block): string {
  const escapeHtml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const content = escapeHtml(blk.content);

  switch (blk.type) {
    case 'heading': {
      const level = Number(blk.meta?.level) || 2;
      return `<h${level}>${content}</h${level}>\n`;
    }
    case 'paragraph':
      return `<p>${content}</p>\n`;
    case 'code': {
      const lang = blk.meta?.language || '';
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
      const title = blk.meta?.cardTitle ? escapeHtml(blk.meta.cardTitle) : content;
      const subID = blk.meta?.subDocId ? escapeHtml(blk.meta.subDocId) : '';
      return `<div class="card-subpage"><a href="${subID}.html">🪪 ${title}</a></div>\n`;
    }
    default:
      return `<p>${content}</p>\n`;
  }
}

describe('Tier 1 - F12: 後端資料相容性與發布渲染 (Backend Data Compatibility & Publish Render)', () => {
  it('TC-F12-01: Document 結構滿足後端原子 JSON 儲存要求', () => {
    const doc: Document = {
      id: 'doc-test-123',
      title: '測試文件標題',
      workspaceId: 'ws-test',
      blocks: [
        { id: 'b1', type: 'heading', content: '章節一', meta: { level: 1 } },
        { id: 'b2', type: 'paragraph', content: '內容段落' },
      ],
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    };

    const jsonStr = JSON.stringify(doc);
    const parsed = JSON.parse(jsonStr) as Document;

    expect(parsed.id).toBe('doc-test-123');
    expect(parsed.blocks.length).toBe(2);
    expect(parsed.blocks[0].meta?.level).toBe(1);
  });

  it('TC-F12-02: 無序清單與有序清單能精確轉換為靜態 HTML', () => {
    const bulletBlock: Block = { id: 'b1', type: 'list', content: '項目一' };
    const orderedBlock: Block = { id: 'b2', type: 'list', content: '步驟一', meta: { ordered: true, orderIndex: 1 } };

    const bulletHtml = simulateBackendRenderBlock(bulletBlock);
    expect(bulletHtml).toBe('<ul><li>項目一</li></ul>\n');

    const orderedHtml = simulateBackendRenderBlock(orderedBlock);
    expect(orderedHtml).toContain('<div class="list-item-ordered">');
    expect(orderedHtml).toContain('1.');
    expect(orderedHtml).toContain('步驟一');
  });

  it('TC-F12-03: 待辦清單 (todo) 依 checked 狀態輸出正確標籤', () => {
    const todoUnchecked: Block = { id: 'b1', type: 'todo', content: '未完成', meta: { checked: false } };
    const todoChecked: Block = { id: 'b2', type: 'todo', content: '已完成', meta: { checked: true } };

    const html1 = simulateBackendRenderBlock(todoUnchecked);
    expect(html1).toContain('<input type="checkbox"  disabled/>');

    const html2 = simulateBackendRenderBlock(todoChecked);
    expect(html2).toContain('<input type="checkbox" checked disabled/>');
  });

  it('TC-F12-04: 代碼塊、引言與分隔線能安全轉譯特殊字元', () => {
    const codeBlock: Block = {
      id: 'b1',
      type: 'code',
      content: '<div>Hello & World</div>',
      meta: { language: 'typescript' },
    };
    const html = simulateBackendRenderBlock(codeBlock);
    expect(html).toContain('class="language-typescript"');
    expect(html).toContain('&lt;div&gt;Hello &amp; World&lt;/div&gt;');

    const dividerBlock: Block = { id: 'b2', type: 'divider', content: '' };
    expect(simulateBackendRenderBlock(dividerBlock)).toBe('<hr class="divider"/>\n');
  });

  it('TC-F12-05: 嵌套卡片與子頁面 (card / page) 能正確生成微縮卡片導航連結', () => {
    const cardBlock: Block = {
      id: 'b1',
      type: 'card',
      content: '產品詳細規格',
      meta: {
        cardTitle: '專案藍圖',
        subDocId: 'doc-sub-007',
      },
    };
    const html = simulateBackendRenderBlock(cardBlock);
    expect(html).toContain('class="card-subpage"');
    expect(html).toContain('href="doc-sub-007.html"');
    expect(html).toContain('專案藍圖');
  });
});
