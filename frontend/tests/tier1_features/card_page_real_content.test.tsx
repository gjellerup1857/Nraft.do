import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { cleanCardTitle, getCardRealExcerpt } from '../../src/utils/cardDocHelper';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { PageBlockItem } from '../../src/components/Editor/PageBlockItem';
import { LocalDocStore } from '../../src/services/idb';
import { Block, Document } from '../../src/types';
import { waitNextTick } from '../test_helpers';

describe('卡片與頁面真實內文顯示與重複字段杜絕測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.restoreAllMocks();
  });

  describe('工具函式 cleanCardTitle 與 getCardRealExcerpt 規格測試', () => {
    it('TC-HELPER-01: cleanCardTitle 正確處理空值與舊版無效佔位符號，統一回傳「無標題」', () => {
      expect(cleanCardTitle('')).toBe('無標題');
      expect(cleanCardTitle('   ')).toBe('無標題');
      expect(cleanCardTitle(undefined)).toBe('無標題');
      expect(cleanCardTitle('未命名卡片')).toBe('無標題');
      expect(cleanCardTitle('新卡片')).toBe('無標題');
      expect(cleanCardTitle('頁面標題')).toBe('無標題');
      expect(cleanCardTitle('未命名頁面')).toBe('無標題');
      expect(cleanCardTitle('頁面')).toBe('無標題');
      expect(cleanCardTitle('卡片')).toBe('無標題');
    });

    it('TC-HELPER-02: cleanCardTitle 具備重複字段消除機制，自動修復「文檔文檔」與「標題標題」', () => {
      expect(cleanCardTitle('文檔文檔')).toBe('文檔');
      expect(cleanCardTitle('標題標題')).toBe('標題');
      expect(cleanCardTitle('測試文件測試文件')).toBe('測試文件');
      expect(cleanCardTitle('正常文檔')).toBe('正常文檔');
      expect(cleanCardTitle('Nraft Docs')).toBe('Nraft Docs');
    });

    it('TC-HELPER-03: getCardRealExcerpt 正確獲取子文檔首行真實內文，無內容時統一回傳「目前沒有內容」', () => {
      // 1. 完全無內容文檔
      const emptyDoc: Document = {
        id: 'doc-sub-1',
        title: '子頁面',
        blocks: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      expect(getCardRealExcerpt(emptyDoc)).toBe('目前沒有內容');
      expect(getCardRealExcerpt(null)).toBe('目前沒有內容');

      // 2. 只有假文字或空白區塊
      const dummyDoc: Document = {
        id: 'doc-sub-2',
        title: '子頁面',
        blocks: [
          { id: 'b1', type: 'paragraph', content: '   ' },
          { id: 'b2', type: 'paragraph', content: '頁面預覽將顯示在此處，按一下以新增內容。' },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      expect(getCardRealExcerpt(dummyDoc)).toBe('目前沒有內容');

      // 3. 具備真實文字區塊
      const realDoc: Document = {
        id: 'doc-sub-3',
        title: '後台導入AI',
        blocks: [
          { id: 'b1', type: 'paragraph', content: '' },
          { id: 'b2', type: 'paragraph', content: '實作實作文檔文' },
          { id: 'b3', type: 'paragraph', content: '最適合先做前三項。' },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      expect(getCardRealExcerpt(realDoc)).toBe('實作實作文檔文');
    });
  });

  describe('CardBlockItem 組件渲染與點擊鑽入測試', () => {
    it('TC-CARD-01: 當卡片沒有關聯子文檔或無內容時，顯示「無標題」與「目前沒有內容」', async () => {
      vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);

      const cardBlock: Block = {
        id: 'blk-card-1',
        type: 'card',
        content: '',
        meta: {
          subDocId: 'sub-non-exist',
          cardTitle: '',
          cardExcerpt: '',
          cardStyle: 'top-cover',
        },
      };

      render(
        h(CardBlockItem, {
          block: cardBlock,
          index: 0,
          onUpdate: vi.fn(),
          onDrillDown: vi.fn(),
          onDeleteBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick();

      const titleEl = container.querySelector('.nui-rich-card__title');
      expect(titleEl?.textContent?.trim()).toBe('無標題');

      const excerptEl = container.querySelector('.nui-rich-card__excerpt');
      expect(excerptEl?.textContent?.trim()).toBe('目前沒有內容');

      // 卡片本身不可 contentEditable，杜絕 IME 衝突
      expect(titleEl?.getAttribute('contenteditable')).toBeNull();
    });

    it('TC-CARD-02: 當有真實子文檔時，卡片顯示子文檔的真實標題與首行內文，並自動去除重複字段', async () => {
      const subDoc: Document = {
        id: 'sub-real-1',
        title: '文檔文檔', // 模擬歷史重複標題
        blocks: [
          { id: 'b1', type: 'paragraph', content: '昨天的各通道代付成功率是多少？' },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => {
        if (id === 'sub-real-1') return subDoc;
        return null;
      });

      const cardBlock: Block = {
        id: 'blk-card-2',
        type: 'card',
        content: '文檔文檔',
        meta: {
          subDocId: 'sub-real-1',
          cardTitle: '文檔文檔',
          cardExcerpt: '舊假文字',
          cardStyle: 'top-cover',
        },
      };

      const drillDownMock = vi.fn();
      render(
        h(CardBlockItem, {
          block: cardBlock,
          index: 0,
          onUpdate: vi.fn(),
          onDrillDown: drillDownMock,
          onDeleteBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick();
      await waitNextTick();

      // 標題應自動去重為「文檔」
      const titleEl = container.querySelector('.nui-rich-card__title');
      expect(titleEl?.textContent?.trim()).toBe('文檔');

      // 首行摘要應顯示真實內文
      const excerptEl = container.querySelector('.nui-rich-card__excerpt');
      expect(excerptEl?.textContent?.trim()).toBe('昨天的各通道代付成功率是多少？');

      // 點擊卡片觸發平滑鑽入
      const cardEl = container.querySelector('.nui-rich-card--top-cover') as HTMLElement;
      cardEl.click();
      expect(drillDownMock).toHaveBeenCalledWith('sub-real-1', '文檔');
    });
  });

  describe('PageBlockItem 組件渲染與點擊鑽入測試', () => {
    it('TC-PAGE-01: 頁面區塊無內容時顯示「無標題」與「目前沒有內容」，無 contentEditable 衝突', async () => {
      vi.spyOn(LocalDocStore, 'getDoc').mockResolvedValue(null);

      const pageBlock: Block = {
        id: 'blk-page-1',
        type: 'page',
        content: '',
        meta: {
          subDocId: 'sub-page-empty',
          cardTitle: '',
          cardExcerpt: '',
        },
      };

      render(
        h(PageBlockItem, {
          block: pageBlock,
          index: 0,
          onUpdate: vi.fn(),
          onDrillDown: vi.fn(),
          onDeleteBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick();

      const titleEl = container.querySelector('.nui-page-row-item__title');
      expect(titleEl?.textContent?.trim()).toBe('無標題');
      expect(titleEl?.getAttribute('contenteditable')).toBeNull();

      const excerptEl = container.querySelector('.nui-page-row-item__excerpt');
      expect(excerptEl?.textContent?.trim()).toBe('目前沒有內容');
    });

    it('TC-PAGE-02: 頁面區塊有真實子文檔時，顯示真實標題與真實首行，點擊整列鑽入編輯', async () => {
      const subDoc: Document = {
        id: 'sub-page-real',
        title: '我的新企劃',
        blocks: [
          { id: 'b1', type: 'paragraph', content: '這是第一段真實企劃內容。' },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      vi.spyOn(LocalDocStore, 'getDoc').mockImplementation(async (id: string) => {
        if (id === 'sub-page-real') return subDoc;
        return null;
      });

      const pageBlock: Block = {
        id: 'blk-page-2',
        type: 'page',
        content: '我的新企劃',
        meta: {
          subDocId: 'sub-page-real',
          cardTitle: '我的新企劃',
          cardExcerpt: '',
        },
      };

      const drillDownMock = vi.fn();
      render(
        h(PageBlockItem, {
          block: pageBlock,
          index: 0,
          onUpdate: vi.fn(),
          onDrillDown: drillDownMock,
          onDeleteBlock: vi.fn(),
        }),
        container
      );
      await waitNextTick();
      await waitNextTick();

      const titleEl = container.querySelector('.nui-page-row-item__title');
      expect(titleEl?.textContent?.trim()).toBe('我的新企劃');

      const excerptEl = container.querySelector('.nui-page-row-item__excerpt');
      expect(excerptEl?.textContent?.trim()).toBe('這是第一段真實企劃內容。');

      const rowEl = container.querySelector('.nui-page-row-item') as HTMLElement;
      rowEl.click();
      expect(drillDownMock).toHaveBeenCalledWith('sub-page-real', '我的新企劃');
    });
  });
});
