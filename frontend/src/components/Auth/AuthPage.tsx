import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { ApiService } from '../../services/api';
import { authNoticeMessage, setAuthSession } from '../../state/auth';
import { GeminiSparkleIcon, CheckIcon } from '../Common/LineIcons';

declare global {
  interface ImportMeta {
    readonly env?: {
      readonly VITE_GOOGLE_CLIENT_ID?: string;
      [key: string]: any;
    };
  }
}

type SSOProvider = 'google' | 'apple' | 'microsoft';

function getGoogleClientId(): string {
  return String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();
}

function generateSsoNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function AuthPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [showPasswordField, setShowPasswordField] = useState(false);
  const [showPasswordText, setShowPasswordText] = useState(false);
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(false);
  const popupWindowRef = useRef<Window | null>(null);
  const ssoNonceRef = useRef<string | null>(null);
  const googleClientIdRef = useRef<string>(getGoogleClientId());
  const authConfigPromiseRef = useRef<Promise<string> | null>(null);
  const oneTapInitializedRef = useRef<boolean>(false);

  const ensureRuntimeGoogleClientId = async (): Promise<string> => {
    if (googleClientIdRef.current) {
      return googleClientIdRef.current;
    }
    if (!authConfigPromiseRef.current) {
      authConfigPromiseRef.current = ApiService.getAuthConfig()
        .then((cfg) => {
          const resolved = String(cfg?.googleClientId || '').trim();
          if (resolved) {
            googleClientIdRef.current = resolved;
          }
          return resolved;
        })
        .catch(() => '');
    }
    return authConfigPromiseRef.current;
  };

  // 初始化監聽來自 SSO 彈窗的回傳事件與 Google One Tap
  useEffect(() => {
    const handleAuthMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupWindowRef.current && event.source !== popupWindowRef.current) return;
      const expectedNonce = ssoNonceRef.current;
      if (
        !expectedNonce ||
        typeof event.data?.nonce !== 'string' ||
        event.data.nonce !== expectedNonce
      ) {
        return;
      }

      if (event.data?.type === 'SSO_SUCCESS') {
        const { token, user, workspaceId } = event.data;
        if (
          typeof token !== 'string' ||
          token.length === 0 ||
          !user ||
          typeof user !== 'object' ||
          typeof user.email !== 'string' ||
          user.email.trim().length === 0 ||
          typeof workspaceId !== 'string' ||
          workspaceId.length === 0
        ) {
          return;
        }
        ssoNonceRef.current = null;
        popupWindowRef.current = null;
        setAuthSession(token, user, workspaceId);
      } else if (event.data?.type === 'SSO_USE_PASSWORD') {
        ssoNonceRef.current = null;
        popupWindowRef.current = null;
        if (typeof event.data.email === 'string' && event.data.email.trim()) {
          setEmail(event.data.email.trim());
        }
        setShowPasswordField(true);
        setIsRegisterMode(false);
        setAuthError('');
        authNoticeMessage.value = null;
      }
    };

    window.addEventListener('message', handleAuthMessage);

    // 初始化 Google Identity Services (One Tap 輕量提示；優先使用建置期環境變數，否則自動向後端取得執行期公開 GOOGLE_CLIENT_ID)
    let cancelled = false;
    const initOneTapWithClientId = (clientId: string) => {
      if (cancelled || !clientId || oneTapInitializedRef.current) return;
      const google = (window as any).google;
      if (google?.accounts?.id) {
        try {
          oneTapInitializedRef.current = true;
          google.accounts.id.initialize({
            client_id: clientId,
            auto_select: false,
            cancel_on_tap_outside: true,
            callback: async (response: any) => {
              if (response?.credential) {
                setLoading(true);
                setAuthError('');
                authNoticeMessage.value = null;
                try {
                  const res = await ApiService.googleLogin(response.credential);
                  if (res.code === 0 && res.data) {
                    setAuthSession(res.data.token, res.data.user, res.data.workspaceId);
                  } else {
                    setAuthError(res.error || 'Google 憑證驗證失敗');
                  }
                } catch (err: any) {
                  setAuthError(err.message || '連線 Google 驗證失敗');
                } finally {
                  setLoading(false);
                }
              }
            },
          });
          google.accounts.id.prompt();
        } catch (e) {
          oneTapInitializedRef.current = false;
          console.warn('[Google One Tap Init]', e);
        }
      }
    };

    const buildTimeClientId = getGoogleClientId();
    if (buildTimeClientId) {
      googleClientIdRef.current = buildTimeClientId;
      initOneTapWithClientId(buildTimeClientId);
    } else {
      void ensureRuntimeGoogleClientId().then((resolved) => {
        if (resolved) {
          initOneTapWithClientId(resolved);
        }
      });
    }

    return () => {
      cancelled = true;
      window.removeEventListener('message', handleAuthMessage);
      ssoNonceRef.current = null;
      popupWindowRef.current = null;
      authNoticeMessage.value = null;
    };
  }, []);

  // 點擊「繼續」提交郵件或密碼
  const handleSubmit = async (e?: Event) => {
    if (e) e.preventDefault();
    if (!email.trim()) return;

    // 若第一次輸入郵件且尚未展開密碼框，展開密碼輸入
    if (!showPasswordField) {
      setShowPasswordField(true);
      setAuthError('');
      authNoticeMessage.value = null;
      return;
    }

    if (!password.trim()) {
      setAuthError('請輸入密碼以繼續');
      return;
    }

    setLoading(true);
    setAuthError('');
    authNoticeMessage.value = null;

    try {
      let res;
      if (isRegisterMode) {
        res = await ApiService.register(email.trim(), password);
      } else {
        res = await ApiService.login(email.trim(), password);
      }

      if (res.code === 0 && res.data) {
        setAuthSession(res.data.token, res.data.user, res.data.workspaceId);
      } else {
        setAuthError(res.error || '認證失敗，請檢查帳號密碼');
      }
    } catch (err: any) {
      setAuthError(err.message || '連線伺服器失敗，請確認後端已啟動');
    } finally {
      setLoading(false);
    }
  };

  // 開啟 500x650 獨立原生彈窗，進行後備/引導登入（附帶一次性高熵 Nonce 防偽造 postMessage）
  const openFallbackPopup = (provider: SSOProvider) => {
    const width = 500;
    const height = 650;
    const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
    const top = Math.round(window.screenY + (window.outerHeight - height) / 2.5);

    const nonce = generateSsoNonce();
    ssoNonceRef.current = nonce;
    const popupUrl = `/auth/sso/popup?provider=${encodeURIComponent(provider)}&sso_popup=true&nonce=${encodeURIComponent(nonce)}`;
    const popup = window.open(
      popupUrl,
      `${provider}_auth_popup`,
      `width=${width},height=${height},left=${left},top=${top},status=no,resizable=yes,scrollbars=yes`
    );

    if (!popup || popup.closed || typeof popup.closed === 'undefined') {
      ssoNonceRef.current = null;
      popupWindowRef.current = null;
      setAuthError('瀏覽器攔截了彈出式視窗，請點擊網址列右側允許彈出視窗以完成登入');
      return;
    }
    popupWindowRef.current = popup;
  };

  // 點擊第三方登入 (Google / Apple / Microsoft)
  const handleSSOClick = async (provider: SSOProvider) => {
    setAuthError('');
    authNoticeMessage.value = null;

    if (provider === 'google') {
      const clientId = googleClientIdRef.current || (await ensureRuntimeGoogleClientId());
      const google = (window as any).google;

      // 1. 若 Google 官方 oauth2 Client 可用，點擊直接拉起 Google 官方帳號選擇視窗
      if (clientId && google?.accounts?.oauth2) {
        try {
          const tokenClient = google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: 'openid email profile',
            callback: async (tokenResponse: any) => {
              if (tokenResponse && tokenResponse.access_token) {
                setLoading(true);
                setAuthError('');
                authNoticeMessage.value = null;
                try {
                  const uRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
                    headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
                  });
                  if (!uRes.ok) {
                    setAuthError('無法向 Google 取得帳戶資訊，請稍後再試');
                    return;
                  }
                  const userInfo = await uRes.json();
                  if (userInfo?.email) {
                    const res = await ApiService.ssoLogin(
                      'google',
                      userInfo.email,
                      userInfo.name || userInfo.email.split('@')[0],
                      userInfo.picture,
                      { accessToken: tokenResponse.access_token }
                    );
                    if (res.code === 0 && res.data) {
                      setAuthSession(res.data.token, res.data.user, res.data.workspaceId);
                      return;
                    }
                    setAuthError(res.error || 'Google 帳戶驗證失敗，請稍後再試');
                    return;
                  }
                  setAuthError('無法解析 Google 帳戶資訊');
                } catch (err: any) {
                  setAuthError(err.message || '連線 Google 獲取帳戶資訊失敗');
                } finally {
                  setLoading(false);
                }
              } else if (tokenResponse?.error && tokenResponse.error !== 'access_denied') {
                setAuthError(`Google 授權未完成: ${tokenResponse.error}`);
              }
            },
            error_callback: (err: any) => {
              console.warn('[Google OAuth Error Callback]', err);
              openFallbackPopup('google');
            },
          });

          tokenClient.requestAccessToken();
          return;
        } catch (err) {
          console.warn('[Google OAuth Init Failed]', err);
        }
      }

      // 2. 若 accounts.id 可用，嘗試調用 One Tap
      if (clientId && google?.accounts?.id) {
        try {
          google.accounts.id.prompt((notification: any) => {
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
              openFallbackPopup('google');
            }
          });
          return;
        } catch (err) {
          console.warn('[Google ID Prompt Failed]', err);
        }
      }
    }

    // 後備登入視窗
    openFallbackPopup(provider);
  };

  return (
    <div class="nui-auth-page">
      {/* 雙主題柔和極光氛圍層（保留 .nui-auth-aurora 與 .aurora-grid-overlay 並降噪為溫潤微光） */}
      <div class="nui-auth-aurora" aria-hidden="true">
        <div class="aurora-glow aurora-glow--emerald" />
        <div class="aurora-glow aurora-glow--cyan" />
        <div class="aurora-glow aurora-glow--violet" />
        <div class="aurora-grid-overlay" />
        <div class="aurora-vignette" />
      </div>

      {/* D5：桌面 >=880px 對稱雙欄 28px 呼吸卡片，以下自動單欄 */}
      <div class="nui-auth-card">
        <div class="nui-auth-card__top-beam" aria-hidden="true" />

        {/* 左欄：品牌視覺與引導敘事 */}
        <div class="nui-auth-card__brand-col">
          <div class="nui-auth-logo-badge">
            <img src="/logo.png" alt="Nraft" width="34" height="34" class="nui-auth-logo-img" />
          </div>

          <div class="nui-auth-kicker">
            <span class="nui-auth-kicker__dot" aria-hidden="true" />
            <span>NRAFT WORKSPACE · KNOWLEDGE ENGINE</span>
          </div>

          <h1 class="nui-auth-title">
            {isRegisterMode ? '建立 Nraft 帳號' : '歡迎使用 Nraft'}
          </h1>

          <div class="nui-auth-subtitle">
            {!showPasswordField ? (
              <span>
                請確認你的電子郵件以繼續，或{' '}
                <button
                  type="button"
                  class="nui-auth-link"
                  onClick={() => {
                    setShowPasswordField(true);
                    setIsRegisterMode(false);
                    setAuthError('');
                    authNoticeMessage.value = null;
                  }}
                >
                  使用密碼登入
                </button>
              </span>
            ) : isRegisterMode ? (
              <span>
                建立新帳號以開始使用，或{' '}
                <button
                  type="button"
                  class="nui-auth-link"
                  onClick={() => {
                    setIsRegisterMode(false);
                    setAuthError('');
                    authNoticeMessage.value = null;
                  }}
                >
                  切換為登入
                </button>
              </span>
            ) : (
              <span>
                使用密碼登入你的帳號，或{' '}
                <button
                  type="button"
                  class="nui-auth-link"
                  onClick={() => {
                    setIsRegisterMode(true);
                    setAuthError('');
                    authNoticeMessage.value = null;
                  }}
                >
                  註冊新帳號
                </button>
              </span>
            )}
          </div>

          <ul class="nui-auth-highlights" aria-label="產品核心特色">
            <li>
              <span class="nui-auth-highlights__icon" aria-hidden="true">
                <GeminiSparkleIcon size={15} />
              </span>
              <span>語意知識圖譜與 AI 深度知識庫協作</span>
            </li>
            <li>
              <span class="nui-auth-highlights__icon" aria-hidden="true">
                <CheckIcon size={14} />
              </span>
              <span>本地優先離線快取與即時雲端同步</span>
            </li>
            <li>
              <span class="nui-auth-highlights__icon" aria-hidden="true">
                <CheckIcon size={14} />
              </span>
              <span>雙向連結筆記、任務排程與團隊共享空間</span>
            </li>
          </ul>
        </div>

        {/* 右欄：表單輸入、全膠囊行動鈕與 Google SSO */}
        <div class="nui-auth-card__form-col">
          {/* 錯誤或憑證過期提示 */}
          {(authError || authNoticeMessage.value) && (
            <div class="nui-auth-error-banner" role="alert">
              {authError || authNoticeMessage.value}
            </div>
          )}

          {/* 核心輸入表單 */}
          <form onSubmit={handleSubmit} class="nui-auth-form">
            <div class="nui-auth-input-wrap">
              <label for="auth-email" class="nui-auth-field-label">
                電子郵件
              </label>
              <input
                id="auth-email"
                name="email"
                type="email"
                autocomplete="username"
                {...({ spellcheck: 'false' } as any)}
                enterkeyhint={showPasswordField ? 'next' : 'done'}
                required
                placeholder="name@work-email.com"
                value={email}
                onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                class="nui-auth-input"
              />
            </div>

            {/* 密碼輸入框 */}
            {showPasswordField && (
              <div class="nui-auth-input-wrap nui-auth-password-animate">
                <div class="nui-auth-label-row">
                  <label for="auth-password" class="nui-auth-field-label">
                    密碼
                  </label>
                  <button
                    type="button"
                    class="nui-auth-mode-switch-btn"
                    onClick={() => {
                      setIsRegisterMode(!isRegisterMode);
                      setAuthError('');
                      authNoticeMessage.value = null;
                    }}
                  >
                    {isRegisterMode ? '已有帳號？直接登入' : '新使用者？建立新帳號'}
                  </button>
                </div>
                <div class="nui-auth-password-field">
                  <input
                    id="auth-password"
                    name="password"
                    type={showPasswordText ? 'text' : 'password'}
                    autocomplete={isRegisterMode ? 'new-password' : 'current-password'}
                    enterkeyhint="done"
                    required
                    placeholder={isRegisterMode ? '請設定密碼 (至少 6 位)' : '請輸入密碼'}
                    value={password}
                    onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
                    class="nui-auth-input nui-auth-input--with-toggle"
                  />
                  <button
                    type="button"
                    class="nui-auth-password-toggle"
                    aria-label={showPasswordText ? '隱藏密碼' : '顯示密碼'}
                    title={showPasswordText ? '隱藏密碼' : '顯示密碼'}
                    onClick={() => setShowPasswordText((prev) => !prev)}
                  >
                    {showPasswordText ? '隱藏' : '顯示'}
                  </button>
                </div>
              </div>
            )}

            {/* 全膠囊主行動按鈕 */}
            <button type="submit" class="nui-auth-btn-primary" disabled={loading}>
              <span>{loading ? '處理中...' : isRegisterMode ? '註冊新帳號' : '繼續'}</span>
              {!loading && (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              )}
            </button>
          </form>

          {/* 「或」分隔標記 */}
          <div class="nui-auth-divider">
            <span>或</span>
          </div>

          {/* 第三方 SSO 按鈕組 */}
          <div class="nui-auth-sso-group">
            <button
              type="button"
              class="nui-auth-sso-btn"
              onClick={() => handleSSOClick('google')}
              disabled={loading}
            >
              <span class="sso-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.13-1.55.38-2.27V6.58H1.25C.45 8.18 0 9.99 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                  />
                </svg>
              </span>
              <span class="sso-label">使用 Google 繼續</span>
            </button>
          </div>

          {/* 底部條款與安全宣告 */}
          <div class="nui-auth-legal-footer">
            <p>
              點擊繼續即表示你同意我們的{' '}
              <a href="#terms" onClick={(e) => e.preventDefault()}>
                使用條款
              </a>{' '}
              和{' '}
              <a href="#privacy" onClick={(e) => e.preventDefault()}>
                隱私政策
              </a>
            </p>
            <p class="recaptcha-notice">
              此網站受 reCAPTCHA 保護，適用 Google{' '}
              <a href="https://policies.google.com/terms" target="_blank" rel="noreferrer">
                使用條款
              </a>{' '}
              和{' '}
              <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
                隱私政策
              </a>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
