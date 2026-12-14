import { describe, it, expect, beforeEach } from 'vitest';
import { h, render } from 'preact';
import * as fs from 'fs';
import * as path from 'path';
import { applyThemeAndAccent, NRAFT_ACCENT_COLORS } from '../../src/state/ui';
import { CardBlockItem } from '../../src/components/Editor/CardBlockItem';
import { FileExplorer } from '../../src/components/Explorer/FileExplorer';
import { Block } from '../../src/types';

describe('Milestone 2: Nraft Design Tokens & Visual Parity Suite', () => {
  const varsPath = path.resolve(__dirname, '../../src/styles/_variables.scss');
  const scssPath = path.resolve(__dirname, '../../src/styles/main.scss');
  const varsContent = fs.readFileSync(varsPath, 'utf-8');
  const scssContent = fs.readFileSync(scssPath, 'utf-8');

  beforeEach(() => {
    document.documentElement.className = '';
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-resolved-theme');
    document.documentElement.removeAttribute('data-accent');
    document.body.className = '';
  });

  it('TC-M2-01: SCSS Design Tokens 靜態檢驗：底色、次級面板、Header Blur、瀰散陰影與字階尺度', () => {
    // 1. 檢驗深色底色 #18181b 與畫布 #1e1e1e、次級面板 #232326 ~ #27272a
    expect(varsContent).toMatch(/\$nui-dark-base:\s*#18181b/i);
    expect(varsContent).toMatch(/\$nui-dark-canvas:\s*#1e1e1e/i);
    expect(varsContent).toMatch(/\$nui-dark-panel:\s*#232326/i);
    expect(varsContent).toMatch(/\$nui-dark-panel-hover:\s*#27272a/i);

    // 2. 檢驗淺色畫布 #FCFDFE
    expect(varsContent).toMatch(/\$nui-light-canvas:\s*#fcfdfe/i);

    // 3. 檢驗 CSS Custom Properties 在 main.scss 中的映射
    expect(scssContent).toMatch(/--nui-base:\s*#\{\$nui-light-base\}/);
    expect(scssContent).toMatch(/--nui-canvas:\s*#\{\$nui-light-canvas\}/);
    expect(scssContent).toMatch(/--nui-panel:\s*#\{\$nui-light-panel\}/);

    // 4. 檢驗 Header Nav 導航列 blur(16px) 效果
    expect(scssContent).toMatch(/backdrop-filter:\s*blur\(16px\)/);
    expect(scssContent).toMatch(/-webkit-backdrop-filter:\s*blur\(16px\)/);

    // 5. 檢驗 5 大瀰散陰影在 SCSS 變數與 CSS properties 中的定義
    expect(varsContent).toMatch(/\$shadow-xxs:/);
    expect(varsContent).toMatch(/\$shadow-xs:/);
    expect(varsContent).toMatch(/\$shadow-sm:/);
    expect(varsContent).toMatch(/\$shadow-md:/);
    expect(varsContent).toMatch(/\$shadow-doc:/);
    expect(varsContent).toMatch(/\$shadow-inner-light:/);
    expect(varsContent).toMatch(/\$shadow-inner-dark:/);

    expect(scssContent).toMatch(/--shadow-xxs:/);
    expect(scssContent).toMatch(/--shadow-xs:/);
    expect(scssContent).toMatch(/--shadow-sm:/);
    expect(scssContent).toMatch(/--shadow-md:/);
    expect(scssContent).toMatch(/--shadow-doc:/);
    expect(scssContent).toMatch(/--shadow-inner:/);

    // 6. 檢驗字階尺度 Tokens
    expect(varsContent).toMatch(/\$font-size-title:\s*clamp\(32px/);
    expect(varsContent).toMatch(/\$font-size-subtitle:\s*clamp\(22px/);
    expect(varsContent).toMatch(/\$font-size-heading:\s*clamp\(18px/);
    expect(varsContent).toMatch(/\$line-height-body:\s*1\.65/);
    expect(varsContent).toMatch(/\$color-caption:\s*#71717a/i);

    expect(scssContent).toMatch(/--font-title:/);
    expect(scssContent).toMatch(/--font-subtitle:/);
    expect(scssContent).toMatch(/--font-heading:/);
    expect(scssContent).toMatch(/--line-height-body:/);
  });

  it('TC-M2-02: 六大強調色 (6 Accent Hues) 雙向切換與 data-accent 綁定', () => {
    // 驗證 6 種標準色值
    expect(NRAFT_ACCENT_COLORS.blue).toBe('#2080f0');
    expect(NRAFT_ACCENT_COLORS.pink).toBe('#e11d48');
    expect(NRAFT_ACCENT_COLORS.green).toBe('#10b981');
    expect(NRAFT_ACCENT_COLORS.purple).toBe('#8b5cf6');
    expect(NRAFT_ACCENT_COLORS.yellow).toBe('#f59e0b');
    expect(NRAFT_ACCENT_COLORS.gray).toBe('#71717a');

    // 測試切換至 blue（依已核准 D2 / Phase 1 規格：預設色由 CSS 雙態規則驅動，不以 inline --nui-accent 壓死深色覆寫）
    applyThemeAndAccent('dark', '#2080f0');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-resolved-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-accent')).toBe('blue');
    expect(document.documentElement.style.getPropertyValue('--nui-accent')).toBe('');

    // 測試切換至 pink
    applyThemeAndAccent('light', '#e11d48');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-accent')).toBe('pink');

    // 測試切換至 green
    applyThemeAndAccent('dark', '#10b981');
    expect(document.documentElement.getAttribute('data-accent')).toBe('green');

    // 測試切換至 purple
    applyThemeAndAccent('light', '#8b5cf6');
    expect(document.documentElement.getAttribute('data-accent')).toBe('purple');

    // 測試切換至 yellow
    applyThemeAndAccent('light', '#f59e0b');
    expect(document.documentElement.getAttribute('data-accent')).toBe('yellow');

    // 測試切換至 gray
    applyThemeAndAccent('light', '#71717a');
    expect(document.documentElement.getAttribute('data-accent')).toBe('gray');

    // 測試自訂色時正確寫入 data-accent="custom" 與 inline --nui-accent
    applyThemeAndAccent('light', '#ff6600');
    expect(document.documentElement.getAttribute('data-accent')).toBe('custom');
    expect(document.documentElement.style.getPropertyValue('--nui-accent')).toBe('#ff6600');
  });

  it('TC-M2-03: 十色編輯器調色盤 (10 Editor Colors) 在深淺色模式下的定義檢驗', () => {
    const expectedColorTokens = [
      '--editor-bluedark',
      '--editor-bluelight',
      '--editor-cyan',
      '--editor-green',
      '--editor-orange',
      '--editor-red',
      '--editor-purple',
      '--editor-brown',
      '--editor-greydark',
      '--editor-greylight',
    ];

    expectedColorTokens.forEach((token) => {
      expect(scssContent).toContain(`${token}:`);
    });
  });

  it('TC-M2-04: 五大卡片與封面漸層 (5 Gradients) 完整定義檢驗', () => {
    // 驗證 _variables.scss 中精確色票漸層
    expect(varsContent).toMatch(/\$gradient-blue:\s*linear-gradient\(108\.9deg/);
    expect(varsContent).toMatch(/\$gradient-purple:\s*linear-gradient\(109\.45deg/);
    expect(varsContent).toMatch(/\$gradient-pink:\s*linear-gradient\(108\.9deg/);
    expect(varsContent).toMatch(/\$gradient-orange:\s*linear-gradient\(108\.9deg/);
    expect(varsContent).toMatch(/\$gradient-gold:\s*linear-gradient\(108\.9deg/);

    // 驗證 main.scss 中的 CSS variable 導出
    expect(scssContent).toMatch(/--gradient-blue:\s*#\{\$gradient-blue\}/);
    expect(scssContent).toMatch(/--gradient-purple:\s*#\{\$gradient-purple\}/);
    expect(scssContent).toMatch(/--gradient-pink:\s*#\{\$gradient-pink\}/);
    expect(scssContent).toMatch(/--gradient-orange:\s*#\{\$gradient-orange\}/);
    expect(scssContent).toMatch(/--gradient-gold:\s*#\{\$gradient-gold\}/);
  });

  it('TC-M2-05: 0.43 迷你紙片卡片預覽 (Paper Style) DOM 結構與比例驗證', () => {
    const paperBlock: Block = {
      id: 'block-card-paper-1',
      type: 'card',
      content: '專案藍圖架構',
      meta: {
        cardStyle: 'paper',
        cardTheme: 'blue',
      },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);

    render(
      h(CardBlockItem, {
        block: paperBlock,
        index: 0,
        readOnly: false,
        onUpdate: () => {},
        onDrillDown: () => {},
        onDeleteBlock: () => {},
      }),
      container
    );

    // 驗證外層卡片類別
    const cardEl = container.querySelector('.nui-rich-card--paper');
    expect(cardEl).not.toBeNull();

    // 驗證迷你小紙片容器與底部遮罩
    const paperContainer = container.querySelector('.nui-card-paper-container');
    expect(paperContainer).not.toBeNull();

    const paperSheet = container.querySelector('.nui-card-paper-sheet');
    expect(paperSheet).not.toBeNull();

    const paperMask = container.querySelector('.nui-card-paper-mask');
    expect(paperMask).not.toBeNull();

    // 驗證底部標題
    const paperTitle = container.querySelector('.nui-rich-card__paper-title');
    expect(paperTitle).not.toBeNull();
    expect(paperTitle!.textContent).toBe('專案藍圖架構');

    // 驗證 SCSS 規格包含 scale(0.43) 與 aspect-ratio 3/4
    expect(scssContent).toMatch(/transform:\s*scale\(0\.43\)/);
    expect(scssContent).toMatch(/aspect-ratio:\s*3\s*\/\s*4/);
    expect(scssContent).toMatch(/-webkit-mask-image:/);

    document.body.removeChild(container);
  });

  it('TC-M2-06: 主頁卡片網格 (Grid View) 流式比例 1 : 1.15 (上限 268px) 與縮圖/資訊結構驗證', () => {
    // 1. 驗證卡片流式寬高與比例規範：寬度 100%、自動高度、最大高度 268px、比例 1.15，圓角 12px
    expect(varsContent).toMatch(/\$card-grid-width:\s*100%/);
    expect(varsContent).toMatch(/\$card-grid-height:\s*auto/);
    expect(varsContent).toMatch(/\$card-grid-max-height:\s*268px/);
    expect(varsContent).toMatch(/\$card-grid-ratio:\s*1\.15/);
    expect(varsContent).toMatch(/\$card-grid-radius:\s*12px/);

    // 2. 驗證 78% 預覽與 22% 資訊代幣定義，並確保主樣式採用流式 aspect-ratio 且不寫死 371px
    expect(varsContent).toMatch(/\$card-preview-percent:\s*78%/);
    expect(varsContent).toMatch(/\$card-info-percent:\s*22%/);
    expect(scssContent).toMatch(/aspect-ratio:\s*1\s*\/\s*var\(--card-grid-ratio,\s*1\.15\)/);
    expect(scssContent).not.toMatch(/height:\s*371px/);

    // 3. 驗證 FileExplorer 渲染時，預覽區在上方，資訊區在下方
    const container = document.createElement('div');
    document.body.appendChild(container);

    const mockDocMeta = {
      'doc-grid-test-1': {
        id: 'doc-grid-test-1',
        title: '產品規格書',
        folderId: 'f-1',
        updatedAt: Date.now(),
      },
    };

    render(
      h(FileExplorer, {
        docMeta: mockDocMeta as any,
        folders: [{ id: 'f-1', name: '專案', parentId: '' }],
        activeFolderIdVal: 'all',
        onSelectDoc: () => {},
        onNewDoc: () => {},
        onSelectFolder: () => {},
      }),
      container
    );

    const card = container.querySelector('.nui-document-card');
    expect(card).not.toBeNull();

    // 驗證子元素順序：第 1 個為縮圖預覽 (78%)，第 2 個為資訊 (22%)
    const children = card!.children;
    expect(children.length).toBeGreaterThanOrEqual(2);
    expect(children[0].classList.contains('nui-card-thumbnail') || children[0].classList.contains('nui-card-body')).toBe(true);
    expect(children[1].classList.contains('nui-card-info') || children[1].classList.contains('nui-card-header')).toBe(true);

    // 驗證標題文字與副標題
    const titleEl = card!.querySelector('.nui-card-title');
    expect(titleEl).not.toBeNull();
    expect(titleEl!.textContent).toBe('產品規格書');

    document.body.removeChild(container);
  });
});
