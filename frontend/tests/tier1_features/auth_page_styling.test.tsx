import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h, render } from 'preact';
import { AuthPage } from '../../src/components/Auth/AuthPage';
import { App } from '../../src/app';
import { token, clearAuthSession, setAuthSession, authNoticeMessage } from '../../src/state/auth';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { LocalDocStore } from '../../src/services/idb';
import { isSharedDocView, activeView } from '../../src/state/ui';
import { ApiService } from '../../src/services/api';
import { waitNextTick } from '../test_helpers';

describe('登入頁面副標題與切換按鈕高質感排版測試套件', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    render(null, container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  it('TC-AUTH-01: 登入頁副標題與切換按鈕自然流暢，採用 nui-auth-link 樣式，無醜陋灰色原生邊框', async () => {
    render(h(AuthPage, {}), container);
    await waitNextTick();

    // 1. 驗證大標題為「歡迎使用 Nraft」
    const titleEl = container.querySelector('.nui-auth-title');
    expect(titleEl?.textContent).toBe('歡迎使用 Nraft');

    // 2. 驗證副標題文案與按鈕
    const subtitleEl = container.querySelector('.nui-auth-subtitle');
    expect(subtitleEl).toBeTruthy();
    expect(subtitleEl?.textContent).toContain('請確認你的電子郵件以繼續，或 使用密碼登入');

    const toggleBtn = subtitleEl?.querySelector('button');
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn?.classList.contains('nui-auth-link')).toBe(true);
    expect(toggleBtn?.textContent?.trim()).toBe('使用密碼登入');

    // 3. 點擊「使用密碼登入」展開密碼欄位
    toggleBtn?.click();
    await waitNextTick();

    // 密碼輸入框應已展開
    const passwordInput = container.querySelector('input[type="password"]');
    expect(passwordInput).toBeTruthy();

    // 副標題應自然切換為「使用密碼登入你的帳號，或 註冊新帳號」
    expect(subtitleEl?.textContent).toContain('使用密碼登入你的帳號，或 註冊新帳號');

    // 4. 點擊「註冊新帳號」
    const registerBtn = subtitleEl?.querySelector('button');
    expect(registerBtn?.textContent?.trim()).toBe('註冊新帳號');
    registerBtn?.click();
    await waitNextTick();

    // 標題切換為「建立 Nraft 帳號」，副標題切換為「建立新帳號以開始使用，或 切換為登入」
    expect(titleEl?.textContent).toBe('建立 Nraft 帳號');
    expect(subtitleEl?.textContent).toContain('建立新帳號以開始使用，或 切換為登入');
  });

  it('TC-AUTH-02: 深邃星夜極光風視覺元素、標準 autocomplete 屬性與密碼顯示切換驗證', async () => {
    render(h(AuthPage, {}), container);
    await waitNextTick();

    // 1. 驗證深邃星夜極光背景與科技網格層存在
    expect(container.querySelector('.nui-auth-aurora')).toBeTruthy();
    expect(container.querySelector('.aurora-grid-overlay')).toBeTruthy();
    expect(container.querySelector('.nui-auth-kicker')).toBeTruthy();

    // 2. 驗證 Email 欄位 label 與 autocomplete="username" / spellcheck="false"
    const emailLabel = container.querySelector('label[for="auth-email"]');
    const emailInput = container.querySelector('input#auth-email') as HTMLInputElement;
    expect(emailLabel?.textContent).toContain('電子郵件');
    expect(emailInput).toBeTruthy();
    expect(emailInput.getAttribute('autocomplete')).toBe('username');
    expect(emailInput.getAttribute('spellcheck')).toBe('false');

    // 3. 展開密碼欄位，驗證登入模式 autocomplete="current-password" 與顯示/隱藏密碼切換
    const toggleBtn = container.querySelector('.nui-auth-subtitle button.nui-auth-link') as HTMLButtonElement;
    toggleBtn.click();
    await waitNextTick();

    const pwdLabel = container.querySelector('label[for="auth-password"]');
    const pwdInput = container.querySelector('input#auth-password') as HTMLInputElement;
    const pwdToggle = container.querySelector('button.nui-auth-password-toggle') as HTMLButtonElement;
    expect(pwdLabel?.textContent).toContain('密碼');
    expect(pwdInput.type).toBe('password');
    expect(pwdInput.getAttribute('autocomplete')).toBe('current-password');

    pwdToggle.click();
    await waitNextTick();
    expect(pwdInput.type).toBe('text');

    // 4. 切換至註冊模式，驗證 autocomplete="new-password"
    const modeSwitchBtn = container.querySelector('button.nui-auth-mode-switch-btn') as HTMLButtonElement;
    modeSwitchBtn.click();
    await waitNextTick();
    expect(pwdInput.getAttribute('autocomplete')).toBe('new-password');
  });

  it('TC-AUTH-03: 登出時若網址列殘留 #doc=xxx，必須同步清除 URL Hash 並直接回到登入頁，不得誤入公開分享文件頁', async () => {
    const getPublicDocSpy = vi.spyOn(ApiService, 'getPublicDoc').mockResolvedValue({
      document: {
        id: 'doc-da30639b',
        workspaceId: 'ws-1',
        folderId: '',
        title: '後台導入AI',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        blocks: [{ id: 'b-1', type: 'paragraph', content: '公開分享內容' }],
      },
      role: 'viewer',
    } as any);

    // 模擬使用者登入且正在瀏覽 #doc=doc-da30639b
    setAuthSession('test-jwt-token', { id: 'u-1', email: 'rebecca@nraft.do', workspaces: ['ws-1'] }, 'ws-1');
    currentDoc.value = {
      id: 'doc-da30639b',
      workspaceId: 'ws-1',
      folderId: '',
      title: '後台導入AI',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [],
    };
    activeView.value = 'editor';
    window.location.hash = '#doc=doc-da30639b';

    // 執行登出
    clearAuthSession();
    await waitNextTick();

    // 1. 驗證 URL Hash 已被清除且狀態重置
    expect(window.location.hash).toBe('');
    expect(token.value).toBeNull();
    expect(currentDoc.value).toBeNull();
    expect(isSharedDocView.value).toBe(false);

    // 2. 渲染 App 應立即顯示登入頁，且不會因殘留 Hash 去拉取公開分享文檔
    getPublicDocSpy.mockClear();
    render(h(App, {}), container);
    await waitNextTick();

    expect(container.querySelector('.nui-auth-page')).toBeTruthy();
    expect(getPublicDocSpy).not.toHaveBeenCalled();
    expect(currentDoc.value).toBeNull();
  });

  it('TC-AUTH-04: 過期 Token 收到伺服器 HTTP 401 時，應自動登出並引導回登入頁與顯示過期提示，絕不顯示空白工作區', async () => {
    const originalFetch = globalThis.fetch;
    try {
      setAuthSession(
        'expired-jwt-token',
        { id: 'usr-18c29024', email: 'y19931024@gmail.com', workspaces: ['ws-e3d16a16'] },
        'ws-e3d16a16'
      );

      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'Invalid or expired token' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      ) as any;

      render(h(App, {}), container);
      await waitNextTick();
      await new Promise((r) => setTimeout(r, 60));

      expect(token.value).toBeNull();
      expect(localStorage.getItem('nraft_token')).toBeNull();
      expect(authNoticeMessage.value).toContain('登入憑證已過期');

      const alertBanner = container.querySelector('.nui-auth-page .nui-auth-error-banner');
      expect(alertBanner).toBeTruthy();
      expect(alertBanner?.textContent).toContain('登入憑證已過期');

      // 重新登入成功後應自動清除過期提示
      setAuthSession(
        'fresh-jwt-token',
        { id: 'usr-18c29024', email: 'y19931024@gmail.com', workspaces: ['ws-e3d16a16'] },
        'ws-e3d16a16'
      );
      expect(authNoticeMessage.value).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
      clearAuthSession();
    }
  });

  it('TC-AUTH-05: 上游 AI 供應商 401 (X-AI-Upstream-Error) 不得誤登出；伺服器 500 異常不得清空本地 IndexedDB 快取', async () => {
    const originalFetch = globalThis.fetch;
    try {
      setAuthSession(
        'valid-jwt-token',
        { id: 'usr-18c29024', email: 'y19931024@gmail.com', workspaces: ['ws-e3d16a16'] },
        'ws-e3d16a16'
      );

      // 1. 預置本地離線快取筆記
      await LocalDocStore.putDoc({
        id: 'doc-offline-safe',
        workspaceId: 'ws-e3d16a16',
        folderId: '',
        title: '家庭手工日記',
        createdAt: 1,
        updatedAt: 2,
        blocks: [],
      } as any);

      // 2. 模擬 getMeta 回傳 500 錯誤 + AI 模型端點回傳上游 401 (OpenRouter Key 無效)
      globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes('/ai/models')) {
          return new Response(JSON.stringify({ error: 'Invalid OpenRouter key' }), {
            status: 401,
            headers: {
              'Content-Type': 'application/json',
              'X-AI-Upstream-Error': '1',
            },
          });
        }
        return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as any;

      await expect(
        ApiService.fetchAIModels('ws-e3d16a16', { provider: 'openrouter', apiKey: 'bad-key' })
      ).rejects.toThrow(/Invalid OpenRouter key/);

      // 使用者不應因外部 AI Key 錯誤而被登出
      expect(token.value).toBe('valid-jwt-token');

      render(h(App, {}), container);
      await waitNextTick();
      await new Promise((r) => setTimeout(r, 60));

      // 500 錯誤不得登出，且本地 IndexedDB 快取筆記必須保留完好
      expect(token.value).toBe('valid-jwt-token');
      const cached = await LocalDocStore.getDoc('doc-offline-safe');
      expect(cached).toBeTruthy();
      expect(cached?.title).toBe('家庭手工日記');
      expect(workspaceMeta.value).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
      clearAuthSession();
    }
  });
});
