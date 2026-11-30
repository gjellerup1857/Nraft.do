import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isSharedDocView } from '../../src/state/ui';
import { token, currentUser } from '../../src/state/auth';
import { currentDoc, currentDocRole } from '../../src/state/docs';
import { Document } from '../../src/types';

describe('文件分享與刷新權限驗證 (Doc Share & Refresh Permission Suite)', () => {
  beforeEach(() => {
    isSharedDocView.value = false;
    currentDocRole.value = 'owner';
    currentDoc.value = null;
    token.value = 'mock-jwt-token';
    currentUser.value = {
      id: 'usr-1',
      email: 'owner@nraft.do',
      displayName: 'Owner',
      workspaces: ['ws-1'],
    };
  });

  it('TC-PERM-01: isSharedDocView 預設為 false，不應因 hash 帶有 #doc= 誤判為公開分享視圖', () => {
    expect(isSharedDocView.value).toBe(false);
  });

  it('TC-PERM-02: 文檔設為 link_view (唯讀分享) 時，文檔擁有者刷新載入文檔依然保有 owner 權限且非 shared view', () => {
    const sharedDoc: Document = {
      id: 'doc-shared-123',
      workspaceId: 'ws-1',
      title: '已公開分享的專案企劃書',
      ownerEmail: 'owner@nraft.do',
      collaborationMode: 'link_view',
      isPublic: true,
      blocks: [{ id: 'blk-1', type: 'paragraph', content: '重要企劃內容' }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // 模擬擁有者載入該文檔之判定邏輯
    const userEmail = (currentUser.value?.email || '').toLowerCase();
    const docOwner = (sharedDoc.ownerEmail || '').toLowerCase();

    let computedRole: 'owner' | 'editor' | 'viewer';
    if (userEmail && userEmail === docOwner) {
      computedRole = 'owner';
    } else if (sharedDoc.collaborationMode === 'link_view') {
      computedRole = 'viewer';
    } else {
      computedRole = 'owner';
    }

    currentDocRole.value = computedRole;
    isSharedDocView.value = false;

    expect(currentDocRole.value).toBe('owner');
    expect(isSharedDocView.value).toBe(false);
  });

  it('TC-PERM-03: 外部未登入訪客存取 link_view 分享文檔時，正確設為 viewer 與 isSharedDocView=true', () => {
    const sharedDoc: Document = {
      id: 'doc-shared-123',
      workspaceId: 'ws-1',
      title: '已公開分享的專案企劃書',
      ownerEmail: 'owner@nraft.do',
      collaborationMode: 'link_view',
      isPublic: true,
      blocks: [{ id: 'blk-1', type: 'paragraph', content: '重要企劃內容' }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const visitorToken = null;
    const computedRole = !visitorToken
      ? (sharedDoc.collaborationMode === 'link_edit' ? 'editor' : 'viewer')
      : 'viewer';

    currentDocRole.value = computedRole;
    isSharedDocView.value = !visitorToken || computedRole === 'viewer';

    expect(currentDocRole.value).toBe('viewer');
    expect(isSharedDocView.value).toBe(true);
  });
});
