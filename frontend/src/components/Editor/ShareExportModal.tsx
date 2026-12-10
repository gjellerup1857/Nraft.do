import { h } from 'preact';
import { useState, useEffect, useMemo } from 'preact/hooks';
import { Document, WorkspaceMember } from '../../types';
import { toastMessage } from '../../state/ui';
import { currentUser } from '../../state/auth';
import { currentDoc, workspaceMeta } from '../../state/docs';
import { ApiService } from '../../services/api';
import { LocalDocStore } from '../../services/idb';
import { detectDocumentSecrets } from '../../utils/secretDetector';
import {
  formatDocumentAsMarkdown,
  copyTextWithFallback,
  isSafeInlineUrl,
} from '../../utils/inlineMarkdown';
import {
  exportDocumentAsImage,
  exportDocumentAsMarkdown,
  exportDocumentAsTextBundle,
  exportDocumentAsWord,
  sanitizeExportFilename,
  triggerBlobDownload,
  triggerDocumentPrint,
} from '../../utils/docExport';
import {
  activeSlidesDoc,
  formatDocumentAsObsidianMarkdown,
  getActiveExportPluginActions,
  getPluginConfig,
  PluginExportContribution,
} from '../../state/plugins';
import { LineIcon } from '../Common/LineIcons';

interface ShareExportModalProps {
  document: Document;
  initialTab?: 'share' | 'export';
  readOnly?: boolean;
  onClose: () => void;
  onDocUpdated?: (doc: Document) => void;
  onDocUnpublished?: (docId: string) => void;
}

