import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import '../test_helpers';
import { AIAssistant } from '../../src/components/AI/AIAssistant';
import { ApiService } from '../../src/services/api';
import { loadLocalConversations } from '../../src/services/aiConversations';
import { currentUser, currentWorkspaceId, token } from '../../src/state/auth';
import { currentDoc, workspaceMeta } from '../../src/state/docs';
import { activeView, saveAiCustomConfig, showAISidebar } from '../../src/state/ui';

function createMockImageFile(name: string, type = 'image/png', sizeBytes = 64): File {
  const bytes = new Uint8Array(sizeBytes);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  return new File([bytes], name, { type });
}

async function waitForCondition(assertion: () => void, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      assertion();
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  throw lastErr || new Error('waitForCondition timed out');
}

function dispatchFileSelection(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, 'files', {
    value: files,
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('AI 助理圖片上傳、貼上、拖放與多模態送出驗收', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    localStorage.clear();
    vi.restoreAllMocks();

    currentWorkspaceId.value = 'ws-img-test';
    currentUser.value = { id: 'user-img-1', email: 'vision@nraft.test', workspaces: ['ws-img-test'] };
    token.value = 'jwt-img-token';
    activeView.value = 'editor';
    showAISidebar.value = true;

    saveAiCustomConfig({
      aiProvider: 'openrouter',
      aiBaseUrl: 'https://openrouter.ai/api/v1',
      aiKey: 'sk-or-vision-key',
      aiModel: 'openai/gpt-4o',
    });

    currentDoc.value = {
      id: 'doc-vision-1',
      workspaceId: 'ws-img-test',
      folderId: '',
      title: 'UI 設計評審筆記',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      blocks: [{ id: 'b1', type: 'paragraph', content: '設計評審規格' }],
    };

    workspaceMeta.value = {
      workspaceId: 'ws-img-test',
      name: '視覺測試工作區',
      folders: [],
      docMeta: {
        'doc-vision-1': { id: 'doc-vision-1', title: 'UI 設計評審筆記', updatedAt: Date.now() },
      },
    } as any;

    vi.spyOn(ApiService, 'listAIConversations').mockResolvedValue([]);
    vi.spyOn(ApiService, 'saveAIConversation').mockImplementation(async (_ws, conv) => conv);
    vi.spyOn(ApiService, 'markAIConversationOpened').mockResolvedValue(null);
    vi.spyOn(ApiService, 'deleteAIConversation').mockResolvedValue(true);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
    localStorage.clear();
    token.value = null;
    currentUser.value = null;
  });

  it('支援檔案選取上傳多張圖片、渲染帶 alt 的預覽縮圖並移除單張圖片', async () => {
    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    const fileInput = container.querySelector('[data-testid="ai-image-file-input"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const file1 = createMockImageFile('wireframe-1.png', 'image/png');
    const file2 = createMockImageFile('chart-2.jpg', 'image/jpeg');

    await act(async () => {
      dispatchFileSelection(fileInput, [file1, file2]);
    });

    await waitForCondition(() => {
      const pendingItems = container.querySelectorAll('.nraft-ai-assistant__pending-item');
      expect(pendingItems.length).toBe(2);
    });

    const imgs = container.querySelectorAll('[data-testid="ai-pending-images"] img');
    expect(imgs[0].getAttribute('alt')).toContain('wireframe-1.png');
    expect(imgs[1].getAttribute('alt')).toContain('chart-2.jpg');

    // 移除第一張圖，保留第二張
    const removeButtons = container.querySelectorAll('[data-testid="ai-pending-image-remove"]');
    await act(async () => {
      (removeButtons[0] as HTMLButtonElement).click();
    });

    await waitForCondition(() => {
      const remaining = container.querySelectorAll('.nraft-ai-assistant__pending-item');
      expect(remaining.length).toBe(1);
    });
  });

  it('支援無文字只傳圖片直接送出、渲染對話氣泡圖片與持久化，且接續第二輪追問攜帶歷史圖片', async () => {
    const streamSpy = vi.spyOn(ApiService, 'streamAIChat').mockImplementation(
      async (_ws, _payload, onChunk, onDone) => {
        onChunk('這張截圖顯示一個乾淨的系統架構圖。');
        onDone();
      }
    );

    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    const fileInput = container.querySelector('[data-testid="ai-image-file-input"]') as HTMLInputElement;
    const sendBtn = container.querySelector('.nraft-ai-assistant__send-btn') as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);

    const shot = createMockImageFile('architecture.png', 'image/png');
    await act(async () => {
      dispatchFileSelection(fileInput, [shot]);
    });

    await waitForCondition(() => {
      expect(sendBtn.disabled).toBe(false);
    });

    // 1. 不輸入文字直接點選發送圖片
    await act(async () => {
      sendBtn.click();
    });

    await waitForCondition(() => {
      expect(streamSpy).toHaveBeenCalledTimes(1);
    });

    const firstPayload = streamSpy.mock.calls[0][1];
    expect(firstPayload.prompt).toBe('');
    expect(firstPayload.images?.length).toBe(1);
    expect(firstPayload.images?.[0]).toMatch(/^data:image\/png;base64,/);

    // 驗證使用者氣泡顯示圖片網格且底部待上傳預覽已清空
    const bubbleImages = container.querySelectorAll('[data-testid="ai-msg-images"] img');
    expect(bubbleImages.length).toBe(1);
    expect(bubbleImages[0].getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(container.querySelector('[data-testid="ai-pending-images"]')).toBeNull();

    // 驗證純圖對話已成功儲存至本地對話紀錄（不因沒打字被過濾）
    const localConvs = loadLocalConversations('ws-img-test', 'user-img-1');
    expect(localConvs.length).toBe(1);
    expect(localConvs[0].title).toBe('圖片分析對話');
    expect(localConvs[0].messages.some((m) => m.role === 'user' && m.images?.length === 1)).toBe(true);

    // 2. 點擊氣泡內圖片可開啟原生預覽燈箱 <dialog>
    const imgBtn = container.querySelector('.nraft-ai-assistant__msg-img-btn') as HTMLButtonElement;
    await act(async () => {
      imgBtn.click();
    });
    const lightboxImg = container.querySelector('.nraft-ai-image-lightbox img');
    expect(lightboxImg).toBeTruthy();

    // 3. 第二輪純文字追問，驗證 history 正確帶回第一輪附圖 Data URL
    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    await act(async () => {
      textarea.value = '請指出其中資料庫節點在哪裡？';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      sendBtn.click();
    });

    await waitForCondition(() => {
      expect(streamSpy).toHaveBeenCalledTimes(2);
    });
    const secondPayload = streamSpy.mock.calls[1][1];
    expect(secondPayload.history?.[0]?.role).toBe('user');
    expect(secondPayload.history?.[0]?.images?.length).toBe(1);
    expect(secondPayload.history?.[0]?.images?.[0]).toMatch(/^data:image\/png;base64,/);
  });

  it('支援剪貼簿貼上圖片、拖放圖片上傳，並阻擋不安全 SVG 與超過 4 張圖片限制', async () => {
    await act(async () => {
      render(h(AIAssistant, {}), container);
    });

    const textarea = container.querySelector('.nraft-ai-assistant__textarea') as HTMLTextAreaElement;
    const aside = container.querySelector('.nraft-ai-assistant') as HTMLElement;

    // 1. 剪貼簿貼上截圖
    const pastedPng = createMockImageFile('pasted-shot.png', 'image/png');
    await act(async () => {
      const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as any;
      pasteEvent.clipboardData = {
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () => pastedPng,
          },
        ],
        files: [pastedPng],
      };
      textarea.dispatchEvent(pasteEvent);
    });

    await waitForCondition(() => {
      expect(container.querySelectorAll('.nraft-ai-assistant__pending-item').length).toBe(1);
    });

    // 2. 拖放不安全 SVG 圖片，應回報無障礙錯誤訊息且不加入預覽
    const badSvg = createMockImageFile('malicious.svg', 'image/svg+xml');
    await act(async () => {
      const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as any;
      dropEvent.dataTransfer = {
        types: ['Files'],
        items: [
          {
            kind: 'file',
            type: 'image/svg+xml',
            getAsFile: () => badSvg,
          },
        ],
        files: [badSvg],
      };
      aside.dispatchEvent(dropEvent);
    });

    await waitForCondition(() => {
      const errBanner = container.querySelector('[data-testid="ai-image-error"]') as HTMLElement;
      expect(errBanner.getAttribute('role')).toBe('status');
      expect(errBanner.getAttribute('aria-live')).toBe('polite');
      expect(errBanner.textContent).toContain('格式不支援');
    });
    expect(container.querySelectorAll('.nraft-ai-assistant__pending-item').length).toBe(1);

    // 3. 再拖入 4 張圖，僅接受 3 張（合計滿 4 張）並給出數量上限提醒
    const extraFiles = [
      createMockImageFile('a.webp', 'image/webp'),
      createMockImageFile('b.png', 'image/png'),
      createMockImageFile('c.jpeg', 'image/jpeg'),
      createMockImageFile('d.png', 'image/png'),
    ];
    await act(async () => {
      const dropManyEvent = new Event('drop', { bubbles: true, cancelable: true }) as any;
      dropManyEvent.dataTransfer = {
        types: ['Files'],
        items: extraFiles.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
        files: extraFiles,
      };
      aside.dispatchEvent(dropManyEvent);
    });

    await waitForCondition(() => {
      expect(container.querySelectorAll('.nraft-ai-assistant__pending-item').length).toBe(4);
      const errBanner = container.querySelector('[data-testid="ai-image-error"]') as HTMLElement;
      expect(errBanner.textContent).toContain('最多僅可附帶 4 張圖片');
    });
  });
});
