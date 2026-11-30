import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ApiService } from '../../services/api';

interface GoogleAccount {
  name: string;
  email: string;
  avatarType?: string;
  avatarBg?: string;
  avatarText?: string;
  textFontSize?: string;
}

const getStoredAccounts = (): GoogleAccount[] => {
  try {
    const raw = localStorage.getItem('nraft_recent_google_accounts');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const saveAccountToRecent = (account: { name: string; email: string }) => {
  try {
    const current = getStoredAccounts();
    const filtered = current.filter(
      (a) => a.email.toLowerCase() !== account.email.toLowerCase()
    );
    const initial = (account.name || account.email.split('@')[0]).slice(0, 1).toUpperCase();
    const newEntry: GoogleAccount = {
      name: account.name || account.email.split('@')[0],
      email: account.email,
      avatarType: 'text',
      avatarBg: '#4285F4',
      avatarText: initial,
    };
    const nextList = [newEntry, ...filtered].slice(0, 5);
    localStorage.setItem('nraft_recent_google_accounts', JSON.stringify(nextList));
  } catch {}
};

export function SSOPopup() {
  const urlParams = new URLSearchParams(window.location.search);
  const provider = (urlParams.get('provider') || 'google').toLowerCase();

  const [loading, setLoading] = useState(false);
  const [selectedEmail, setSelectedEmail] = useState('');
  const [error, setError] = useState('');

  // 讀取該瀏覽器本人過去登入過的帳號 (絕不 hardcode 任何具體個人的個人信箱)
  const [googleAccounts, setGoogleAccounts] = useState<GoogleAccount[]>(getStoredAccounts);
  // 若該使用者本機尚未記錄過帳號，預設直接呈現 Google 帳戶輸入模式
  const [isOtherAccountMode, setIsOtherAccountMode] = useState<boolean>(() => {
    return getStoredAccounts().length === 0;
  });
  const [customEmail, setCustomEmail] = useState('');
  const [customName, setCustomName] = useState('');

  useEffect(() => {
    document.title = '登入 - Google 帳戶';
  }, []);

  // 點選該瀏覽器歷史 Google 帳號執行授權登入
  const handleSelectAccount = async (account: { name: string; email: string }) => {
    setLoading(true);
    setSelectedEmail(account.email);
    setError('');

    try {
      const res = await ApiService.ssoLogin(provider, account.email, account.name);
      if (res.code === 0 && res.data) {
        saveAccountToRecent(account);
        notifyOpenerAndClose(res.data);
      } else {
        setError(res.error || 'Google 帳戶登入失敗，請改用 Email 與密碼登入');
        setLoading(false);
      }
    } catch (err: any) {
      setError(err.message || '連線伺服器失敗，請確認後端已啟動');
      setLoading(false);
    }
  };

  // 使用 Google (Gmail) 帳號輸入登入
  const handleCustomSubmit = async (e: Event) => {
    e.preventDefault();
    if (!customEmail.trim() || !customEmail.includes('@')) {
      setError('請輸入有效的 Google (Gmail) 地址');
      return;
    }

    setLoading(true);
    setSelectedEmail(customEmail.trim());
    setError('');

    try {
      const displayName = customName.trim() || customEmail.split('@')[0];
      const res = await ApiService.ssoLogin(provider, customEmail.trim(), displayName);
      if (res.code === 0 && res.data) {
        saveAccountToRecent({ name: displayName, email: customEmail.trim() });
        notifyOpenerAndClose(res.data);
      } else {
        setError(res.error || '登入失敗，請改用 Email 與密碼登入');
        setLoading(false);
      }
    } catch (err: any) {
      setError(err.message || '連線伺服器時發生錯誤');
      setLoading(false);
    }
  };

  const handleUsePasswordLogin = (targetEmail?: string) => {
    const cleanEmail = (targetEmail || selectedEmail || customEmail).trim();
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(
        {
          type: 'SSO_USE_PASSWORD',
          email: cleanEmail,
        },
        window.location.origin
      );
      window.close();
      return;
    }
    window.location.href = '/';
  };

  // 通知母視窗登入成功並關閉彈窗
  const notifyOpenerAndClose = (data: any) => {
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(
        {
          type: 'SSO_SUCCESS',
          provider: 'google',
          token: data.token,
          user: data.user,
          workspaceId: data.workspaceId,
        },
        window.location.origin
      );
    }
    setTimeout(() => {
      window.close();
    }, 500);
  };

  return (
    <div class="google-official-chooser-window">
      {/* 1. 模擬 macOS 視窗控制列與 Google 網址列 */}
      <div class="g-window-titlebar">
        <div class="g-window-traffic-lights">
          <span class="traffic-light traffic-light--close" onClick={() => window.close()} />
          <span class="traffic-light traffic-light--min" />
          <span class="traffic-light traffic-light--zoom" />
        </div>
        <div class="g-window-title">登入 - Google 帳戶</div>
      </div>

      <div class="g-window-addressbar">
        <div class="g-address-lock">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="#5f6368">
            <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z" />
          </svg>
        </div>
        <span class="g-address-text">
          https://accounts.google.com/v3/signin/accountchooser?as=E50F892A...
        </span>
      </div>

      {/* 2. 頂部 Google 品牌列 (100% 吻合原圖) */}
      <div class="g-brand-header">
        <div class="g-brand-left">
          <svg width="22" height="22" viewBox="0 0 24 24" class="g-brand-logo">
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
          <span class="g-brand-title">使用 Google 帳戶登入</span>
        </div>
      </div>

      {/* Google 經典載入進度條 */}
      {loading && (
        <div class="g-progress-bar-wrap">
          <div class="g-progress-bar" />
        </div>
      )}

      {/* 3. 核心內容主體 */}
      <div class="g-chooser-body">
        {error && (
          <div class="g-error-notice" role="alert">
            <div>{error}</div>
            <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="g-btn-text"
                onClick={() => handleUsePasswordLogin()}
              >
                改用 Email 與密碼登入 →
              </button>
            </div>
          </div>
        )}

        {!isOtherAccountMode ? (
          <div class="g-chooser-content">
            {/* 標題與副標題 */}
            <h1 class="g-chooser-h1">選擇帳戶</h1>
            <p class="g-chooser-subtitle">
              繼續使用「<span class="g-app-link">Nraft.do</span>」
            </p>

            {/* Google 帳號清單 */}
            <div class="g-account-list">
              {googleAccounts.map((acc) => (
                <div
                  key={acc.email}
                  class={`g-account-item ${loading && selectedEmail === acc.email ? 'g-account-item--loading' : ''}`}
                  onClick={() => !loading && handleSelectAccount(acc)}
                >
                  <div class="g-account-avatar-wrap">
                    {acc.avatarType === 'pearl' ? (
                      <div class="g-avatar-pearl" />
                    ) : (
                      <div
                        class="g-avatar-circle"
                        style={{
                          backgroundColor: acc.avatarBg,
                          fontSize: acc.textFontSize || '16px',
                        }}
                      >
                        {acc.avatarText}
                      </div>
                    )}
                  </div>

                  <div class="g-account-info">
                    <div class="g-account-name">{acc.name}</div>
                    <div class="g-account-email">{acc.email}</div>
                  </div>
                </div>
              ))}

              {/* 使用其他帳戶 */}
              <div
                class="g-account-item g-account-item--other"
                onClick={() => !loading && setIsOtherAccountMode(true)}
              >
                <div class="g-account-avatar-wrap">
                  <div class="g-avatar-other">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="#5f6368">
                      <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z" />
                    </svg>
                  </div>
                </div>
                <div class="g-account-info">
                  <div class="g-account-name">使用其他帳戶</div>
                </div>
              </div>
            </div>

            {/* 條款說明 */}
            <div class="g-terms-notice">
              使用前，請先詳閱「Nraft.do」的《
              <a href="#privacy" onClick={(e) => e.preventDefault()}>
                隱私權政策
              </a>
              》及《
              <a href="#terms" onClick={(e) => e.preventDefault()}>
                服務條款
              </a>
              》。
            </div>
          </div>
        ) : (
          /* 使用其他帳戶輸入模式 */
          <div class="g-other-content">
            <h1 class="g-chooser-h1">登入</h1>
            <p class="g-chooser-subtitle">使用您的 Google 帳戶</p>

            <form onSubmit={handleCustomSubmit} class="g-other-form">
              <div class="g-field-wrap">
                <input
                  type="email"
                  required
                  autoFocus
                  placeholder="電子郵件地址或電話號碼"
                  value={customEmail}
                  onInput={(e) => setCustomEmail((e.target as HTMLInputElement).value)}
                  class="g-material-input"
                />
              </div>

              <div class="g-field-wrap">
                <input
                  type="text"
                  placeholder="顯示姓名 (選填)"
                  value={customName}
                  onInput={(e) => setCustomName((e.target as HTMLInputElement).value)}
                  class="g-material-input"
                />
              </div>

              <div class="g-form-actions">
                {googleAccounts.length > 0 && (
                  <button
                    type="button"
                    class="g-btn-text"
                    onClick={() => setIsOtherAccountMode(false)}
                  >
                    返回帳戶清單
                  </button>
                )}

                <button
                  type="submit"
                  class="g-btn-primary"
                  disabled={loading || !customEmail.trim()}
                >
                  {loading ? '登入中...' : '下一步'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* 4. 底部語系與連結列 (100% 吻合原圖) */}
      <div class="g-footer-bar">
        <div class="g-lang-select">繁體中文 &#x25BE;</div>
        <div class="g-footer-links">
          <a href="https://support.google.com/accounts" target="_blank" rel="noreferrer">
            說明
          </a>
          <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
            隱私權
          </a>
          <a href="https://policies.google.com/terms" target="_blank" rel="noreferrer">
            條款
          </a>
        </div>
      </div>
    </div>
  );
}