export function ShareExportModal({
  document,
  initialTab = 'share',
  readOnly = false,
  onClose,
  onDocUpdated,
  onDocUnpublished,
}: ShareExportModalProps) {
  const [activeTab, setActiveTab] = useState<'share' | 'export'>(
    initialTab === ('publish' as any) ? 'share' : initialTab
  );
  const [inviteEmail, setInviteEmail] = useState('');
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([]);

  // 決定文檔擁有者：優先取 document.ownerEmail，其次取當前登入者
  const ownerEmail = document.ownerEmail || currentUser.value?.email || 'owner@nraft.do';
  const ownerName = document.ownerEmail
    ? document.ownerEmail.split('@')[0]
    : (currentUser.value?.displayName || ownerEmail.split('@')[0]);

  // 單篇專屬額外受邀協作者
  const [collaborators, setCollaborators] = useState<Array<{ email: string; role: 'editor' | 'viewer'; name?: string }>>(
    document.collaborators || []
  );

  const [permission, setPermission] = useState<'collaborators_edit' | 'link_edit' | 'link_view'>(
    document.collaborationMode || 'collaborators_edit'
  );
  const [isPublicState, setIsPublicState] = useState<boolean>(Boolean(document.isPublic));
  const [publicUrlState, setPublicUrlState] = useState<string>(document.publicUrl || '');
  const [isUnpublishing, setIsUnpublishing] = useState(false);
  const [showStillPublicNotice, setShowStillPublicNotice] = useState(false);
  const [pendingPublicMode, setPendingPublicMode] = useState<'link_edit' | 'link_view' | null>(null);
  const [showPermissionMenu, setShowPermissionMenu] = useState(false);
  const [isExportingImage, setIsExportingImage] = useState(false);

  useEffect(() => {
    setPermission(document.collaborationMode || 'collaborators_edit');
    setIsPublicState(Boolean(document.isPublic));
    setPublicUrlState(document.publicUrl || '');
    setShowStillPublicNotice(false);
    setPendingPublicMode(null);
  }, [document.id, document.isPublic, document.publicUrl, document.collaborationMode]);

  const secretFindings = useMemo(
    () => (readOnly ? [] : detectDocumentSecrets(document)),
    [document, readOnly]
  );

  const isPublicDoc = Boolean(isPublicState);
  const isPubliclyPublished = Boolean(isPublicState && publicUrlState);
  const isLinkShared = permission === 'link_edit' || permission === 'link_view';
  const isPrivateDoc = !isPublicDoc && !isLinkShared;

  // 載入當前空間真實成員清單 (唯讀/訪客分享檢視無須查詢受保護成員清單)
  useEffect(() => {
    if (readOnly) return;
    const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
    ApiService.getWorkspaceMembers(wsId)
      .then((members) => {
        if (members && members.length > 0) {
          setWorkspaceMembers(members);
        }
      })
      .catch((err) => {
        console.warn('載入空間成員清單失敗:', err);
      });
  }, [document.id, readOnly]);

  // 1. 複製協作連結
  const handleCopyShareLink = () => {
    const url = `${window.location.origin}/#doc=${document.id}`;
    void copyTextWithFallback(url).then((ok) => {
      if (ok) {
        toastMessage.value = {
          text: isPrivateDoc
            ? '已複製內部協作連結（僅授權成員可存取）！'
            : '已複製多人協作連結至剪貼簿！',
          url,
        };
      } else {
        toastMessage.value = { text: '複製連結失敗，請手動複製網址列連結' };
      }
    });
  };

  const handleCopyPublicUrl = () => {
    if (!isPubliclyPublished || !publicUrlState) return;
    void copyTextWithFallback(publicUrlState).then((ok) => {
      if (ok) {
        toastMessage.value = { text: '已複製公開連結至剪貼簿！', url: publicUrlState };
      } else {
        toastMessage.value = { text: '複製公開連結失敗' };
      }
    });
  };

  // 取消對外公開存取（僅撤除公開頁面與未登入存取，文件本體完整保留）
  const handleUnpublishPublicAccess = async (): Promise<boolean> => {
    if (isUnpublishing || !isPublicDoc) return !isPublicDoc;
    const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
    setIsUnpublishing(true);
    try {
      const res = await ApiService.unpublishDoc(wsId, document.id);
      if (res && res.code !== undefined && res.code !== 0) {
        throw new Error(res.error || '取消公開失敗');
      }
      setIsPublicState(false);
      setPublicUrlState('');
      setShowStillPublicNotice(false);

      if (currentDoc.value?.id === document.id) {
        const nextDoc: Document = {
          ...currentDoc.value,
          isPublic: false,
          publicUrl: '',
          publicSlug: '',
        };
        currentDoc.value = nextDoc;
        LocalDocStore.putDoc(nextDoc).catch(() => {});
      }
      if (workspaceMeta.value?.docMeta?.[document.id]) {
        workspaceMeta.value = {
          ...workspaceMeta.value,
          docMeta: {
            ...workspaceMeta.value.docMeta,
            [document.id]: {
              ...workspaceMeta.value.docMeta[document.id],
              isPublic: false,
              publicUrl: '',
              publicSlug: '',
            },
          },
        };
      }
      onDocUnpublished?.(document.id);
      toastMessage.value = {
        text: '已取消公開存取，文件本體完整保留於工作區中',
      };
      return true;
    } catch (err: any) {
      toastMessage.value = {
        text: `取消公開失敗：${err?.message || '請稍後再試'}`,
      };
      return false;
    } finally {
      setIsUnpublishing(false);
    }
  };

  // 2. 邀請協作者 (支援直接賦予編輯內文權限)
  const handleSendInvite = (e: Event) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    if (
      collaborators.some((c) => c.email.toLowerCase() === email.toLowerCase()) ||
      workspaceMembers.some((m) => m.email.toLowerCase() === email.toLowerCase())
    ) {
      toastMessage.value = { text: `此協作者「${email}」已在成員名單中` };
      setInviteEmail('');
      return;
    }

    const newCollab = {
      email,
      role: 'editor' as const,
      name: email.split('@')[0],
    };
    const updated = [...collaborators, newCollab];
    setCollaborators(updated);
    const updatedDoc = {
      ...document,
      isPublic: isPublicState,
      publicUrl: publicUrlState,
      publicSlug: isPublicState ? document.publicSlug : '',
      collaborators: updated,
      collaborationMode: permission,
    };
    if (onDocUpdated) {
      onDocUpdated(updatedDoc);
    } else {
      const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
      ApiService.saveDoc(wsId, updatedDoc).catch((err) => console.error('保存協作者失敗', err));
    }
    toastMessage.value = { text: `已成功邀請「${email}」成為協作者，可編輯內文！` };
    setInviteEmail('');
  };

  const commitPermissionMode = (
    mode: 'collaborators_edit' | 'link_edit' | 'link_view',
    publicOverride?: { isPublic: boolean; publicUrl: string; publicSlug: string }
  ) => {
    const effectiveIsPublic = publicOverride ? publicOverride.isPublic : isPublicState;
    const effectivePublicUrl = publicOverride ? publicOverride.publicUrl : publicUrlState;
    const effectivePublicSlug = publicOverride
      ? publicOverride.publicSlug
      : effectiveIsPublic
      ? document.publicSlug
      : '';

    setPermission(mode);
    setShowPermissionMenu(false);
    setPendingPublicMode(null);
    setShowStillPublicNotice(mode === 'collaborators_edit' && effectiveIsPublic);
    const updatedDoc = {
      ...document,
      isPublic: effectiveIsPublic,
      publicUrl: effectivePublicUrl,
      publicSlug: effectivePublicSlug,
      collaborationMode: mode,
      collaborators,
    };
    if (onDocUpdated) {
      onDocUpdated(updatedDoc);
    } else {
      const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
      ApiService.saveDoc(wsId, updatedDoc).catch((err) => console.error('保存權限模式失敗', err));
    }
    toastMessage.value = {
      text:
        mode === 'collaborators_edit'
          ? effectiveIsPublic
            ? '已改為僅限受邀合作者；請再點「取消公開」以完全關閉外部存取'
            : '已設定：僅限有存取權限的合作者可編輯內文'
          : mode === 'link_edit'
          ? '已設定：任何知道連結的人皆可編輯內文 (多人協作)'
          : '已設定：任何知道連結的人皆僅供檢視 (唯讀)',
    };
  };

  // 3. 切換全域存取權限模式 (開啟公開連結前若偵測到疑似憑證，先彈出內嵌風險確認)
  const handleSetPermission = (mode: 'collaborators_edit' | 'link_edit' | 'link_view') => {
    if (
      (mode === 'link_edit' || mode === 'link_view') &&
      mode !== permission &&
      secretFindings.length > 0
    ) {
      setShowPermissionMenu(false);
      setPendingPublicMode(mode);
      return;
    }
    commitPermissionMode(mode);
  };

  // 一鍵收斂為完全私有（先完成 Unpublish 再以 isPublic=false 更新協作模式，杜絕亂序倒蓋回公開；絕不刪除文件）
  const handleMakeCompletelyPrivate = async () => {
    let stillPublic = isPublicDoc;
    if (isPublicDoc) {
      const unpublished = await handleUnpublishPublicAccess();
      if (!unpublished) {
        return;
      }
      stillPublic = false;
    }
    if (permission !== 'collaborators_edit') {
      commitPermissionMode('collaborators_edit', {
        isPublic: stillPublic,
        publicUrl: stillPublic ? publicUrlState : '',
        publicSlug: stillPublic ? document.publicSlug || '' : '',
      });
    }
  };


  // 4. 各種匯出動作
  const getFullMarkdown = () => formatDocumentAsMarkdown(document);

  const handleExportMarkdown = () => {
    const filename = exportDocumentAsMarkdown(document);
    toastMessage.value = { text: `Markdown 文件「${filename}」已下載` };
  };

  const handleExportWord = () => {
    const filename = exportDocumentAsWord(document);
    toastMessage.value = { text: `MS Word 文件「${filename}」已下載` };
  };

  const handleExportTextBundle = () => {
    const filename = exportDocumentAsTextBundle(document);
    toastMessage.value = { text: `TextBundle 封裝檔「${filename}」已下載` };
  };

  const handleExportImage = async () => {
    if (isExportingImage) return;
    setIsExportingImage(true);
    toastMessage.value = { text: '正在產生純淨文件長圖...' };
    try {
      const result = await exportDocumentAsImage(document);
      toastMessage.value = {
        text: `文件圖片「${result.filename}」已下載`,
      };
    } catch (err) {
      console.error('匯出圖片失敗:', err);
      toastMessage.value = { text: '圖片匯出失敗，請稍後再試' };
    } finally {
      setIsExportingImage(false);
    }
  };

  const handleExportPDF = () => {
    // 關閉彈窗並清空提示訊息，避免彈窗或 Toast 殘留至列印／另存為 PDF 預覽中
    triggerDocumentPrint(document, {
      onBeforePrint: () => {
        toastMessage.value = null;
        onClose();
      },
    });
  };

  const handleCopyAll = () => {
    const text = getFullMarkdown();
    void copyTextWithFallback(text).then((ok) => {
      if (ok) {
        toastMessage.value = { text: '已複製整份筆記文字！' };
      } else {
        toastMessage.value = { text: '複製失敗，請檢查瀏覽器剪貼簿權限' };
      }
    });
  };

  const handlePluginExportAction = async (action: PluginExportContribution) => {
    if (action.actionType === 'slides') {
      activeSlidesDoc.value = document;
      onClose();
      return;
    }

    if (action.actionType === 'obsidian') {
      const cfg = getPluginConfig('obsidian-bi-directional-export');
      const obsidianMd = formatDocumentAsObsidianMarkdown(
        document,
        cfg.includeFrontmatter !== false
      );
      const safeName = sanitizeExportFilename(document.title, '未命名頁面');
      const filename = `${safeName}.obsidian.md`;
      triggerBlobDownload(
        new Blob([obsidianMd], { type: 'text/markdown;charset=utf-8' }),
        filename
      );
      toastMessage.value = { text: `已匯出 Obsidian Vault 雙向連結檔案「${filename}」` };
      return;
    }

    if (action.actionType === 'webhook') {
      const targetUrl = (action.webhookUrl || '').trim();
      if (!targetUrl) {
        toastMessage.value = {
          text: '請先至「工作區設定 ＞ 整合與插件市場」配置目標 Webhook URL',
        };
        return;
      }
      const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
      toastMessage.value = { text: '正在透過後端安全代理推送至 Webhook...' };
      try {
        const res = await ApiService.triggerPluginWebhook(wsId, {
          pluginId: action.pluginId,
          webhookUrl: targetUrl,
          webhookSecret: action.webhookSecret,
          title: document.title || '未命名頁面',
          docId: document.id,
          workspaceId: wsId,
          markdown: getFullMarkdown(),
          blocks: document.blocks,
        });
        toastMessage.value = {
          text: `Webhook 推送成功 (HTTP ${res.statusCode || 200} · ${res.durationMs ?? 0}ms)`,
        };
      } catch (err: any) {
        toastMessage.value = {
          text: `Webhook 推送失敗：${err?.message || '請檢查目標網址'}`,
        };
      }
    }
  };

  const activeExportPlugins = getActiveExportPluginActions();

  return (
    <div class="nui-modal-overlay" onClick={onClose}>
      <div class="nui-share-modal-card" onClick={(e) => e.stopPropagation()}>
        {/* 頂部分段控制器 (對標附圖 3: 分享 | 匯出，移除發佈) */}
        <div class="nui-modal-segmented-control">
          <button
            class={`segment-tab-btn ${activeTab === 'share' ? 'active' : ''}`}
            onClick={() => setActiveTab('share')}
          >
            分享
          </button>
          <button
            class={`segment-tab-btn ${activeTab === 'export' ? 'active' : ''}`}
            onClick={() => setActiveTab('export')}
          >
            匯出
          </button>
        </div>

        {/* ============================================================== */}
        {/* 分頁 1: 分享 (對標截圖 1，唯讀分享訪客顯示乾淨複製連結視圖) */}
        {/* ============================================================== */}
        {activeTab === 'share' && readOnly && (
          <div class="nui-modal-tab-content">
            <div class="nui-share-header">
              <div class="nui-share-title-row">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                </span>
                <span class="title">分享此文件</span>
              </div>
              <div class="nui-share-subtitle">
                目前為唯讀檢視模式，您可以複製文件連結或切換至「匯出」分頁列印與下載檔案
              </div>
            </div>
            <div class="nui-share-actions-row">
              <button class="nui-primary-blue-btn" onClick={handleCopyShareLink}>
                複製連結
              </button>
            </div>
          </div>
        )}

        {activeTab === 'share' && !readOnly && (
          <div class="nui-modal-tab-content">
            <div class="nui-share-header">
              <div class="nui-share-title-row">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                </span>
                <span class="title">邀請協作</span>
              </div>
              <div class="nui-share-subtitle">
                {isPrivateDoc
                  ? '目前為私有文件，僅工作區成員與受邀協作者可存取'
                  : '持有連結的人可依權限檢視或協作此文件'}
              </div>
            </div>

            <div
              class={`nui-share-privacy-status ${isPrivateDoc ? 'nui-share-privacy-status--private' : 'nui-share-privacy-status--shared'}`}
              data-testid="share-privacy-status"
              data-privacy-state={isPrivateDoc ? 'private' : isPublicDoc ? 'public' : 'link'}
            >
              <span class="privacy-dot" aria-hidden="true" />
              <span class="privacy-label">
                {isPrivateDoc
                  ? '私有狀態：未公開，外部訪客無法存取'
                  : isPublicDoc
                  ? '已開放公開存取（未登入訪客可檢視）'
                  : permission === 'link_edit'
                  ? '連結協作中：任何知道連結的人皆可編輯'
                  : '連結唯讀中：任何知道連結的人皆可檢視'}
              </span>
              {isPublicDoc && !isPubliclyPublished && (
                <button
                  type="button"
                  class="nui-share-unpublish-btn"
                  data-testid="share-unpublish-btn"
                  disabled={isUnpublishing}
                  onClick={() => {
                    void handleUnpublishPublicAccess();
                  }}
                >
                  {isUnpublishing ? '處理中...' : '取消公開'}
                </button>
              )}
            </div>

            {isPubliclyPublished && publicUrlState && (
              <div class="nui-share-public-url-box" data-testid="share-public-url-box">
                {isSafeInlineUrl(publicUrlState) ? (
                  <a
                    href={publicUrlState}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="public-url-link"
                  >
                    {publicUrlState}
                  </a>
                ) : (
                  <span class="public-url-link">{publicUrlState}</span>
                )}
                <div class="public-url-actions">
                  <button
                    type="button"
                    class="public-url-copy-btn"
                    onClick={handleCopyPublicUrl}
                  >
                    複製公開連結
                  </button>
                  <button
                    type="button"
                    class="nui-share-unpublish-btn"
                    data-testid="share-unpublish-btn"
                    disabled={isUnpublishing}
                    onClick={() => {
                      void handleUnpublishPublicAccess();
                    }}
                  >
                    {isUnpublishing ? '處理中...' : '取消公開'}
                  </button>
                </div>
              </div>
            )}

            {showStillPublicNotice && isPublicDoc && (
              <div class="nui-share-still-public-notice" data-testid="share-still-public-notice" role="status">
                <span>
                  此文件仍處於公開存取狀態，未登入訪客仍可閱讀。點右側按鈕即可完全轉為私有（<strong>文件本體會完整保留，不會消失</strong>）。
                </span>
                <button
                  type="button"
                  class="nui-share-unpublish-btn"
                  disabled={isUnpublishing}
                  onClick={() => {
                    void handleUnpublishPublicAccess();
                  }}
                >
                  {isUnpublishing ? '處理中...' : '立即取消公開'}
                </button>
              </div>
            )}

            {secretFindings.length > 0 && !isPrivateDoc && (
              <div class="nui-share-secret-warning" data-testid="share-secret-warning" role="alert">
                <div class="nui-share-secret-warning__header">
                  <strong>⚠️ 偵測到疑似憑證或工作階段設定指令（{secretFindings.length} 處）</strong>
                  <button
                    type="button"
                    class="nui-share-unpublish-btn"
                    data-testid="share-secret-make-private-btn"
                    disabled={isUnpublishing}
                    onClick={() => {
                      void handleMakeCompletelyPrivate();
                    }}
                  >
                    {isUnpublishing ? '處理中...' : '立即轉回私有'}
                  </button>
                </div>
                <div class="nui-share-secret-warning__desc">
                  此文件目前對外公開。若為真實憑證，請先轉回私有（文件不會刪除）、移除內容並至「工作區設定 ＞ 帳號」撤銷工作階段憑證。
                </div>
                <ul class="nui-share-secret-warning__list">
                  {secretFindings.slice(0, 3).map((item, i) => (
                    <li key={`${item.ruleId}-${item.blockIndex}-${i}`}>
                      <span class="secret-badge">{item.label}</span>
                      <code>{item.maskedSnippet}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {pendingPublicMode && secretFindings.length > 0 && (
              <div class="nui-share-secret-confirm" data-testid="share-secret-confirm" role="alertdialog" aria-label="開放公開連結前安全確認">
                <div class="nui-share-secret-confirm__title">
                  ⚠️ 文件疑似包含敏感憑證指令，確定要開放給任何持連結者嗎？
                </div>
                <ul class="nui-share-secret-warning__list">
                  {secretFindings.slice(0, 3).map((item, i) => (
                    <li key={`pending-${item.ruleId}-${item.blockIndex}-${i}`}>
                      <span class="secret-badge">{item.label}</span>
                      <code>{item.maskedSnippet}</code>
                    </li>
                  ))}
                </ul>
                <div class="nui-share-secret-confirm__actions">
                  <button
                    type="button"
                    class="nui-share-secret-cancel-btn"
                    data-testid="share-secret-confirm-cancel"
                    onClick={() => setPendingPublicMode(null)}
                  >
                    取消（保持私有）
                  </button>
                  <button
                    type="button"
                    class="nui-share-secret-proceed-btn"
                    data-testid="share-secret-confirm-proceed"
                    onClick={() => commitPermissionMode(pendingPublicMode)}
                  >
                    確認為範例，仍要開放
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleSendInvite} class="nui-invite-form">
              <input
                type="email"
                placeholder="新增電子郵件以邀請 (按 Enter 發送)"
                value={inviteEmail}
                onInput={(e) => setInviteEmail((e.target as HTMLInputElement).value)}
                class="nui-invite-input"
              />
            </form>

            <div class="nui-share-actions-row">
              <div class="nui-perm-dropdown-wrap">
                <button
                  class="nui-perm-btn"
                  onClick={() => setShowPermissionMenu(!showPermissionMenu)}
                >
                  <span class="lock-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                    {permission === 'collaborators_edit' ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                    ) : permission === 'link_edit' ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10" />
                        <line x1="2" y1="12" x2="22" y2="12" />
                        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                  </span>
                  <span class="text">
                    {permission === 'collaborators_edit'
                      ? '僅限有存取權限的合作者'
                      : permission === 'link_edit'
                      ? '任何知道連結的人皆可編輯'
                      : '任何知道連結的人皆可檢視'}
                  </span>
                  <span class="chevron">⌵</span>
                </button>

                {showPermissionMenu && (
                  <div class="nui-perm-menu">
                    <div
                      class={`perm-option ${permission === 'collaborators_edit' ? 'selected' : ''}`}
                      onClick={() => handleSetPermission('collaborators_edit')}
                    >
                      僅限有存取權限的合作者 (可編輯內文)
                    </div>
                    <div
                      class={`perm-option ${permission === 'link_edit' ? 'selected' : ''}`}
                      onClick={() => handleSetPermission('link_edit')}
                    >
                      任何知道連結的人皆可編輯 (多人協作)
                    </div>
                    <div
                      class={`perm-option ${permission === 'link_view' ? 'selected' : ''}`}
                      onClick={() => handleSetPermission('link_view')}
                    >
                      任何知道連結的人皆可檢視 (唯讀)
                    </div>
                  </div>
                )}
              </div>

              <button class="nui-primary-blue-btn" onClick={handleCopyShareLink}>
                複製連結
              </button>
            </div>

            {/* 協作者清單 */}
            <div class="nui-collab-section">
              <div class="nui-collab-section__title">
                已授權的協作者名單 ({
                  (workspaceMembers.length > 0 ? workspaceMembers.length : 1) + collaborators.length
                })：
              </div>
              <div class="nui-collab-items-list">
                {/* 1. 空間層級成員名單 (空間內全員均具備文件檢視或編輯權限) */}
                {workspaceMembers.length > 0 ? (
                  workspaceMembers.map((m) => (
                    <div key={m.email} class="nui-collab-item-row">
                      <div class="collab-item-left">
                        <span class="collab-avatar-bubble" style={{ backgroundColor: m.role === 'owner' ? '#10b981' : '#3b82f6' }}>
                          {(m.name || m.email)[0].toUpperCase()}
                        </span>
                        <div class="collab-text-info">
                          <span class="collab-display-name">
                            {m.name || m.email.split('@')[0]}
                            {m.role === 'owner' ? (
                              <span class="collab-badge collab-badge--owner" style={{ marginLeft: '6px', fontSize: '11px', color: '#10b981', fontWeight: 600 }}>空間擁有者</span>
                            ) : (
                              <span class="collab-badge collab-badge--member" style={{ marginLeft: '6px', fontSize: '11px', color: '#3b82f6' }}>空間成員</span>
                            )}
                          </span>
                          <span class="collab-email-address">{m.email}</span>
                        </div>
                      </div>
                      <div class="collab-item-right">
                        <span class="nui-perm-pill-badge" style={{ fontSize: '12px', color: '#4b5563', padding: '4px 8px', background: '#f3f4f6', borderRadius: '4px' }}>
                          {m.role === 'owner' || m.role === 'editor' ? '可編輯內文' : '僅供檢視'}
                        </span>
                      </div>
                    </div>
                  ))
                ) : (
                  /* 單人空間預設文檔擁有者 */
                  <div class="nui-collab-item-row">
                    <div class="collab-item-left">
                      <span class="collab-avatar-bubble" style={{ backgroundColor: '#10b981' }}>
                        {ownerName[0].toUpperCase()}
                      </span>
                      <div class="collab-text-info">
                        <span class="collab-display-name">
                          {ownerName}
                          <span class="collab-badge collab-badge--owner" style={{ marginLeft: '6px', fontSize: '11px', color: '#10b981', fontWeight: 600 }}>擁有者</span>
                        </span>
                        <span class="collab-email-address">{ownerEmail}</span>
                      </div>
                    </div>
                    <div class="collab-item-right">
                      <span class="nui-perm-pill-badge" style={{ fontSize: '12px', color: '#4b5563', padding: '4px 8px', background: '#f3f4f6', borderRadius: '4px' }}>
                        可編輯內文
                      </span>
                    </div>
                  </div>
                )}

                {/* 2. 單篇文件專屬受邀協作者 */}
                {collaborators.map((c, idx) => (
                  <div key={c.email} class="nui-collab-item-row">
                    <div class="collab-item-left">
                      <span class="collab-avatar-bubble">
                        {c.email[0].toUpperCase()}
                      </span>
                      <div class="collab-text-info">
                        <span class="collab-display-name">
                          {c.name || c.email}
                          <span class="collab-badge collab-badge--external" style={{ marginLeft: '6px', fontSize: '11px', color: '#8b5cf6' }}>文件協作者</span>
                        </span>
                        <span class="collab-email-address">{c.email}</span>
                      </div>
                    </div>
                    <div class="collab-item-right">
                      <select
                        class="nui-collab-role-select"
                        value={c.role}
                        onChange={(e) => {
                          const newRole = (e.target as HTMLSelectElement).value as 'editor' | 'viewer';
                          const updated = [...collaborators];
                          updated[idx].role = newRole;
                          setCollaborators(updated);
                          const updatedDoc = {
                            ...document,
                            isPublic: isPublicState,
                            publicUrl: publicUrlState,
                            publicSlug: isPublicState ? document.publicSlug : '',
                            collaborators: updated,
                          };
                          if (onDocUpdated) {
                            onDocUpdated(updatedDoc);
                          } else {
                            const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
                            ApiService.saveDoc(wsId, updatedDoc).catch((err) => console.error(err));
                          }
                          toastMessage.value = {
                            text: `已更新 ${c.email} 的權限為「${newRole === 'editor' ? '可編輯內文' : '僅供檢視'}」`,
                          };
                        }}
                      >
                        <option value="editor">可編輯內文</option>
                        <option value="viewer">僅供檢視</option>
                      </select>
                      <button
                        class="nui-collab-delete-btn"
                        onClick={() => {
                          const updated = collaborators.filter((_, i) => i !== idx);
                          setCollaborators(updated);
                          const updatedDoc = {
                            ...document,
                            isPublic: isPublicState,
                            publicUrl: publicUrlState,
                            publicSlug: isPublicState ? document.publicSlug : '',
                            collaborators: updated,
                          };
                          if (onDocUpdated) {
                            onDocUpdated(updatedDoc);
                          } else {
                            const wsId = document.workspaceId || localStorage.getItem('nraft_ws') || 'default';
                            ApiService.saveDoc(wsId, updatedDoc).catch((err) => console.error(err));
                          }
                          toastMessage.value = { text: `已移除協作者 ${c.email}` };
                        }}
                        title="移除此協作者"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div class="nui-modal-footer-link">
              <span class="info-icon">ⓘ</span>
              <span class="link-text">分享如何運作？</span>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* 分頁 2: 匯出 (對標截圖 3) */}
        {/* ============================================================== */}
        {activeTab === 'export' && (
          <div class="nui-modal-tab-content nui-export-options-list">
            <div class="nui-export-item" data-export-action="pdf" onClick={handleExportPDF}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                </span>
                <span class="label">PDF</span>
              </div>
            </div>

            <div class="nui-export-item" data-export-action="print" onClick={handleExportPDF}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="6 9 6 2 18 2 18 9" />
                    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                    <rect x="6" y="14" width="12" height="8" />
                  </svg>
                </span>
                <span class="label">列印</span>
              </div>
            </div>

            <div
              class={`nui-export-item ${isExportingImage ? 'is-loading' : ''}`}
              data-export-action="image"
              onClick={() => {
                void handleExportImage();
              }}
            >
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <circle cx="8.5" cy="8.5" r="1.5" />
                    <polyline points="21 15 16 10 5 21" />
                  </svg>
                </span>
                <span class="label">{isExportingImage ? '正在匯出圖片...' : '圖片'}</span>
              </div>
            </div>

            <div class="nui-export-item" data-export-action="markdown" onClick={handleExportMarkdown}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="4 7 4 4 20 4 20 7" />
                    <line x1="9" y1="20" x2="15" y2="20" />
                    <line x1="12" y1="4" x2="12" y2="20" />
                  </svg>
                </span>
                <span class="label">Markdown</span>
              </div>
            </div>

            <div class="nui-export-item" data-export-action="word" onClick={handleExportWord}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                    <line x1="16" y1="13" x2="8" y2="13" />
                    <line x1="16" y1="17" x2="8" y2="17" />
                  </svg>
                </span>
                <span class="label">MS Word</span>
              </div>
            </div>

            <div
              class="nui-export-item"
              data-export-action="textbundle"
              onClick={handleExportTextBundle}
            >
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="16.5" y1="9.4" x2="7.5" y2="4.21" />
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                    <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                    <line x1="12" y1="22.08" x2="12" y2="12" />
                  </svg>
                </span>
                <span class="label">TextBundle</span>
              </div>
            </div>

            <div class="nui-export-item" data-export-action="copy" onClick={handleCopyAll}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </span>
                <span class="label">複製</span>
              </div>
            </div>

            <div class="nui-export-item" data-export-action="copy-link" onClick={handleCopyShareLink}>
              <div class="item-left">
                <span class="icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                </span>
                <span class="label">複製連結</span>
              </div>
            </div>

            {activeExportPlugins.length > 0 && (
              <div
                class="nui-export-plugin-section"
                data-testid="share-export-plugin-actions"
                style={{
                  marginTop: '10px',
                  paddingTop: '10px',
                  borderTop: '1px solid rgba(148, 163, 184, 0.2)',
                }}
              >
                <div
                  style={{
                    fontSize: '0.73rem',
                    fontWeight: 700,
                    color: '#10b981',
                    padding: '4px 12px 6px',
                    letterSpacing: '0.04em',
                  }}
                >
                  插件市場擴充動作
                </div>
                {activeExportPlugins.map((action) => (
                  <div
                    key={action.id}
                    class="nui-export-item"
                    data-export-action={action.id}
                    data-testid={`export-plugin-action-${action.pluginId}`}
                    onClick={() => {
                      void handlePluginExportAction(action);
                    }}
                  >
                    <div class="item-left" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span class="icon" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><LineIcon value={action.iconText} size={16} /></span>
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span class="label" style={{ fontWeight: 600 }}>{action.label}</span>
                        <span style={{ fontSize: '0.72rem', opacity: 0.68 }}>{action.subtitle}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
