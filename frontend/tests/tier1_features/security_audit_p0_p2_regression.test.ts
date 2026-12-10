import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import '../test_helpers';
import {
  clearAuthSession,
  currentUser,
  currentWorkspaceId,
  purgeSensitiveLocalState,
  readStoredUser,
  setAuthSession,
  token,
} from '../../src/state/auth';
import {
  aiAvailableModels,
  aiCustomConfig,
  customWorkspaceTags,
  saveAiCustomConfig,
  showAISidebar,
  starredDocsMap,
} from '../../src/state/ui';
import {
  addOrUpdateCustomPlugin,
  exportCustomPluginToJSON,
  formatDocumentAsObsidianMarkdown,
  importCustomPluginFromJSON,
  resetPluginsStateForTest,
} from '../../src/state/plugins';
import { LocalDocStore } from '../../src/services/idb';
import { ApiService } from '../../src/services/api';
import { AuthPage } from '../../src/components/Auth/AuthPage';
import { SSOPopup, normalizeSsoProvider } from '../../src/components/Auth/SSOPopup';
import { Toast } from '../../src/components/Common/Toast';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import {
  colLetterToIndex,
  evaluateArithmetic,
  evaluateCell,
  expandRange,
  exportToCSV,
} from '../../src/utils/tableFormula';
import {
  isSafeInlineUrl,
  isSafeMediaUrl as inlineIsSafeMediaUrl,
  removeInlineLinkSelection,
  renderInlineMarkdown,
  serializeDomToMarkdown,
} from '../../src/utils/inlineMarkdown';
import {
  THEME_GRADIENTS,
  cleanCardTitle,
  isSafeMediaUrl as cardIsSafeMediaUrl,
  resolveCardBackground,
} from '../../src/utils/cardDocHelper';
import { parseMarkdownToBlocks } from '../../src/utils/markdownParser';
import { detectDocumentSecrets } from '../../src/utils/secretDetector';
import { buildTextBundleZip } from '../../src/utils/docExport';
import { buildSearchRegex, MAX_SEARCH_REGEX_LENGTH } from '../../src/utils/docFindHighlight';
import { upsertLocalConversation } from '../../src/services/aiConversations';
import { createMockBlock, createMockDocument, waitNextTick } from '../test_helpers';

