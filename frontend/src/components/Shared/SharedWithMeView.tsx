import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import { SharedDocItem } from '../../types';
import { ApiService } from '../../services/api';
import { currentUser } from '../../state/auth';
import { playUISound } from '../../utils/soundHaptics';
import {
  EditIcon,
  EyeIcon,
  UsersIcon,
  SearchIcon,
  RefreshIcon,
  FileTextIcon,
  CloseIcon,
  OutlineListIcon,
} from '../Common/LineIcons';

interface SharedWithMeViewProps {
  onSelectDoc: (docId: string, workspaceId: string) => void;
}

const AVATAR_TONE_COUNT = 6;

/**
 * 依擁有者 Email 穩定雜湊映射至 6 組柔和 Google Workspace 頭像色槽（0..5）
 */
export function getOwnerAvatarTone(email?: string): number {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return 0;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % AVATAR_TONE_COUNT;
}

function GridViewIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
    </svg>
  );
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

  const handleOpenDoc = (doc: SharedDocItem) => {
    playUISound('click');
    onSelectDoc(doc.id, doc.workspaceId);
  };

  const handleRowKeyDown = (e: KeyboardEvent, doc: SharedDocItem) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpenDoc(doc);
    }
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
      const matchOwner =
        (doc.ownerEmail || '').toLowerCase().includes(kw) ||
        (doc.ownerName || '').toLowerCase().includes(kw);
      const matchWs = (doc.workspaceName || '').toLowerCase().includes(kw);
      const matchExcerpt = (doc.excerpt || '').toLowerCase().includes(kw);
      return matchTitle || matchOwner || matchWs || matchExcerpt;
    }
    return true;
  });

  const renderRoleBadge = (role: SharedDocItem['myRole']) => (
    <span
      class={`nui-shared-badge ${
        role === 'editor' ? 'nui-shared-badge--editor' : 'nui-shared-badge--viewer'
      }`}
    >
      {role === 'editor' ? (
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
  );

  return (
    <div class="nui-shared-view" data-testid="shared-with-me-view">
      {/* 1. 極簡 Gemini 頁首：大標題 + 計數膠囊 + 圓角重新整理鈕 */}
      <header class="nui-shared-header">
        <div class="nui-shared-header__left">
          <div class="nui-shared-header__title-row">
            <h1 class="nui-shared-title">與我共享</h1>
            <span class="nui-shared-count-badge">
              {isLoading ? '載入中...' : `共 ${filteredDocs.length} 篇文檔`}
            </span>
          </div>
          <p class="nui-shared-desc">
            其他使用者或團隊與您共享協作的文件，您可以在此檢視或共同編輯。
          </p>
        </div>

        <button
          type="button"
          class={`nui-shared-refresh-btn ${isLoading ? 'is-loading' : ''}`}
          onClick={() => {
            playUISound('click');
            loadSharedDocs();
          }}
          title="重新檢查分享清單"
          aria-label="重新整理共享清單"
        >
          <RefreshIcon size={15} class={isLoading ? 'nraft-spin' : undefined} />
          <span>重新整理</span>
        </button>
      </header>

      {/* 2. 篩選膠囊、圓角搜尋框與檢視切換工具列 */}
      <div class="nui-shared-toolbar">
        <div class="nui-shared-filter-group" role="tablist" aria-label="共享權限篩選">
          <button
            type="button"
            role="tab"
            aria-selected={roleFilter === 'all'}
            class={`nui-shared-pill ${roleFilter === 'all' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('all')}
          >
            <span>全部 ({docs.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={roleFilter === 'editor'}
            class={`nui-shared-pill ${roleFilter === 'editor' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('editor')}
          >
            <EditIcon size={13} />
            <span>可編輯 ({editorCount})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={roleFilter === 'viewer'}
            class={`nui-shared-pill ${roleFilter === 'viewer' ? 'nui-shared-pill--active' : ''}`}
            onClick={() => setRoleFilter('viewer')}
          >
            <EyeIcon size={13} />
            <span>僅限閱讀 ({viewerCount})</span>
          </button>
        </div>

        <div class="nui-shared-toolbar__right">
          <div class="nui-shared-search-wrap">
            <SearchIcon size={15} class="nui-shared-search-icon" />
            <input
              type="text"
              class="nui-shared-search-input"
              placeholder="搜尋標題、內文或分享者..."
              aria-label="搜尋與我共享的文件"
              value={searchKeyword}
              onInput={(e) => setSearchKeyword((e.target as HTMLInputElement).value)}
            />
            {searchKeyword && (
              <button
                type="button"
                class="nui-shared-search-clear"
                aria-label="清除搜尋關鍵字"
                onClick={() => setSearchKeyword('')}
              >
                <CloseIcon size={13} />
              </button>
            )}
          </div>

          <div class="nui-shared-view-toggle" role="group" aria-label="檢視模式切換">
            <button
              type="button"
              class={`nui-shared-view-toggle__btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              title="網格卡片視圖"
              aria-label="網格卡片視圖"
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
            >
              <GridViewIcon />
            </button>
            <button
              type="button"
              class={`nui-shared-view-toggle__btn ${viewMode === 'list' ? 'is-active' : ''}`}
              title="清單列表視圖"
              aria-label="清單列表視圖"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              <OutlineListIcon size={15} />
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
              <UsersIcon size={34} />
            </div>
            <h3 class="nui-shared-empty__title">
              {searchKeyword || roleFilter !== 'all'
                ? '未找到符合條件的共享文件'
                : '尚無與您共享的文件'}
            </h3>
            <p class="nui-shared-empty__desc">
              {searchKeyword || roleFilter !== 'all' ? (
                <span>請嘗試更換搜尋關鍵字，或切換上方「全部」篩選標籤。</span>
              ) : (
                <span>
                  當其他使用者透過「分享」將文件邀請您 ({currentUser.value?.email || '當前帳號'})
                  協作，或團隊成員在共享工作區建立文件時，這些可編輯或閱讀的文件都會自動出現在此處。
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
            {filteredDocs.map((doc) => {
              const avatarTone = getOwnerAvatarTone(doc.ownerEmail);
              const ownerInitial = (doc.ownerName || doc.ownerEmail || 'U').trim()[0]?.toUpperCase() || 'U';
              return (
                <div
                  key={doc.id}
                  role="button"
                  tabIndex={0}
                  class="nui-shared-card"
                  onClick={() => handleOpenDoc(doc)}
                  onKeyDown={(e) => handleRowKeyDown(e as unknown as KeyboardEvent, doc)}
                >
                  <div class="nui-shared-card__top">
                    {renderRoleBadge(doc.myRole)}
                    <span class="nui-shared-card__time">{formatRelativeTime(doc.updatedAt)}</span>
                  </div>

                  <h3 class="nui-shared-card__title" title={doc.title}>
                    {doc.title || '無標題文件'}
                  </h3>

                  <p class="nui-shared-card__excerpt">
                    {doc.excerpt || '點擊以檢視文檔內容...'}
                  </p>

                  <div class="nui-shared-card__footer">
                    <div class="nui-shared-owner-info" title={`擁有者：${doc.ownerEmail}`}>
                      <span
                        class={`nui-shared-avatar-bubble nui-shared-avatar-bubble--tone-${avatarTone}`}
                      >
                        {ownerInitial}
                      </span>
                      <span class="nui-shared-owner-name">
                        {doc.ownerName || doc.ownerEmail}
                      </span>
                    </div>
                    {doc.workspaceName && (
                      <span
                        class="nui-shared-ws-tag"
                        title={`所屬空間：${doc.workspaceName}`}
                      >
                        {doc.workspaceName}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* CSS Grid 響應式清單列表視圖（零 inline 寬度，手機自動轉雙行緊湊卡片） */
          <div class="nui-shared-list" role="table" aria-label="與我共享文件清單">
            <div class="nui-shared-list__header" role="row">
              <span class="nui-shared-list__col nui-shared-list__col--title" role="columnheader">
                文檔標題
              </span>
              <span class="nui-shared-list__col nui-shared-list__col--role" role="columnheader">
                您的權限
              </span>
              <span class="nui-shared-list__col nui-shared-list__col--owner" role="columnheader">
                分享來源
              </span>
              <span
                class="nui-shared-list__col nui-shared-list__col--workspace"
                role="columnheader"
              >
                所屬空間
              </span>
              <span
                class="nui-shared-list__col nui-shared-list__col--updated"
                role="columnheader"
              >
                最後更新
              </span>
            </div>

            {filteredDocs.map((doc) => {
              const avatarTone = getOwnerAvatarTone(doc.ownerEmail);
              const ownerInitial = (doc.ownerName || doc.ownerEmail || 'U').trim()[0]?.toUpperCase() || 'U';
              return (
                <div
                  key={doc.id}
                  role="row"
                  tabIndex={0}
                  class="nui-shared-list-row"
                  onClick={() => handleOpenDoc(doc)}
                  onKeyDown={(e) => handleRowKeyDown(e as unknown as KeyboardEvent, doc)}
                >
                  <div class="nui-shared-list-row__title" role="cell">
                    <FileTextIcon size={15} class="nui-shared-list-row__doc-icon" />
                    <span class="nui-shared-list-row__title-text" title={doc.title}>
                      {doc.title || '無標題文件'}
                    </span>
                  </div>

                  <div class="nui-shared-list-row__role" role="cell">
                    {renderRoleBadge(doc.myRole)}
                  </div>

                  <div
                    class="nui-shared-list-row__owner"
                    role="cell"
                    title={`擁有者：${doc.ownerEmail}`}
                  >
                    <span
                      class={`nui-shared-avatar-bubble nui-shared-avatar-bubble--sm nui-shared-avatar-bubble--tone-${avatarTone}`}
                    >
                      {ownerInitial}
                    </span>
                    <span class="nui-shared-list-row__owner-text">
                      {doc.ownerName || doc.ownerEmail}
                    </span>
                  </div>

                  <div class="nui-shared-list-row__workspace" role="cell">
                    <span
                      class="nui-shared-ws-tag"
                      title={`所屬空間：${doc.workspaceName || '工作區'}`}
                    >
                      {doc.workspaceName || '工作區'}
                    </span>
                  </div>

                  <div class="nui-shared-list-row__updated" role="cell">
                    {formatRelativeTime(doc.updatedAt)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
