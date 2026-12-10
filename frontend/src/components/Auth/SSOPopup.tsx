import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';

const ALLOWED_SSO_PROVIDERS = ['google', 'apple', 'microsoft'] as const;
type AllowedSSOProvider = (typeof ALLOWED_SSO_PROVIDERS)[number];

const PROVIDER_LABELS: Record<AllowedSSOProvider, string> = {
  google: 'Google',
  apple: 'Apple',
  microsoft: 'Microsoft',
};

export function normalizeSsoProvider(raw?: string | null): AllowedSSOProvider {
  const normalized = (raw || '').trim().toLowerCase();
  if ((ALLOWED_SSO_PROVIDERS as readonly string[]).includes(normalized)) {
    return normalized as AllowedSSOProvider;
  }
  return 'google';
}

function getGoogleClientId(): string {
  return String(import.meta.env?.VITE_GOOGLE_CLIENT_ID || '').trim();
}

export function SSOPopup() {
  const urlParams = new URLSearchParams(window.location.search);
  const provider = normalizeSsoProvider(urlParams.get('provider'));
  const nonce = (urlParams.get('nonce') || '').trim();
  const providerLabel = PROVIDER_LABELS[provider];
  const googleClientId = getGoogleClientId();
  const isOAuthConfigured = provider === 'google' && googleClientId.length > 0;

  const [email, setEmail] = useState('');

  useEffect(() => {
    document.title = 'Nraft.do 帳號登入引導';
  }, []);

  const handleUsePasswordLogin = (e?: Event) => {
    if (e) e.preventDefault();
    const cleanEmail = email.trim();
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(
        {
          type: 'SSO_USE_PASSWORD',
          provider,
          email: cleanEmail,
          ...(nonce ? { nonce } : {}),
        },
        window.location.origin
      );
      window.close();
      return;
    }
    window.location.href = '/';
  };

  return (
    <div class="nui-sso-guide-window" data-testid="sso-popup-guide" data-provider={provider}>
      <div class="nui-sso-guide-card" style={{ padding: '24px', maxWidth: '420px', margin: '32px auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
          <img
            src="/logo.png"
            alt="Nraft.do"
            width="28"
            height="28"
            style={{ objectFit: 'contain', display: 'block' }}
          />
          <strong style={{ fontSize: '16px' }}>Nraft.do 帳號安全登入</strong>
        </div>

        <h1 style={{ fontSize: '20px', margin: '0 0 8px' }}>
          {isOAuthConfigured
            ? `請於主登入頁完成 ${providerLabel} 官方 OAuth 登入`
            : `尚未啟用 ${providerLabel} OAuth 單一登入`}
        </h1>

        <div
          class="g-error-notice"
          role="alert"
          style={{ marginBottom: '16px', lineHeight: 1.6 }}
        >
          {isOAuthConfigured ? (
            <span>
              為確保帳號與工作區安全，此輔助視窗不支援無 OAuth 憑證的降級登入。
              請返回 Nraft.do 主登入頁使用官方 {providerLabel} OAuth 授權視窗，或直接改用 Email 與密碼登入。
            </span>
          ) : (
            <span>
              目前環境尚未啟用 {providerLabel} OAuth（未設定環境變數 <code>VITE_GOOGLE_CLIENT_ID</code>）。
              請返回 Nraft.do 主登入頁改用 Email 與密碼登入。
            </span>
          )}
        </div>

        <form onSubmit={handleUsePasswordLogin} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <label for="sso-fallback-email" style={{ fontSize: '13px', fontWeight: 500 }}>
            電子郵件（選填，將自動帶回主登入頁）
          </label>
          <input
            id="sso-fallback-email"
            type="email"
            placeholder="name@work-email.com"
            value={email}
            onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
            class="g-material-input"
          />

          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' }}>
            <button
              type="button"
              class="g-btn-text"
              onClick={() => window.close()}
            >
              關閉視窗
            </button>
            <button
              type="submit"
              class="g-btn-primary"
              data-testid="sso-switch-password-btn"
            >
              改用 Email 與密碼登入
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
