import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import { SharedWithMeView } from '../../src/components/Shared/SharedWithMeView';
import { ApiService } from '../../src/services/api';
import { SharedDocItem } from '../../src/types';
import { mountComponent, waitNextTick } from '../test_helpers';

describe('與我共享 (Shared with me) 功能端到端測試套件', () => {
  let unmountFn: (() => void) | null = null;

  const mockSharedDocs: SharedDocItem[] = [
    {
      id: 'doc-shared-1',
      workspaceId: 'ws-team-alpha',
      workspaceName: '研發團隊 A',
      title: 'Q4 產品藍圖與規格',
      ownerEmail: 'alice@company.com',
      ownerName: 'Alice',
      myRole: 'editor',
      collaborationMode: 'collaborators_edit',
      createdAt: 1710000000000,
      updatedAt: 1710000000000,
      excerpt: '這是 Q4 針對高併發服務與架構升級的完整規劃文件。',
    },
    {
      id: 'doc-shared-2',
      workspaceId: 'ws-team-beta',
      workspaceName: '行銷團隊 B',
      title: '品牌視覺識別手冊 (品牌指南)',
      ownerEmail: 'bob@marketing.com',
      ownerName: 'Bob',
      myRole: 'viewer',
      collaborationMode: 'link_view',
      createdAt: 1709000000000,
      updatedAt: 1709000000000,
      excerpt: '本手冊提供所有外部合作廠商之標準色彩與規範。',
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
  });

  it('TC-SHARED-01: 正確拉取並渲染被其他帳戶分享之可編輯與可閱讀文件', async () => {
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue(mockSharedDocs);
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(SharedWithMeView, { onSelectDoc })
    );
    unmountFn = unmount;

    await waitNextTick();
    await waitNextTick();

    expect(container.textContent).toContain('Q4 產品藍圖與規格');
    expect(container.textContent).toContain('品牌視覺識別手冊 (品牌指南)');
    expect(container.textContent).toContain('可編輯');
    expect(container.textContent).toContain('僅供閱讀');
    expect(container.querySelectorAll('.nui-shared-badge svg').length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).toContain('Alice');
    expect(container.textContent).toContain('研發團隊 A');
  });

  it('TC-SHARED-02: 權限篩選標籤（全部 / 可編輯 / 僅限閱讀）能精準過濾', async () => {
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue(mockSharedDocs);
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(SharedWithMeView, { onSelectDoc })
    );
    unmountFn = unmount;

    await waitNextTick();
    await waitNextTick();

    expect(container.textContent).toContain('Q4 產品藍圖與規格');

    // 點擊「可編輯」標籤
    const editorPill = Array.from(container.querySelectorAll('.nui-shared-pill')).find(
      (btn) => btn.textContent?.includes('可編輯')
    ) as HTMLButtonElement;
    expect(editorPill).toBeTruthy();
    editorPill.click();
    await waitNextTick();

    // 僅保留可編輯文件，僅限閱讀文件被隱藏
    expect(container.textContent).toContain('Q4 產品藍圖與規格');
    expect(container.textContent).not.toContain('品牌視覺識別手冊 (品牌指南)');

    // 點擊「僅限閱讀」標籤
    const viewerPill = Array.from(container.querySelectorAll('.nui-shared-pill')).find(
      (btn) => btn.textContent?.includes('僅限閱讀')
    ) as HTMLButtonElement;
    expect(viewerPill).toBeTruthy();
    viewerPill.click();
    await waitNextTick();

    // 僅保留閱讀文件
    expect(container.textContent).not.toContain('Q4 產品藍圖與規格');
    expect(container.textContent).toContain('品牌視覺識別手冊 (品牌指南)');
  });

  it('TC-SHARED-03: 點擊共享文檔卡片能精準呼叫 onSelectDoc 並帶入正確之 docId 與 workspaceId', async () => {
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue(mockSharedDocs);
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(SharedWithMeView, { onSelectDoc })
    );
    unmountFn = unmount;

    await waitNextTick();
    await waitNextTick();

    const cards = container.querySelectorAll('.nui-shared-card');
    expect(cards.length).toBe(2);

    // 點擊 Alice 分享的可編輯卡片 (第 1 張卡片)
    (cards[0] as HTMLElement).click();

    expect(onSelectDoc).toHaveBeenCalledTimes(1);
    expect(onSelectDoc).toHaveBeenCalledWith('doc-shared-1', 'ws-team-alpha');
  });

  it('TC-SHARED-04: 當無被他人分享的文檔時，呈現友善的空狀態提示卡片', async () => {
    vi.spyOn(ApiService, 'getSharedWithMeDocs').mockResolvedValue([]);
    const onSelectDoc = vi.fn();

    const { container, unmount } = mountComponent(
      h(SharedWithMeView, { onSelectDoc })
    );
    unmountFn = unmount;

    await waitNextTick();
    await waitNextTick();

    expect(container.textContent).toContain('尚無與您共享的文件');
  });
});
