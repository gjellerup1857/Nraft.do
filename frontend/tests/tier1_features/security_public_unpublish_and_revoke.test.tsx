import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import {
  mountComponent,
  waitNextTick,
  createMockDocument,
  createMockBlock,
} from '../test_helpers';
import { detectDocumentSecrets } from '../../src/utils/secretDetector';
import { ShareExportModal } from '../../src/components/Editor/ShareExportModal';
import { WorkspaceSettings } from '../../src/components/Settings/WorkspaceSettings';
import { ApiService } from '../../src/services/api';
import { LocalDocStore } from '../../src/services/idb';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { currentUser, token, currentWorkspaceId } from '../../src/state/auth';
import { settingsTargetMenu, toastMessage } from '../../src/state/ui';

describe('公開分享防洩密、取消公開閉環與單帳號工作階段撤銷測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    toastMessage.value = null;
    currentDoc.value = null;
    workspaceMeta.value = null;
    settingsTargetMenu.value = null;
    currentUser.value = {
      id: 'usr-sec-1',
      email: 'alice@example.com',
      workspaces: ['ws-sec-1'],
      createdAt: Date.now(),
    };
    currentWorkspaceId.value = 'ws-sec-1';
    token.value = 'mock-active-token';
    localStorage.setItem('nraft_token', 'mock-active-token');
    localStorage.setItem('nraft_ws', 'ws-sec-1');
    vi.spyOn(ApiService, 'getWorkspaceMembers').mockResolvedValue([]);
    vi.spyOn(LocalDocStore, 'putDoc').mockResolvedValue(undefined);
    vi.spyOn(LocalDocStore, 'clearAll').mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('TC-SEC-01: detectDocumentSecrets 可偵測工作階段憑證設定指令、JWT 與 API 金鑰且嚴格遮罩明文', () => {
    const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiJ1c3ItMTIzNDU2In0.SuperSecretSignatureValue987654';
    const fakeApiKey = 'sk-or-v1-abcdef1234567890abcdef1234567890';
    const doc = createMockDocument({
      title: '除錯筆記',
      blocks: [
        createMockBlock({
          id: 'b-jwt',
          type: 'code',
          content: `localStorage.setItem('nraft_token', '${fakeJwt}')`,
        }),
        createMockBlock({
          id: 'b-cookie',
          type: 'code',
          content: `document.cookie = "session_id=SecretSessionCookieVal998877; path=/"`,
        }),
        createMockBlock({
          id: 'b-table',
          type: 'table',
          content: '',
          meta: {
            tableData: [
              ['變數', '範例值'],
              ['OPENROUTER_KEY', fakeApiKey],
            ],
          },
        }),
      ],
    });

    const findings = detectDocumentSecrets(doc);
    expect(findings.length).toBeGreaterThanOrEqual(3);
    for (const f of findings) {
      // 絕不可在摘要中重貼完整機密明文
      expect(f.maskedSnippet).not.toContain('SuperSecretSignatureValue987654');
      expect(f.maskedSnippet).not.toContain('SecretSessionCookieVal998877');
      expect(f.maskedSnippet).not.toContain('abcdef1234567890abcdef1234567890');
      expect(f.maskedSnippet).toContain('••••');
    }

    // 正常純文字筆記不得誤報
    const cleanDoc = createMockDocument({
      title: '產品週報',
      blocks: [
        createMockBlock({
          id: 'b-clean',
          type: 'paragraph',
          content: '本週完成討論：登入流程需支援重新驗證與 Token 過期提示。',
        }),
      ],
    });
    expect(detectDocumentSecrets(cleanDoc)).toEqual([]);
  });

  it('TC-SEC-02: ShareExportModal 可一鍵取消公開並同步私有狀態，文件本體完整保留且不雙重呼叫 saveDoc', async () => {
    const unpublishSpy = vi
      .spyOn(ApiService, 'unpublishDoc')
      .mockResolvedValue({ code: 0, message: 'unpublished' });
    const saveSpy = vi.spyOn(ApiService, 'saveDoc').mockResolvedValue({} as any);
    const onDocUnpublished = vi.fn();

    const doc = createMockDocument({
      id: 'doc-pub-unpub-1',
      workspaceId: 'ws-sec-1',
      title: '已公開手冊',
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/doc-pub-unpub-1.html',
      publicSlug: 'doc-pub-unpub-1',
      collaborationMode: 'collaborators_edit',
      blocks: [createMockBlock({ id: 'b-keep', content: '這段正文取消公開後必須保留' })],
    });
    currentDoc.value = doc;
    workspaceMeta.value = {
      workspaceId: 'ws-sec-1',
      name: '個人空間',
      folders: [],
      docMeta: {
        [doc.id]: {
          id: doc.id,
          folderId: '',
          title: doc.title,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          isPublic: true,
          publicUrl: doc.publicUrl,
          publicSlug: doc.publicSlug,
        },
      },
    };

    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        onClose: vi.fn(),
        onDocUpdated: vi.fn(),
        onDocUnpublished,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const unpubBtn = container.querySelector('[data-testid="share-unpublish-btn"]') as HTMLButtonElement;
    expect(unpubBtn).not.toBeNull();
    unpubBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(unpublishSpy).toHaveBeenCalledWith('ws-sec-1', 'doc-pub-unpub-1');
    expect(saveSpy).not.toHaveBeenCalled();
    expect(onDocUnpublished).toHaveBeenCalledWith('doc-pub-unpub-1');

    // UI 立即轉回私有狀態，公開連結盒消失
    const statusBar = container.querySelector('[data-testid="share-privacy-status"]');
    expect(statusBar?.getAttribute('data-privacy-state')).toBe('private');
    expect(container.querySelector('[data-testid="share-public-url-box"]')).toBeNull();

    // 文件本體內容 100% 完整保留
    expect(currentDoc.value?.isPublic).toBe(false);
    expect(currentDoc.value?.blocks[0]?.content).toBe('這段正文取消公開後必須保留');
    expect(workspaceMeta.value?.docMeta[doc.id]?.isPublic).toBe(false);
  });

  it('TC-SEC-03: 私有筆記含疑似憑證時，開啟公開連結前須經內嵌風險確認且不洩漏明文', async () => {
    const onDocUpdated = vi.fn();
    const doc = createMockDocument({
      id: 'doc-secret-confirm',
      workspaceId: 'ws-sec-1',
      title: '本機測試指令',
      isPublic: false,
      collaborationMode: 'collaborators_edit',
      blocks: [
        createMockBlock({
          id: 'b-sec',
          type: 'code',
          content: `Authorization: Bearer VerySecretLiveBearerToken99887766`,
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        onClose: vi.fn(),
        onDocUpdated,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    // 打開權限下拉並點選「任何知道連結的人皆可檢視 (唯讀)」
    const permBtn = container.querySelector('.nui-perm-btn') as HTMLButtonElement;
    permBtn.click();
    await waitNextTick();

    const options = Array.from(container.querySelectorAll('.perm-option')) as HTMLElement[];
    const linkViewOpt = options.find((el) => el.textContent?.includes('皆可檢視'));
    expect(linkViewOpt).toBeDefined();
    linkViewOpt!.click();
    await waitNextTick();

    // 必須先攔截並彈出確認框，不可立即呼叫 onDocUpdated，且 DOM 不含完整明文
    expect(onDocUpdated).not.toHaveBeenCalled();
    const confirmBox = container.querySelector('[data-testid="share-secret-confirm"]');
    expect(confirmBox).not.toBeNull();
    expect(confirmBox!.textContent).not.toContain('VerySecretLiveBearerToken99887766');

    // 點「取消（保持私有）」後關閉確認框且仍保持私有
    const cancelBtn = container.querySelector('[data-testid="share-secret-confirm-cancel"]') as HTMLButtonElement;
    cancelBtn.click();
    await waitNextTick();
    expect(container.querySelector('[data-testid="share-secret-confirm"]')).toBeNull();
    expect(onDocUpdated).not.toHaveBeenCalled();

    // 再次嘗試並點「確認為範例，仍要開放」才放行
    permBtn.click();
    await waitNextTick();
    const linkViewOpt2 = Array.from(container.querySelectorAll('.perm-option')).find((el) =>
      el.textContent?.includes('皆可檢視')
    ) as HTMLElement;
    linkViewOpt2.click();
    await waitNextTick();

    const proceedBtn = container.querySelector('[data-testid="share-secret-confirm-proceed"]') as HTMLButtonElement;
    proceedBtn.click();
    await waitNextTick();
    expect(onDocUpdated).toHaveBeenCalledTimes(1);
    expect(onDocUpdated.mock.calls[0][0].collaborationMode).toBe('link_view');
  });

  it('TC-SEC-04: 已公開筆記含疑似憑證時顯示警示橫幅，點「立即轉回私有」會先取消公開再以 isPublic=false 關閉連結（防亂序競態）', async () => {
    const callOrder: string[] = [];
    const unpublishSpy = vi
      .spyOn(ApiService, 'unpublishDoc')
      .mockImplementation(async () => {
        callOrder.push('unpublish');
        return { code: 0, message: 'unpublished' };
      });
    const onDocUpdated = vi.fn(() => {
      callOrder.push('save');
    });
    const doc = createMockDocument({
      id: 'doc-pub-secret',
      workspaceId: 'ws-sec-1',
      title: '外洩風險筆記',
      isPublic: true,
      publicUrl: 'https://pub.nraft.do/doc-pub-secret.html',
      collaborationMode: 'link_view',
      blocks: [
        createMockBlock({
          id: 'b-sec',
          type: 'code',
          content: `export JWT_SECRET="MyProductionSuperSecretKey9999"`,
        }),
      ],
    });

    const { container, unmount } = mountComponent(
      h(ShareExportModal, {
        document: doc,
        onClose: vi.fn(),
        onDocUpdated,
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const warnBox = container.querySelector('[data-testid="share-secret-warning"]');
    expect(warnBox).not.toBeNull();
    expect(warnBox!.textContent).not.toContain('MyProductionSuperSecretKey9999');

    const makePrivBtn = container.querySelector('[data-testid="share-secret-make-private-btn"]') as HTMLButtonElement;
    makePrivBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(unpublishSpy).toHaveBeenCalledWith('ws-sec-1', 'doc-pub-secret');
    expect(onDocUpdated).toHaveBeenCalled();
    expect(callOrder).toEqual(['unpublish', 'save']);
    expect(onDocUpdated.mock.calls[0][0].collaborationMode).toBe('collaborators_edit');
    expect(onDocUpdated.mock.calls[0][0].isPublic).toBe(false);
    expect(onDocUpdated.mock.calls[0][0].publicUrl).toBe('');
    expect(container.querySelector('[data-testid="share-privacy-status"]')?.getAttribute('data-privacy-state')).toBe(
      'private'
    );
  });

  it('TC-SEC-05: WorkspaceSettings 帳號頁支援兩段確認撤銷所有裝置工作階段並保留筆記提示', async () => {
    vi.spyOn(ApiService, 'listWorkspaces').mockResolvedValue([]);
    const revokeSpy = vi
      .spyOn(ApiService, 'revokeAllSessions')
      .mockResolvedValue({ revoked: true, tokenVersion: 1 });
    const onClose = vi.fn();
    settingsTargetMenu.value = 'account';

    const { container, unmount } = mountComponent(
      h(WorkspaceSettings, {
        onClose,
        onSaveAiSettings: vi.fn(),
      })
    );
    unmountFn = unmount;
    await waitNextTick();

    const triggerBtn = container.querySelector('[data-testid="revoke-all-sessions-btn"]') as HTMLButtonElement;
    expect(triggerBtn).not.toBeNull();
    triggerBtn.click();
    await waitNextTick();

    const confirmDialog = container.querySelector('[data-testid="revoke-all-sessions-confirm"]');
    expect(confirmDialog).not.toBeNull();
    expect(confirmDialog!.textContent).toContain('完整保留');

    const confirmBtn = container.querySelector('[data-testid="revoke-all-sessions-confirm-btn"]') as HTMLButtonElement;
    confirmBtn.click();
    await waitNextTick();
    await waitNextTick();

    expect(revokeSpy).toHaveBeenCalledWith(false);
    expect(token.value).toBeNull();
    expect(onClose).toHaveBeenCalled();
  });
});
