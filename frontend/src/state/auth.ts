import { signal } from '@preact/signals';
import { User } from '../types';
import { LocalDocStore } from '../services/idb';
import {
  workspaceMeta,
  currentDoc,
  currentDocRole,
  currentBacklinks,
  graphData,
  mindmapData,
  docBreadcrumbs,
  sharedDocsCache,
  clearBreadcrumbNavTarget,
  resetWorkspaceDocCaches,
} from './docs';
import {
  activeView,
  activeFolderId,
  activeTag,
  isSharedDocView,
  openTabs,
  activeTabId,
  showWorkspaceSettingsModal,
  showSettingsModal,
  showAISidebar,
  showShareModal,
  showExportModal,
} from './ui';

export const token = signal<string | null>(localStorage.getItem('nraft_token'));
export const currentUser = signal<User | null>(
  localStorage.getItem('nraft_user') ? JSON.parse(localStorage.getItem('nraft_user')!) : null
);
export const currentWorkspaceId = signal<string>(
  localStorage.getItem('nraft_ws') || 'default'
);
export const authNoticeMessage = signal<string | null>(null);

export function setAuthSession(newToken: string, user: User, wsId: string) {
  const prevToken = token.value;
  const prevWsId = currentWorkspaceId.value;
  const prevEmail = currentUser.value?.email?.toLowerCase();
  const nextEmail = user?.email?.toLowerCase();
  const isAccountChanged = Boolean(prevEmail && nextEmail && prevEmail !== nextEmail);
  const isWorkspaceChanged = prevWsId !== wsId;

  if (isAccountChanged) {
    LocalDocStore.clearAll();
  }
  if (isWorkspaceChanged || prevEmail !== nextEmail) {
    workspaceMeta.value = null;
    currentDoc.value = null;
    currentDocRole.value = 'owner';
    currentBacklinks.value = [];
    docBreadcrumbs.value = [];
    resetWorkspaceDocCaches();
    graphData.value = { nodes: [], links: [], backlinks: {} };
    mindmapData.value = null;
    clearBreadcrumbNavTarget();

    // 切換工作區或切換帳號時重置分頁、資料夾篩選與標籤狀態，避免殘留前一個工作區的無效 ID
    openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
    activeTabId.value = 'tab-all';
    activeFolderId.value = 'all';
    activeTag.value = null;
    try {
      localStorage.removeItem('nraft_active_folder_id');
      localStorage.removeItem('nraft_active_doc_id');
    } catch {
      // ignore storage errors
    }

    // 已登入狀態切換至不同工作區時清除殘留的舊空間 #doc= / #folder= Hash
    if (typeof window !== 'undefined' && prevToken && isWorkspaceChanged) {
      const hash = window.location.hash || '';
      if (hash.startsWith('#doc=') || hash.startsWith('#folder=')) {
        try {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch {
          window.location.hash = '';
        }
      }
    }
  }
  localStorage.setItem('nraft_token', newToken);
  localStorage.setItem('nraft_user', JSON.stringify(user));
  localStorage.setItem('nraft_ws', wsId);
  if (isSharedDocView.value) {
    currentDocRole.value = 'owner';
  }
  isSharedDocView.value = false;
  authNoticeMessage.value = null;
  token.value = newToken;
  currentUser.value = user;
  currentWorkspaceId.value = wsId;
}

export interface ClearAuthOptions {
  notice?: string | null;
  preserveDocHash?: boolean;
}

export function clearAuthSession(options?: ClearAuthOptions) {
  // 1. 先清除網址列殘留的 #doc=... / #folder=... / #view=... Hash，
  //    避免 token 清為 null 觸發 app.tsx useEffect(handleHashRoute) 時誤當成未登入訪客載入公開分享文檔頁
  if (typeof window !== 'undefined' && !options?.preserveDocHash) {
    if (window.location.hash) {
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch {
        window.location.hash = '';
      }
    }
  }

  // 2. 重置所有視圖、彈窗與分享檢視狀態，確保立即切回 <AuthPage />
  isSharedDocView.value = false;
  currentDoc.value = null;
  currentDocRole.value = 'owner';
  token.value = null;
  currentUser.value = null;
  currentWorkspaceId.value = 'default';
  workspaceMeta.value = null;
  currentBacklinks.value = [];
  docBreadcrumbs.value = [];
  sharedDocsCache.value = {};
  clearBreadcrumbNavTarget();
  graphData.value = { nodes: [], links: [], backlinks: {} };
  mindmapData.value = null;

  activeView.value = 'explorer';
  activeFolderId.value = 'all';
  activeTag.value = null;
  openTabs.value = [{ id: 'tab-all', title: '所有文件', type: 'all', closable: false }];
  activeTabId.value = 'tab-all';
  showWorkspaceSettingsModal.value = false;
  showSettingsModal.value = false;
  showAISidebar.value = false;
  showShareModal.value = false;
  showExportModal.value = false;
  authNoticeMessage.value = options?.notice ?? null;

  LocalDocStore.clearAll();
  localStorage.removeItem('nraft_token');
  localStorage.removeItem('nraft_user');
  localStorage.removeItem('nraft_ws');
  localStorage.removeItem('nraft_active_doc_id');
  localStorage.removeItem('nraft_active_folder_id');
  localStorage.removeItem('nraft_last_view');
}

// 監聽全域 API 401 失效事件：JWT 過期或簽章失效時自動清除殘留憑證並引導回登入頁
if (typeof window !== 'undefined') {
  window.addEventListener('nraft:unauthorized', (event: Event) => {
    const detail = (event as CustomEvent<{ message?: string; preserveDocHash?: boolean }>).detail;
    const hasResidualSession = Boolean(token.value || localStorage.getItem('nraft_token'));
    if (!hasResidualSession) {
      return;
    }
    clearAuthSession({
      notice: detail?.message || '登入憑證已過期或已失效，請重新登入以存取您的筆記',
      preserveDocHash: Boolean(detail?.preserveDocHash),
    });
  });
}