describe('Security Audit P0~P2 Regression Suite (fix-fe-auth-security-utils)', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    clearAuthSession();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete (window as any).google;
  });

  describe('1. [H-S13][Low] 登出／切換帳號敏感快取徹底隔離與 auth.ts JSON 容錯', () => {
    it('毀損的 nraft_user JSON 不會導致解析崩潰，並自動移除損壞鍵回傳 null', () => {
      localStorage.setItem('nraft_user', '{broken-json');
      expect(readStoredUser()).toBeNull();
      expect(localStorage.getItem('nraft_user')).toBeNull();

      localStorage.setItem('nraft_user', JSON.stringify(['not-an-object']));
      expect(readStoredUser()).toBeNull();
      expect(localStorage.getItem('nraft_user')).toBeNull();
    });

    it('clearAuthSession 與 purgeSensitiveLocalState 徹底清除敏感 localStorage、AI 設定與 LocalDocStore 記憶體快取', async () => {
      // 模擬無 IndexedDB 環境以驗證 memDocs 同步清空
      const origIndexedDB = (globalThis as any).indexedDB;
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      try {
        setAuthSession('tok-a', { id: 'u-a', email: 'alice@example.com', workspaces: ['ws-a'] }, 'ws-a');
        saveAiCustomConfig({
          aiProvider: 'openrouter',
          aiKey: 'sk-or-v1-secretkey1234567890abcdef',
          aiModel: 'openai/gpt-4o-mini',
        });
        aiAvailableModels.value = [{ id: 'openai/gpt-4o-mini', name: 'GPT-4o mini' } as any];
        customWorkspaceTags.value = ['機密專案'];
        starredDocsMap.value = { 'doc-secret': true };

        localStorage.setItem('nraft_recent_google_accounts', JSON.stringify([{ email: 'alice@example.com' }]));
        localStorage.setItem('nraft_starred_docs', JSON.stringify({ 'doc-secret': true }));
        localStorage.setItem('nraft_workspace_tags', JSON.stringify(['機密專案']));
        localStorage.setItem('nraft_ai_conversations_v1:ws-a', '[{"id":"c1"}]');
        localStorage.setItem('nraft_ai_conv_pending_v1:ws-a', '["c1"]');
        localStorage.setItem('nraft_installed_plugins_ws-a', '{"focus-pomodoro":{"enabled":true}}');
        localStorage.setItem('nraft_custom_plugins_ws-a', '[{"id":"custom-foo"}]');
        localStorage.setItem('nraft_theme', 'dark'); // 非敏感外觀偏好應保留

        await LocalDocStore.putDoc(createMockDocument({ id: 'doc-mem-1', title: 'Alice 私密筆記' }));
        expect(await LocalDocStore.getDoc('doc-mem-1')).not.toBeNull();

        clearAuthSession();

        expect(localStorage.getItem('nraft_ai_config')).toBeNull();
        expect(localStorage.getItem('nraft_recent_google_accounts')).toBeNull();
        expect(localStorage.getItem('nraft_starred_docs')).toBeNull();
        expect(localStorage.getItem('nraft_workspace_tags')).toBeNull();
        expect(localStorage.getItem('nraft_ai_conversations_v1:ws-a')).toBeNull();
        expect(localStorage.getItem('nraft_ai_conv_pending_v1:ws-a')).toBeNull();
        expect(localStorage.getItem('nraft_installed_plugins_ws-a')).toBeNull();
        expect(localStorage.getItem('nraft_custom_plugins_ws-a')).toBeNull();
        expect(localStorage.getItem('nraft_theme')).toBe('dark');

        expect(aiCustomConfig.value.aiKey).toBe('');
        expect(aiAvailableModels.value).toEqual([]);
        expect(customWorkspaceTags.value).toEqual([]);
        expect(await LocalDocStore.getDoc('doc-mem-1')).toBeNull();
      } finally {
        Object.defineProperty(globalThis, 'indexedDB', {
          configurable: true,
          writable: true,
          value: origIndexedDB,
        });
      }
    });

    it('setAuthSession 切換不同帳號時自動清除前帳號之 AI Key 與本地快取；同帳號切換工作區則保留 AI Key', async () => {
      const clearAllSpy = vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
      setAuthSession('tok-a', { id: 'u-a', email: 'alice@example.com', workspaces: ['ws-a1', 'ws-a2'] }, 'ws-a1');
      saveAiCustomConfig({ aiProvider: 'openai', aiKey: 'sk-alice-1234567890abcdef1234' });
      localStorage.setItem('nraft_ai_conversations_v1:ws-a1', '[{"id":"conv-alice"}]');
      clearAllSpy.mockClear();

      // 同帳號切換工作區：不應清空使用者的 AI Key
      setAuthSession('tok-a2', { id: 'u-a', email: 'alice@example.com', workspaces: ['ws-a1', 'ws-a2'] }, 'ws-a2');
      expect(aiCustomConfig.value.aiKey).toBe('sk-alice-1234567890abcdef1234');
      expect(localStorage.getItem('nraft_ai_config')).not.toBeNull();

      // 切換不同帳號：必須徹底清空敏感快取與離線文件快取
      setAuthSession('tok-b', { id: 'u-b', email: 'bob@example.com', workspaces: ['ws-b'] }, 'ws-b');
      expect(aiCustomConfig.value.aiKey).toBe('');
      expect(localStorage.getItem('nraft_ai_config')).toBeNull();
      expect(localStorage.getItem('nraft_ai_conversations_v1:ws-a1')).toBeNull();
      expect(clearAllSpy).toHaveBeenCalled();
      expect(currentUser.value?.email).toBe('bob@example.com');
      expect(currentWorkspaceId.value).toBe('ws-b');

      // 額外確認 purgeSensitiveLocalState 可單獨重入無誤
      purgeSensitiveLocalState();
      expect(aiAvailableModels.value).toEqual([]);
    });
  });

  describe('2. [H-S10] AuthPage postMessage Nonce/Source 驗證與 SSOPopup 安全加固', () => {
    it('AuthPage 拒絕未帶 nonce、錯誤 nonce、錯誤來源或非法欄位之 SSO_SUCCESS，且不讀取 localStorage nraft_google_client_id', async () => {
      localStorage.setItem('nraft_google_client_id', 'evil-client-id-override');
      const initMock = vi.fn();
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');
      (window as any).google = {
        accounts: {
          id: { initialize: initMock, prompt: vi.fn() },
        },
      };

      const fakePopup = { closed: false } as unknown as Window;
      let openedUrl = '';
      vi.spyOn(window, 'open').mockImplementation((url) => {
        openedUrl = String(url || '');
        return fakePopup;
      });

      render(h(AuthPage, {}), container);
      await waitNextTick();

      // 即使 localStorage 有 nraft_google_client_id，也不得用以初始化 Google Identity Services
      expect(initMock).not.toHaveBeenCalled();

      // 1. 未開啟彈窗時直接偽造同源 SSO_SUCCESS 必須被拒
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'SSO_SUCCESS',
            token: 'forged-jwt',
            user: { id: 'u1', email: 'attacker@evil.com' },
            workspaceId: 'ws-1',
          },
        })
      );
      await waitNextTick();
      expect(token.value).toBeNull();

      // 2. 點擊 Google 登入按鈕開啟輔助彈窗，驗證 URL 帶有 32-hex nonce
      const ssoBtn = container.querySelector('.nui-auth-sso-btn') as HTMLButtonElement;
      ssoBtn.click();
      await waitNextTick();

      const parsedUrl = new URL(openedUrl, window.location.origin);
      const nonce = parsedUrl.searchParams.get('nonce') || '';
      expect(nonce).toMatch(/^[0-9a-f]{32}$/);

      // 3. 錯誤 nonce 被拒
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakePopup,
          data: {
            type: 'SSO_SUCCESS',
            nonce: '0'.repeat(32),
            token: 'forged-jwt',
            user: { id: 'u1', email: 'attacker@evil.com' },
            workspaceId: 'ws-1',
          },
        })
      );
      expect(token.value).toBeNull();

      // 4. 錯誤 source（非開啟的 popup）被拒
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: 'SSO_SUCCESS',
            nonce,
            token: 'forged-jwt',
            user: { id: 'u1', email: 'attacker@evil.com' },
            workspaceId: 'ws-1',
          },
        })
      );
      expect(token.value).toBeNull();

      // 5. 跨來源 origin 被拒
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example',
          source: fakePopup,
          data: {
            type: 'SSO_SUCCESS',
            nonce,
            token: 'forged-jwt',
            user: { id: 'u1', email: 'attacker@evil.com' },
            workspaceId: 'ws-1',
          },
        })
      );
      expect(token.value).toBeNull();

      // 6. 欄位不合法（空 email）被拒
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakePopup,
          data: {
            type: 'SSO_SUCCESS',
            nonce,
            token: 'jwt-valid',
            user: { id: 'u1', email: '' },
            workspaceId: 'ws-1',
          },
        })
      );
      expect(token.value).toBeNull();

      // 7. 完整合規訊息才放行，並立刻作廢 nonce 防重放
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakePopup,
          data: {
            type: 'SSO_SUCCESS',
            nonce,
            token: 'real-jwt-123',
            user: { id: 'u-ok', email: 'ok@example.com' },
            workspaceId: 'ws-ok',
          },
        })
      );
      expect(token.value).toBe('real-jwt-123');

      // 8. 重放同一個 nonce 與來源必須失效
      clearAuthSession();
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakePopup,
          data: {
            type: 'SSO_SUCCESS',
            nonce,
            token: 'replayed-jwt',
            user: { id: 'u-ok', email: 'ok@example.com' },
            workspaceId: 'ws-ok',
          },
        })
      );
      expect(token.value).toBeNull();
    });

    it('SSOPopup 套用 provider 白名單、移除偽造 Google 網址列與免憑證 ssoLogin，並於 postMessage 帶回 nonce', async () => {
      expect(normalizeSsoProvider('google')).toBe('google');
      expect(normalizeSsoProvider('APPLE')).toBe('apple');
      expect(normalizeSsoProvider('microsoft')).toBe('microsoft');
      expect(normalizeSsoProvider('evil-provider')).toBe('google');

      const origSearch = window.location.search;
      window.history.replaceState(null, '', '/auth/sso/popup?provider=evil&nonce=abcdef0123456789abcdef0123456789');
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');

      const ssoLoginSpy = vi.spyOn(ApiService, 'ssoLogin');
      const postMessageMock = vi.fn();
      const closeMock = vi.fn();
      Object.defineProperty(window, 'opener', {
        configurable: true,
        value: { closed: false, postMessage: postMessageMock },
      });
      vi.stubGlobal('close', closeMock);

      try {
        render(h(SSOPopup, {}), container);
        await waitNextTick();

        // 不可含偽造 Google 網址列與假鎖頭文案
        expect(container.textContent).not.toContain('accounts.google.com');
        expect(container.querySelector('.g-window-addressbar')).toBeNull();
        expect(container.querySelector('[data-testid="sso-popup-guide"]')?.getAttribute('data-provider')).toBe('google');
        expect(container.textContent).toContain('尚未啟用');

        const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
        emailInput.value = 'user@nraft.do';
        emailInput.dispatchEvent(new Event('input', { bubbles: true }));
        await waitNextTick();

        const form = container.querySelector('form') as HTMLFormElement;
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await waitNextTick();

        // 絕不呼叫無憑證 ssoLogin，且正確帶回 nonce 導回主登入頁密碼登入
        expect(ssoLoginSpy).not.toHaveBeenCalled();
        expect(postMessageMock).toHaveBeenCalledWith(
          {
            type: 'SSO_USE_PASSWORD',
            provider: 'google',
            email: 'user@nraft.do',
            nonce: 'abcdef0123456789abcdef0123456789',
          },
          window.location.origin
        );
        expect(closeMock).toHaveBeenCalled();
      } finally {
        window.history.replaceState(null, '', origSearch || '/');
      }
    });
  });

  describe('3. [H-S14] tableFormula 範圍夾制、Memoization 防 DoS、括號深度上限與 CSV 公式注入中和', () => {
    it('colLetterToIndex 拒絕超過 3 字母的欄位名，expandRange 支援尺寸夾制並強制 10,000 格上限', () => {
      expect(colLetterToIndex('XFD')).toBe(16383);
      expect(colLetterToIndex('AAAA')).toBe(-1);
      expect(colLetterToIndex('')).toBe(-1);

      // 依表尺寸夾制
      const clamped = expandRange('A1:Z1000', 3, 2);
      expect(clamped).toHaveLength(6);

      // 未提供尺寸且超過 10,000 格直接回空陣列防 DoS
      expect(expandRange('A1:Z1000')).toEqual([]);
      // 即便有表尺寸，夾制後仍超過 10,000 格也回空陣列
      expect(expandRange('A1:DZ200', 200, 200)).toEqual([]);

      // 超過 3 字母的無效引用於求值時回傳 #REF!
      expect(evaluateCell('=SUM(AAAA1:A2)', [['10']])).toBe('#REF!');
    });

    it('evaluateCell 透過表級 memo 瞬間解出 30 層鑽石依賴（防指數 DoS），且超步數預算回 #ERR!', () => {
      const diamondGrid: string[][] = [['1']];
      for (let i = 1; i <= 30; i++) {
        diamondGrid.push([`=A${i}+A${i}`]);
      }
      const startMs = Date.now();
      const result = evaluateCell(diamondGrid[30][0], diamondGrid, new Set(['30,0']));
      const elapsedMs = Date.now() - startMs;

      expect(result).toBe(String(2 ** 30));
      expect(elapsedMs).toBeLessThan(500);

      // 自訂超小步數預算時立刻中止回 #ERR!
      const budgetResult = evaluateCell(
        diamondGrid[10][0],
        diamondGrid,
        new Set(['10,0']),
        new Map(),
        { steps: 0, maxSteps: 5 }
      );
      expect(budgetResult).toBe('#ERR!');
    });

    it('evaluateArithmetic 限制最大括號遞迴深度 (64) 防堆疊溢位', () => {
      const safeNested = '('.repeat(30) + '42' + ')'.repeat(30);
      expect(evaluateArithmetic(safeNested)).toBe(42);

      const deepNested = '('.repeat(120) + '1' + ')'.repeat(120);
      expect(Number.isNaN(evaluateArithmetic(deepNested))).toBe(true);
      expect(evaluateCell(`=${deepNested}`, [[]])).toBe('#ERR');
    });

    it('exportToCSV 中和 Excel/CSV 公式注入字元，同時保留合法純負數', () => {
      const csv = exportToCSV(
        ['=HYPERLINK("http://evil.com","Click")', '數值', '備註'],
        [
          ['+SUM(1,2)', '-42.5', '@CMD|calc'],
          ['-2+3', '100', '\t=1+1'],
        ]
      );

      expect(csv).toContain('"\'=HYPERLINK(""http://evil.com"",""Click"")"');
      expect(csv).toContain('"\'+SUM(1,2)"');
      expect(csv).toContain('"\'@CMD|calc"');
      expect(csv).toContain('"\'-2+3"');
      expect(csv).toContain('"\'\t=1+1"');
      // 純負數獲得豁免不被加上單引號
      expect(csv).toContain(',-42.5,');
    });
  });

  describe('4. [M-11] plugins.ts 自訂外掛 ID/Webhook/Template/Secret 與 Obsidian YAML 安全', () => {
    beforeEach(() => {
      resetPluginsStateForTest();
      vi.spyOn(ApiService, 'saveWorkspacePlugins').mockResolvedValue({
        installedPlugins: {},
        customPlugins: [],
      });
    });

    it('拒絕覆寫內建插件 ID、原型保留鍵與非法 ID 格式，並嚴格驗證 https Webhook URL', () => {
      expect(() =>
        addOrUpdateCustomPlugin({ id: 'word-count-reading-time', name: '劫持內建' })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({ id: '__proto__', name: '原型污染' })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({ id: 'constructor', name: '原型污染2' })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({ id: 'prototype', name: '原型污染3' })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({ id: 'not-custom-prefix', name: '不合規前綴' })
      ).toThrow();

      // 不安全 webhookUrl 均須拒絕
      expect(() =>
        addOrUpdateCustomPlugin({
          id: 'custom-bad-http',
          name: 'HTTP Webhook',
          webhookUrl: 'http://hooks.example.com/insecure',
        })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({
          id: 'custom-bad-cred',
          name: 'Credential Webhook',
          webhookUrl: 'https://user:pass@hooks.example.com/hook',
        })
      ).toThrow();
      expect(() =>
        addOrUpdateCustomPlugin({
          id: 'custom-bad-ctrl',
          name: 'Ctrl Webhook',
          webhookUrl: 'https://hooks.example.com/\r\nevil',
        })
      ).toThrow();
    });

    it('exportCustomPluginToJSON 預設剝離 webhookSecret，且 templateBlocks 限制 50 筆、過濾惡意圖片與危險 meta 欄位', () => {
      const manyBlocks: any[] = [
        { type: 'image', content: 'javascript:alert(1)' },
        { type: 'image', content: 'data:image/svg+xml;base64,PHN2Zz4=' },
        { type: 'image', content: 'https://cdn.example.com/ok.png', meta: { alt: '合法圖' } },
        {
          type: 'card',
          content: '卡片',
          meta: {
            cardTitle: '安全標題',
            backgroundValue: 'url(javascript:alert(1))',
            fileData: 'data:text/html;base64,xxx',
            subDocId: 'victim-doc-id',
            ['__proto__']: { polluted: true },
          },
        },
      ];
      for (let i = 0; i < 70; i++) {
        manyBlocks.push({ type: 'paragraph', content: `段落 ${i}` });
      }

      const manifest = importCustomPluginFromJSON(
        JSON.stringify({
          id: 'custom-safe-check',
          name: '安全外掛檢查',
          webhookUrl: 'https://hooks.example.com/secure',
          webhookSecret: 'super-secret-webhook-key-999',
          templateBlocks: manyBlocks,
        })
      );

      expect(manifest.templateBlocks?.length).toBe(50);
      expect(manifest.templateBlocks?.some((b) => b.content.includes('javascript:'))).toBe(false);
      expect(manifest.templateBlocks?.some((b) => b.content.includes('svg+xml'))).toBe(false);
      expect(manifest.templateBlocks?.[0]).toEqual({
        type: 'image',
        content: 'https://cdn.example.com/ok.png',
        meta: { alt: '合法圖' },
      });
      const cardMeta = manifest.templateBlocks?.[1]?.meta as Record<string, any>;
      expect(cardMeta?.cardTitle).toBe('安全標題');
      expect(cardMeta?.backgroundValue).toBeUndefined();
      expect(cardMeta?.fileData).toBeUndefined();
      expect(cardMeta?.subDocId).toBeUndefined();

      // 匯出 JSON 必須剝離 webhookSecret
      const exported = JSON.parse(exportCustomPluginToJSON('custom-safe-check'));
      expect(exported.webhookSecret).toBe('');
      expect(exported.webhookUrl).toBe('https://hooks.example.com/secure');
    });

    it('formatDocumentAsObsidianMarkdown 對 title / id / tags 移除換行控制字元並安全 YAML 轉義', () => {
      const evilDoc = createMockDocument({
        id: 'doc-1\nadmin: true',
        title: '正常標題"\n---\nevil: injected',
        tags: ['valid-tag', 'bad\ntag: injected'],
        blocks: [createMockBlock({ content: '內容段落' })],
      });
      const md = formatDocumentAsObsidianMarkdown(evilDoc, true);
      const fmMatch = md.match(/^---\n([\s\S]*?)\n---\n/);
      const frontmatter = fmMatch ? fmMatch[1] : '';

      expect(frontmatter).not.toContain('\nevil: injected');
      expect(frontmatter).not.toContain('\nadmin: true');
      expect(frontmatter).not.toContain('\ntag: injected');
      expect(frontmatter).toContain('title: "正常標題\\" --- evil: injected"');
    });
  });

  describe('5. [M-12] secretDetector 補齊表格、看板、連結與卡片 meta 掃描', () => {
    it('可偵測 tableHeaders / tableRows / kanbanColumns / url / linkDescription / cardTitle / cardExcerpt 的敏感憑證', () => {
      const key1 = 'sk-or-v1-11112222333344445555666677778888';
      const key2 = 'sk-proj-aaaabbbbccccddddeeeeffff11112222';
      const key3 = 'ghp_1234567890abcdefghij1234567890';
      const key4 = 'AKIAIOSFODNN7EXAMPLE';
      const key5 = 'AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe';
      const key6 = 'xoxb-123456789012-1234567890123';

      const doc = createMockDocument({
        title: '多型態區塊機密測試',
        blocks: [
          createMockBlock({
            id: 'b-tbl',
            type: 'table',
            content: '',
            meta: {
              tableHeaders: ['欄位', `Authorization: Bearer SecretHeaderToken123456`],
              tableRows: [['row', key1]],
            },
          }),
          createMockBlock({
            id: 'b-kanban',
            type: 'kanban',
            content: '',
            meta: {
              kanbanColumns: [
                {
                  id: 'col-1',
                  title: `待辦 ${key2}`,
                  cards: [
                    { id: 'c1', title: `卡標題 ${key3}`, description: `卡說明 ${key4}` },
                  ],
                },
              ],
            },
          }),
          createMockBlock({
            id: 'b-link',
            type: 'link',
            content: '',
            meta: {
              url: `https://example.com/?key=${key5}`,
              linkDescription: `export API_KEY="${key6}"`,
            },
          }),
          createMockBlock({
            id: 'b-card',
            type: 'card',
            content: '',
            meta: {
              cardTitle: '卡片標題',
              cardExcerpt: '-----BEGIN RSA PRIVATE KEY-----',
            },
          }),
        ],
      });

      const findings = detectDocumentSecrets(doc);
      const hitBlockIndices = new Set(findings.map((f) => f.blockIndex));
      expect(hitBlockIndices.has(0)).toBe(true); // tableHeaders + tableRows
      expect(hitBlockIndices.has(1)).toBe(true); // kanbanColumns
      expect(hitBlockIndices.has(2)).toBe(true); // link url / linkDescription
      expect(hitBlockIndices.has(3)).toBe(true); // cardExcerpt
      for (const f of findings) {
        expect(f.maskedSnippet).not.toContain('11112222333344445555666677778888');
        expect(f.maskedSnippet).not.toContain('SecretHeaderToken123456');
      }
    });
  });

  describe('6. [M-13] inlineMarkdown 佔位符防逃逸與連結二次驗證', () => {
    it('renderInlineMarkdown 清除 NUL 佔位符偽造，並杜絕佔位符於 HTML 雙引號屬性內展開導致屬性逃逸', () => {
      // NUL 偽造佔位符不得被當成佔位符展開
      const nulOut = renderInlineMarkdown('`code` 與 \u0000PH_0\u0000');
      expect(nulOut).not.toContain('\u0000');
      expect(nulOut.match(/<code class="nraft-inline-code">/g)?.length).toBe(1);

      // 行內代碼嵌在 @[...](docId) / [[...|docId]] / date / member / latex 屬性內不得展開出裸標籤或未轉義引號
      const mentionOut = renderInlineMarkdown('@[測試 `x` 標題](doc-1)');
      expect(mentionOut).toContain('data-doc-title="測試 `x` 標題"');
      expect(mentionOut).not.toContain('data-doc-title="測試 <code');

      const wikiOut = renderInlineMarkdown('[[規格 `y` 文件|doc-2]]');
      expect(wikiOut).toContain('data-doc-title="規格 `y` 文件"');
      expect(wikiOut).not.toContain('<code');

      const dateOut = renderInlineMarkdown('@{date:2026-12-10|`今天`}');
      expect(dateOut).toContain('data-date-label="`今天`"');
      expect(dateOut).not.toContain('<code');

      const memberOut = renderInlineMarkdown('@{member:u-1|`Alice`}');
      expect(memberOut).toContain('data-member-label="`Alice`"');
      expect(memberOut).not.toContain('<code');

      const texOut = renderInlineMarkdown('$a + `b`$');
      expect(texOut).toContain('data-latex="a + `b`"');
      expect(texOut).not.toContain('<code');
    });

    it('serializeDomToMarkdown 與 removeInlineLinkSelection 攔截惡意 href 連結', () => {
      const div = document.createElement('div');
      div.innerHTML = '<a class="nraft-inline-link" href="javascript:alert(1)">惡意點擊</a> 與 <a href="https://nraft.do">安全連結</a>';
      expect(serializeDomToMarkdown(div)).toBe('惡意點擊 與 [安全連結](https://nraft.do)');

      // removeInlineLinkSelection 拆解帶惡意 href 的 <a> 時絕不再重建不安全 <a>
      const host = document.createElement('div');
      host.setAttribute('contenteditable', 'true');
      host.innerHTML = '<a class="nraft-inline-link" href="javascript:alert(1)">前段中段後段</a>';
      container.appendChild(host);
      const textNode = host.querySelector('a')!.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 2);
      range.setEnd(textNode, 4);

      removeInlineLinkSelection(range);
      expect(host.querySelectorAll('a').length).toBe(0);
      expect(host.textContent).toBe('前段中段後段');
    });
  });

  describe('7. [M-14][Low] URL 消毒統一、TextBundle 禁 SVG、cleanCardTitle、元件安全與正則上限', () => {
    it('cardDocHelper 統一 re-export inlineMarkdown.isSafeMediaUrl，且 resolveCardBackground 防禦 CSS 注入', () => {
      expect(cardIsSafeMediaUrl).toBe(inlineIsSafeMediaUrl);
      expect(cardIsSafeMediaUrl('//evil.com/x.png')).toBe(false);
      expect(cardIsSafeMediaUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
      expect(cardIsSafeMediaUrl('https://cdn.example.com/a.png')).toBe(true);

      expect(resolveCardBackground({ backgroundValue: '#10b981' })).toBe('#10b981');
      expect(resolveCardBackground({ backgroundValue: 'rgb(16, 185, 129)' })).toBe('rgb(16, 185, 129)');
      expect(resolveCardBackground({ backgroundValue: 'hsl(160, 84%, 39%)' })).toBe('hsl(160, 84%, 39%)');
      expect(
        resolveCardBackground({
          backgroundValue: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
        })
      ).toBe('linear-gradient(135deg, #667eea 0%, #764ba2 100%)');

      // CSS 注入一律回退主題漸層
      expect(
        resolveCardBackground({
          cardTheme: 'ocean',
          backgroundValue: 'linear-gradient(red, blue), url(https://evil.com/leak)',
        })
      ).toBe(THEME_GRADIENTS.ocean);
      expect(
        resolveCardBackground({
          cardTheme: 'sunset',
          backgroundValue: 'expression(alert(1))',
        })
      ).toBe(THEME_GRADIENTS.sunset);
      expect(
        resolveCardBackground({
          cardTheme: 'forest',
          backgroundValue: '#fff; background-image: url(evil)',
        })
      ).toBe(THEME_GRADIENTS.forest);
    });

    it('cleanCardTitle 不誤傷年份與正常短疊字，同時保留歷史 IME 重複詞與長重複詞修復', () => {
      expect(cleanCardTitle('2020')).toBe('2020');
      expect(cleanCardTitle('1212')).toBe('1212');
      expect(cleanCardTitle('AA')).toBe('AA');
      expect(cleanCardTitle('媽媽')).toBe('媽媽');
      expect(cleanCardTitle('測試測試')).toBe('測試測試');
      expect(cleanCardTitle('20202020')).toBe('20202020');

      // 既有去重行為完整相容
      expect(cleanCardTitle('文檔文檔')).toBe('文檔');
      expect(cleanCardTitle('標題標題')).toBe('標題');
      expect(cleanCardTitle('測試文件測試文件')).toBe('測試文件');
    });

    it('markdownParser 攔截不安全圖片 URL，buildTextBundleZip 禁止打包 SVG Data URL', () => {
      const blocks = parseMarkdownToBlocks(
        [
          '![惡意協定](javascript:alert(1))',
          '![協議相對](//evil.com/p.png)',
          '![惡意SVG](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+)',
          '![合法圖](https://cdn.example.com/ok.png)',
        ].join('\n')
      );
      const imageBlocks = blocks.filter((b) => b.type === 'image');
      expect(imageBlocks).toHaveLength(1);
      expect(imageBlocks[0].content).toBe('https://cdn.example.com/ok.png');

      const docWithSvg = createMockDocument({
        title: 'TextBundle 安全測試',
        blocks: [
          createMockBlock({
            id: 'img-svg',
            type: 'image',
            content: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
          }),
          createMockBlock({
            id: 'img-png',
            type: 'image',
            content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          }),
        ],
      });
      const zipBytes = buildTextBundleZip(docWithSvg);
      const zipStr = new TextDecoder().decode(zipBytes);
      expect(zipStr).not.toContain('.svg');
      expect(zipStr).toContain('assets/image-1.png');
    });

    it('Toast、ShareExportModal 與 AIAssistant 對不安全連結／附圖 URL 進行嚴格消毒', async () => {
      // 1. Toast 拒絕 javascript: URL，放行 https:// 且帶 noopener noreferrer
      render(h(Toast, { message: { text: '提示', url: 'javascript:alert(1)' }, onClose: () => {} }), container);
      expect(container.querySelector('a')).toBeNull();

      render(h(Toast, { message: { text: '已公開', url: 'https://pub.nraft.do/x' }, onClose: () => {} }), container);
      const toastLink = container.querySelector('a.nraft-toast__url') as HTMLAnchorElement;
      expect(toastLink).not.toBeNull();
      expect(toastLink.getAttribute('rel')).toBe('noopener noreferrer');
      expect(isSafeInlineUrl(toastLink.getAttribute('href'))).toBe(true);

      // 2. ShareExportModal 對惡意 publicUrl 不輸出 <a href="javascript:...">
      vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
      const evilPubDoc = createMockDocument({
        id: 'doc-evil-pub',
        workspaceId: 'ws-1',
        isPublic: true,
        publicUrl: 'javascript:alert(document.domain)',
      });
      render(h(ShareExportModal, { document: evilPubDoc, onClose: () => {} }), container);
      await waitNextTick();
      expect(container.querySelector('a.public-url-link')).toBeNull();

      const safePubDoc = createMockDocument({
        id: 'doc-safe-pub',
        workspaceId: 'ws-1',
        isPublic: true,
        publicUrl: 'https://pub.nraft.do/safe.html',
      });
      render(h(ShareExportModal, { document: safePubDoc, onClose: () => {} }), container);
      await waitNextTick();
      const safePubLink = container.querySelector('a.public-url-link') as HTMLAnchorElement;
      expect(safePubLink).not.toBeNull();
      expect(safePubLink.getAttribute('rel')).toBe('noopener noreferrer');

      // 3. AIAssistant 過濾惡意 dataUrl 圖片，僅渲染合法圖片
      const wsId = currentWorkspaceId.value || 'default';
      upsertLocalConversation(wsId, 'local', {
        id: 'conv-sec-1',
        title: '圖片安全測試',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastOpenedAt: Date.now(),
        messages: [
          {
            id: 'm-1',
            role: 'user',
            content: '看看這些圖',
            timestamp: '10:00',
            images: [
              { id: 'img-bad', name: 'evil.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', mimeType: 'image/svg+xml', size: 10 },
              { id: 'img-bad2', name: 'js', dataUrl: 'javascript:alert(1)', mimeType: 'image/png', size: 10 },
              {
                id: 'img-ok',
                name: 'ok.png',
                dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
                mimeType: 'image/png',
                size: 10,
              },
            ],
          },
        ],
      });
      showAISidebar.value = true;
      render(h(AIAssistant, {}), container);
      await waitNextTick();

      const historyBtn = container.querySelector('[data-testid="ai-history-toggle-btn"]') as HTMLButtonElement;
      expect(historyBtn).not.toBeNull();
      historyBtn.click();
      await waitNextTick();

      const convItem = container.querySelector('[data-testid="ai-history-item-conv-sec-1"] .nraft-ai-history-item__main') as HTMLButtonElement;
      expect(convItem).not.toBeNull();
      convItem.click();
      await waitNextTick();

      const renderedImgs = Array.from(container.querySelectorAll('[data-testid="ai-msg-images"] img')) as HTMLImageElement[];
      expect(renderedImgs.length).toBe(1);
      expect(renderedImgs[0].getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    });

    it('docFindHighlight.buildSearchRegex 對超過 200 字元的正則回傳 null 防 ReDoS', () => {
      expect(MAX_SEARCH_REGEX_LENGTH).toBe(200);
      expect(buildSearchRegex('a'.repeat(200), 'regex', false, false)).not.toBeNull();
      expect(buildSearchRegex('a'.repeat(201), 'regex', false, false)).toBeNull();
      // 一般純文字搜尋不受正則長度限制影響
      expect(buildSearchRegex('a'.repeat(250), 'text', false, false)).not.toBeNull();
    });

    it('ApiService.getAuthConfig 可讀取後端公開 googleClientId 並於失敗時安全降級為空字串', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch' as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ code: 0, data: { googleClientId: 'runtime-client-id.apps.googleusercontent.com' } }),
      } as any);
      const okRes = await ApiService.getAuthConfig();
      expect(okRes.googleClientId).toBe('runtime-client-id.apps.googleusercontent.com');
      expect(fetchSpy).toHaveBeenCalledWith('/api/v1/auth/config', expect.objectContaining({ method: 'GET' }));

      fetchSpy.mockRejectedValueOnce(new Error('network error'));
      const failRes = await ApiService.getAuthConfig();
      expect(failRes.googleClientId).toBe('');
      fetchSpy.mockRestore();
    });
  });
});
