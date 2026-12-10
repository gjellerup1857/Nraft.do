import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { effect } from '@preact/signals';
import { ApiService } from '../src/services/api';
import {
  token,
  currentUser,
  currentWorkspaceId,
  authNoticeMessage,
  setAuthSession,
  clearAuthSession,
} from '../src/state/auth';
import { AuthPage } from '../src/components/Auth/AuthPage';
import { SSOPopup } from '../src/components/Auth/SSOPopup';

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('M1 Auth & Google OAuth2 SSO recovery', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    localStorage.clear();
    clearAuthSession();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    delete (window as any).google;
  });

  it('ApiService.ssoLogin forwards oauthTokens (accessToken / credential / idToken) in JSON payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ code: 0, data: { token: 'jwt-1', user: { id: 'u1', email: 'a@b.com' }, workspaceId: 'ws-1' } }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await ApiService.ssoLogin('google', 'a@b.com', 'Alice', 'https://img/a.png', {
      accessToken: 'ya29.mock-access-token',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/auth/sso');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      provider: 'google',
      email: 'a@b.com',
      displayName: 'Alice',
      avatarUrl: 'https://img/a.png',
      accessToken: 'ya29.mock-access-token',
    });
  });

  it('setAuthSession persists localStorage before notifying token signal subscribers', () => {
    let observedStorageTokenInsideEffect: string | null = null;
    const dispose = effect(() => {
      if (token.value) {
        observedStorageTokenInsideEffect = localStorage.getItem('nraft_token');
      }
    });

    setAuthSession('fresh-jwt-token', { id: 'usr-1', email: 'test@example.com' } as any, 'ws-1');
    dispose();

    expect(observedStorageTokenInsideEffect).toBe('fresh-jwt-token');
    expect(localStorage.getItem('nraft_ws')).toBe('ws-1');
    expect(currentWorkspaceId.value).toBe('ws-1');
    expect(currentUser.value?.email).toBe('test@example.com');
    expect(authNoticeMessage.value).toBeNull();
  });

  it('AuthPage Google OAuth2 initTokenClient sends accessToken to ssoLogin and surfaces backend res.error on failure', async () => {
    authNoticeMessage.value = '登入憑證已過期或已失效，請重新登入以存取您的筆記';

    let capturedCallback: ((resp: any) => Promise<void>) | null = null;
    (window as any).google = {
      accounts: {
        oauth2: {
          initTokenClient: vi.fn((cfg: any) => {
            capturedCallback = cfg.callback;
            return {
              requestAccessToken: vi.fn(async () => {
                if (capturedCallback) {
                  await capturedCallback({ access_token: 'ya29.real-token' });
                }
              }),
            };
          }),
        },
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('googleapis.com/oauth2/v3/userinfo')) {
        return {
          ok: true,
          json: async () => ({
            email: 'oauth-user@example.com',
            name: 'OAuth User',
            picture: 'https://example.com/p.png',
          }),
        } as Response;
      }
      if (url === '/api/v1/auth/sso') {
        return {
          ok: false,
          status: 401,
          json: async () => ({ error: 'Google 認證失敗: Token 受眾不符' }),
        } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(h(AuthPage, {}), container);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('登入憑證已過期或已失效');

    const ssoBtn = container.querySelector('.nui-auth-sso-btn') as HTMLButtonElement;
    ssoBtn.click();
    await flushPromises();
    await flushPromises();

    const ssoCall = fetchMock.mock.calls.find(([u]) => String(u) === '/api/v1/auth/sso');
    expect(ssoCall).toBeTruthy();
    expect(JSON.parse((ssoCall![1] as RequestInit).body as string).accessToken).toBe('ya29.real-token');

    const alertText = container.querySelector('[role="alert"]')?.textContent || '';
    expect(alertText).toBe('Google 認證失敗: Token 受眾不符');
  });

  it('AuthPage clears stale authNoticeMessage when user expands password login or switches modes', async () => {
    authNoticeMessage.value = '登入憑證已過期或已失效，請重新登入以存取您的筆記';
    render(h(AuthPage, {}), container);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('登入憑證已過期或已失效');

    const usePwBtn = container.querySelector('.nui-auth-link') as HTMLButtonElement;
    usePwBtn.click();
    await flushPromises();

    expect(authNoticeMessage.value).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('SSOPopup blocks unverified SSO login without OAuth token and sends SSO_USE_PASSWORD to opener when switching to password login', async () => {
    const postMessageMock = vi.fn();
    const closeMock = vi.fn();
    Object.defineProperty(window, 'opener', {
      configurable: true,
      value: { closed: false, postMessage: postMessageMock },
    });
    vi.stubGlobal('close', closeMock);

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(h(SSOPopup, {}), container);
    const emailInput = container.querySelector('input[type="email"]') as HTMLInputElement;
    emailInput.value = 'existing@example.com';
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();

    // [H-S10] 安全規格：輔助彈窗不顯示假冒 Google 網址列，也不允許免 OAuth 憑證直呼 /api/v1/auth/sso
    expect(container.textContent).not.toContain('accounts.google.com/v3/signin');
    const errBanner = container.querySelector('.g-error-notice');
    expect(errBanner).toBeTruthy();

    const switchBtn = container.querySelector('[data-testid="sso-switch-password-btn"]') as HTMLButtonElement;
    expect(switchBtn).toBeTruthy();
    const form = container.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(postMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'SSO_USE_PASSWORD', email: 'existing@example.com' }),
      window.location.origin
    );
    expect(closeMock).toHaveBeenCalled();
  });
});
