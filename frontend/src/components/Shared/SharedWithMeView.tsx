import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { SharedDocItem } from '../../types';
import { ApiService } from '../../services/api';
import { currentUser } from '../../state/auth';
import { playUISound } from '../../utils/soundHaptics';
import { EditIcon, EyeIcon } from '../Common/LineIcons';

interface SharedWithMeViewProps {
  onSelectDoc: (docId: string, workspaceId: string) => void;
}

export function SharedWithMeView({ onSelectDoc }: SharedWithMeViewProps) {
  const [docs, setDocs] = useState<SharedDocItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [roleFilter, setRoleFilter] = useState<'all' | 'editor' | 'viewer'>('all');
  const [searchKeyword, setSearchKeyword] = useState<string>('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const loadSharedDocs = async () => {
    setIsLoading(true);
    try {
      const data = await ApiService.getSharedWithMeDocs();
      setDocs(data);
    } catch (err) {
      console.error('載入與我共享文檔失敗:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadSharedDocs();
  }, []);

  const formatRelativeTime = (timestamp?: number) => {
    if (!timestamp) return '未知時間';
    const now = Date.now();
    const diffMs = now - timestamp;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (diffMin < 1) return '剛剛';
    if (diffMin < 60) return `${diffMin} 分鐘前`;
    if (diffHour < 24) return `${diffHour} 小時前`;
    if (diffDay === 1) return '昨天';
    if (diffDay < 30) return `${diffDay} 天前`;
    return new Date(timestamp).toLocaleDateString('zh-TW');
  };

  // 統計數量
  const editorCount = docs.filter((d) => d.myRole === 'editor').length;
  const viewerCount = docs.filter((d) => d.myRole === 'viewer').length;

  // 依權限與關鍵字過濾
  const filteredDocs = docs.filter((doc) => {
    if (roleFilter === 'editor' && doc.myRole !== 'editor') return false;
    if (roleFilter === 'viewer' && doc.myRole !== 'viewer') return false;

    if (searchKeyword.trim()) {
      const kw = searchKeyword.toLowerCase();
      const matchTitle = doc.title.toLowerCase().includes(kw);
      const matchOwner = (doc.ownerEmail || '').toLowerCase().includes(kw);
      const matchWs = (doc.workspaceName || '').toLowerCase().includes(kw);
      const matchExcerpt = (doc.excerpt || '').toLowerCase().includes(kw);
      return matchTitle || matchOwner || matchWs || matchExcerpt;
    }
    return true;
  });

  return (
    <div class="nui-shared-view">
      {/* 1. 頂部標題與統計區塊 */}
      <div class="nui-shared-header">
        <div class="nui-shared-header__left">
          <div class="nui-shared-icon-wrap">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <h1 class="nui-shared-title">與我共享</h1>
              <span class="nui-shared-count-badge">
                {isLoading ? '載入中...' : `共 ${filteredDocs.length} 篇文檔`}
              </span>
            </div>
            <p class="nui-shared-desc">
              其他使用者或團隊與您共享協作的文件，您可以在此檢視或共同編輯。
            </p>
          </div>
        </div>

        {/* 重新整理按鈕 */}
        <button
          type="button"
          class="nui-shared-refresh-btn"
          onClick={() => {
            playUISound('click');
            loadSharedDocs();
          }}
          title="重新檢查分享清單"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10" />
            <polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
          <span>重新整理</span>
        </button>
      </div>

      {/* 2. 篩選與搜尋工具列 */}
      <div class="nui-shared-toolbar">
        {/* 權限過濾分段標籤 */}
        <div class="nui-shared-filter-group">
          <button
            type="button"
            class={`nui-shared-pill ${roleFilter === 'all' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('all')}
          >
            全部 ({docs.length})
          </button>
          <button
            type="button"
            class={`nui-shared-pill ${roleFilter === 'editor' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('editor')}
          >
            <EditIcon size={13} />
            <span>可編輯 ({editorCount})</span>
          </button>
          <button
            type="button"
            class={`nui-shared-pill ${roleFilter === 'viewer' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('viewer')}
          >
            <EyeIcon size={13} />
            <span>僅限閱讀 ({viewerCount})</span>
          </button>
        </div>

        {/* 搜尋框與檢視切換按鈕 */}
        <div class="nui-shared-toolbar__right">
          <div class="nui-shared-search-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              class="nui-shared-search-input"
              placeholder="搜尋標題、內文或分享者..."
              value={searchKeyword}
              onInput={(e) => setSearchKeyword((e.target as HTMLInputElement).value)}
            />
            {searchKeyword && (
              <button
                type="button"
                class="nui-shared-search-clear"
                onClick={() => setSearchKeyword('')}
              >
                ✕
              </button>
            )}
          </div>

          <div class="nui-segmented-control" style={{ marginLeft: '8px' }}>
            <button
              type="button"
              class={`seg-btn ${viewMode === 'grid' ? 'active' : ''}`}
              title="網格卡片視圖"
              onClick={() => setViewMode('grid')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
              </svg>
            </button>
            <button
              type="button"
              class={`seg-btn ${viewMode === 'list' ? 'active' : ''}`}
              title="清單列表視圖"
              onClick={() => setViewMode('list')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <circle cx="4" cy="6" r="1.5" fill="currentColor" />
                <circle cx="4" cy="12" r="1.5" fill="currentColor" />
                <circle cx="4" cy="18" r="1.5" fill="currentColor" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* 3. 內容展示區域 */}
      <div class="nui-shared-content">
        {isLoading ? (
          <div class="nui-shared-loading">
            <div class="nui-shared-spinner" />
            <span>正在取得與您共享的文件...</span>
          </div>
        ) : filteredDocs.length === 0 ? (
          <div class="nui-shared-empty">
            <div class="nui-shared-empty__icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <h3 class="nui-shared-empty__title">
              {searchKeyword || roleFilter !== 'all' ? '未找到符合條件的共享文件' : '尚無與您共享的文件'}
            </h3>
            <p class="nui-shared-empty__desc">
              {searchKeyword || roleFilter !== 'all' ? (
                <span>
                  請嘗試更換搜尋關鍵字，或切換上方「全部」篩選標籤。
                </span>
              ) : (
                <span>
                  當其他使用者透過「分享」將文件邀請您 ({currentUser.value?.email || '當前帳號'}) 協作，或團隊成員在共享工作區建立文件時，這些可編輯或閱讀的文件都會自動出現在此處。
                </span>
              )}
            </p>
            {(searchKeyword || roleFilter !== 'all') && (
              <button
                type="button"
                class="nui-shared-reset-btn"
                onClick={() => {
                  setRoleFilter('all');
                  setSearchKeyword('');
                }}
              >
                清除篩選條件
              </button>
            )}
          </div>
        ) : viewMode === 'grid' ? (
          /* 網格卡片視圖 */
          <div class="nui-shared-grid">
            {filteredDocs.map((doc) => (
              <div
                key={doc.id}
                class="nui-shared-card"
                onClick={() => {
                  playUISound('click');
                  onSelectDoc(doc.id, doc.workspaceId);
                }}
              >
                {/* 卡片頂部權限與標記列 */}
                <div class="nui-shared-card__top">
                  <span
                    class={`nui-shared-badge ${
                      doc.myRole === 'editor'
                        ? 'nui-shared-badge--editor'
                        : 'nui-shared-badge--viewer'
                    }`}
                  >
                    {doc.myRole === 'editor' ? (
                      <>
                        <EditIcon size={12} />
                        <span>可編輯</span>
                      </>
                    ) : (
                      <>
                        <EyeIcon size={12} />
                        <span>僅供閱讀</span>
                      </>
                    )}
                  </span>
                  <span class="nui-shared-card__time">
                    {formatRelativeTime(doc.updatedAt)}
                  </span>
                </div>

                {/* 卡片標題 */}
                <h3 class="nui-shared-card__title" title={doc.title}>
                  {doc.title || '無標題文件'}
                </h3>

                {/* 內文摘要 */}
                <p class="nui-shared-card__excerpt">
                  {doc.excerpt || '點擊以檢視文檔內容...'}
                </p>

                {/* 底部分享來源與空間資訊 */}
                <div class="nui-shared-card__footer">
                  <div class="nui-shared-owner-info" title={`擁有者：${doc.ownerEmail}`}>
                    <span class="nui-shared-avatar-bubble">
                      {(doc.ownerEmail || 'U')[0].toUpperCase()}
                    </span>
                    <span class="nui-shared-owner-name">
                      {doc.ownerName || doc.ownerEmail}
                    </span>
                  </div>
                  {doc.workspaceName && (
                    <span class="nui-shared-ws-tag" title={`所屬空間：${doc.workspaceName}`}>
                      {doc.workspaceName}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* 清單列表視圖 */
          <div class="nui-shared-list">
            <div class="nui-shared-list__header">
              <span style={{ flex: 2 }}>文檔標題</span>
              <span style={{ width: '120px' }}>您的權限</span>
              <span style={{ flex: 1.2 }}>分享來源</span>
              <span style={{ width: '140px' }}>所屬空間</span>
              <span style={{ width: '110px', textAlign: 'right' }}>最後更新</span>
            </div>
            {filteredDocs.map((doc) => (
              <div
                key={doc.id}
                class="nui-shared-list-row"
                onClick={() => {
                  playUISound('click');
                  onSelectDoc(doc.id, doc.workspaceId);
                }}
              >
                <div class="nui-shared-list-row__title" style={{ flex: 2 }}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                  <span>{doc.title || '無標題文件'}</span>
                </div>
                <div style={{ width: '120px' }}>
                  <span
                    class={`nui-shared-badge ${
                      doc.myRole === 'editor'
                        ? 'nui-shared-badge--editor'
                        : 'nui-shared-badge--viewer'
                    }`}
                  >
                    {doc.myRole === 'editor' ? (
                      <>
                        <EditIcon size={12} />
                        <span>可編輯</span>
                      </>
                    ) : (
                      <>
                        <EyeIcon size={12} />
                        <span>僅供閱讀</span>
                      </>
                    )}
                  </span>
                </div>
                <div class="nui-shared-list-row__owner" style={{ flex: 1.2 }}>
                  <span class="nui-shared-avatar-bubble nui-shared-avatar-bubble--sm">
                    {(doc.ownerEmail || 'U')[0].toUpperCase()}
                  </span>
                  <span>{doc.ownerEmail}</span>
                </div>
                <div style={{ width: '140px', color: '#64748b', fontSize: '0.85rem' }}>
                  {doc.workspaceName || '工作區'}
                </div>
                <div style={{ width: '110px', textAlign: 'right', color: '#94a3b8', fontSize: '0.85rem' }}>
                  {formatRelativeTime(doc.updatedAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
