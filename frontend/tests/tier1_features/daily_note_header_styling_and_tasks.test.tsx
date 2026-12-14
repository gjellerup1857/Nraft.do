import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { h } from 'preact';
import fs from 'node:fs';
import path from 'node:path';
import { BlockEditor } from '../../src/components/Editor/BlockEditor';
import { activeTaskInboxDocId, activeView, sidebarCollapsed, toastMessage } from '../../src/state/ui';
import { createMockDocument, mountComponent, waitNextTick } from '../test_helpers';
import type { DocSummary, Document } from '../../src/types';

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../..', relPath), 'utf8');
}

describe('每日筆記頂部導航列與任務卡片樣式及互動修復回歸測試', () => {
  let unmountFn: (() => void) | null = null;

  beforeEach(() => {
    activeView.value = 'editor';
    activeTaskInboxDocId.value = null;
    sidebarCollapsed.value = false;
    toastMessage.value = null;
  });

  afterEach(() => {
    if (unmountFn) {
      unmountFn();
      unmountFn = null;
    }
    vi.restoreAllMocks();
  });

  it('TC-DAILY-HDR-01: _editor_canvas_gemini.scss 完整定義 .nui-daily-note-header-area 全部實際 DOM class 與雙主題 Token', () => {
    const editorGeminiScss = readProjectFile('src/styles/_editor_canvas_gemini.scss');

    const requiredSelectors = [
      '.nui-daily-note-header-area',
      '.daily-date-nav-row',
      '.daily-cal-icon-btn',
      '.daily-date-stepper-pill',
      '.stepper-arrow',
      '.stepper-date-text',
      '.daily-note-tasks-card',
      '.daily-tasks-card-header',
      '.header-left',
      '.daily-tasks-count',
      '.add-daily-task-btn',
      '.daily-tasks-card-body',
      '.daily-tasks-empty',
      '.daily-task-item-row',
      '.task-sq-check',
      '.task-name',
      '.task-inbox-badge',
      '.nui-task-meta-bar',
    ];

    for (const sel of requiredSelectors) {
      expect(editorGeminiScss).toContain(sel);
    }

    const dailySectionStart = editorGeminiScss.indexOf('1.5 每日筆記頂部導航列');
    const dailySectionEnd = editorGeminiScss.indexOf('// 2. 左緣極簡細線大綱軌', dailySectionStart);
    expect(dailySectionStart).toBeGreaterThan(-1);
    expect(dailySectionEnd).toBeGreaterThan(dailySectionStart);
    const dailySection = editorGeminiScss.slice(dailySectionStart, dailySectionEnd);

    // 必須採用 --gm-* 雙主題 Token，禁止硬寫 hex
    expect(dailySection).toContain('var(--gm-surface-container-low)');
    expect(dailySection).toContain('var(--gm-on-surface)');
    expect(dailySection).toContain('var(--gm-outline-variant)');
    expect(dailySection).toContain(':focus-visible');
    expect(dailySection).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
  });

  it('TC-DAILY-HDR-02: 每日筆記渲染結構化語意按鈕、排除已刪除任務並支援收折切換與跳轉收件匣', async () => {
    const dailyDoc = createMockDocument({
      id: 'doc-daily-1214',
      title: '12月14日週一',
      dailyDate: '2026-12-14',
      createdAt: new Date(2026, 11, 14, 9, 0, 0).getTime(),
    });

    const allDocs: DocSummary[] = [
      {
        id: 'doc-daily-1214',
        title: '12月14日週一',
        dailyDate: '2026-12-14',
        updatedAt: Date.now(),
      },
      {
        id: 'task-active-1',
        title: '完成季度簡報',
        isTask: true,
        taskChecked: false,
        taskCategory: '收件匣',
        taskSchedule: '12月14日 週一',
        taskScheduledIso: '2026-12-14',
        updatedAt: Date.now(),
      },
      {
        id: 'task-deleted-1',
        title: '不該出現的已刪任務',
        isTask: true,
        taskChecked: false,
        taskCategory: '收件匣',
        taskScheduledIso: '2026-12-14',
        deletedAt: Math.floor(Date.now() / 1000),
        updatedAt: Date.now(),
      },
    ];

    const mounted = mountComponent(
      h(BlockEditor, {
        document: dailyDoc,
        allDocs,
        backlinks: [],
        readOnly: false,
        canEdit: true,
        onSave: vi.fn(),
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc: vi.fn(),
      })
    );
    unmountFn = mounted.unmount;
    await waitNextTick();

    const headerArea = mounted.container.querySelector('.nui-daily-note-header-area');
    expect(headerArea).not.toBeNull();

    // 不再出現無意義「···」雜字
    expect(headerArea?.querySelector('.more')).toBeNull();
    expect(headerArea?.querySelector('.daily-tasks-count')?.textContent).toBe('1');

    // 過濾後只顯示有效任務，不顯示已軟刪除任務
    const taskRows = headerArea?.querySelectorAll('button.daily-task-item-row');
    expect(taskRows?.length).toBe(1);
    expect(taskRows?.[0].querySelector('.task-name')?.textContent).toBe('完成季度簡報');
    expect(taskRows?.[0].querySelector('.task-inbox-badge')?.textContent).toBe('收件匣');

    // 收折按鈕為原生 button 且具備 aria-expanded
    const toggleBtn = headerArea?.querySelector('button.header-left') as HTMLButtonElement | null;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');

    toggleBtn?.click();
    await waitNextTick();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(headerArea?.querySelector('.daily-tasks-card-body')).toBeNull();

    toggleBtn?.click();
    await waitNextTick();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');

    // 點擊任務列會跳轉至任務收件匣並指定該任務 ID
    (headerArea?.querySelector('button.daily-task-item-row') as HTMLButtonElement)?.click();
    expect(activeTaskInboxDocId.value).toBe('task-active-1');
    expect(activeView.value).toBe('tasks');
  });

  it('TC-DAILY-HDR-03: 點擊新增當日任務時不再傳空標題導致「新關聯筆記」，並寫入完整任務欄位', async () => {
    const dailyDoc = createMockDocument({
      id: 'doc-daily-1214',
      title: '12月14日週一',
      dailyDate: '2026-12-14',
      createdAt: new Date(2026, 11, 14, 9, 0, 0).getTime(),
    });

    const onQuickCreateDoc = vi.fn(async (title: string): Promise<Document> =>
      createMockDocument({
        id: 'doc-task-new',
        title: title || '新關聯筆記',
      })
    );
    const onSave = vi.fn();

    const mounted = mountComponent(
      h(BlockEditor, {
        document: dailyDoc,
        allDocs: [],
        backlinks: [],
        readOnly: false,
        canEdit: true,
        onSave,
        onDocLinkClick: vi.fn(),
        onQuickCreateDoc,
      })
    );
    unmountFn = mounted.unmount;
    await waitNextTick();

    // 0 筆任務時顯示空狀態提示
    expect(mounted.container.querySelector('.daily-tasks-empty')?.textContent).toContain('今日尚無排程任務');

    const addBtn = mounted.container.querySelector('button.add-daily-task-btn') as HTMLButtonElement | null;
    expect(addBtn).not.toBeNull();
    expect(addBtn?.getAttribute('aria-label')).toBe('在此日期新增任務');

    addBtn?.click();
    await waitNextTick();
    await waitNextTick();

    expect(onQuickCreateDoc).toHaveBeenCalledTimes(1);
    expect(onQuickCreateDoc).toHaveBeenCalledWith('新任務');
    expect(onSave).toHaveBeenCalledTimes(1);

    const savedTask = onSave.mock.calls[0][0] as Document;
    expect(savedTask.title).toBe('新任務');
    expect(savedTask.isTask).toBe(true);
    expect(savedTask.taskStatus).toBe('todo');
    expect(savedTask.taskChecked).toBe(false);
    expect(savedTask.taskCategory).toBe('收件匣');
    expect(savedTask.taskSchedule).toBe('2026-12-14');
    expect(savedTask.taskScheduledIso).toBe('2026-12-14');
    expect(savedTask.blocks[0]?.type).toBe('todo');
  });

  it('TC-DAILY-HDR-04: 前後一天切換新建每日筆記時正確帶入結構化 dailyDate', async () => {
    const dailyDoc = createMockDocument({
      id: 'doc-daily-1214',
      title: '12月14日週一',
      dailyDate: '2026-12-14',
      createdAt: new Date(2026, 11, 14, 9, 0, 0).getTime(),
    });

    const onQuickCreateDoc = vi.fn(async (title: string): Promise<Document> =>
      createMockDocument({
        id: 'doc-daily-1215',
        title,
      })
    );
    const onSave = vi.fn();
    const onDocLinkClick = vi.fn();

    const mounted = mountComponent(
      h(BlockEditor, {
        document: dailyDoc,
        allDocs: [],
        backlinks: [],
        readOnly: false,
        canEdit: true,
        onSave,
        onDocLinkClick,
        onQuickCreateDoc,
      })
    );
    unmountFn = mounted.unmount;
    await waitNextTick();

    const nextDayBtn = mounted.container.querySelector('button[aria-label="後一天"]') as HTMLButtonElement | null;
    expect(nextDayBtn).not.toBeNull();
    nextDayBtn?.click();
    await waitNextTick();
    await waitNextTick();

    expect(onQuickCreateDoc).toHaveBeenCalledWith('12月15日週二');
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'doc-daily-1215',
        title: '12月15日週二',
        dailyDate: '2026-12-15',
      })
    );
    expect(onDocLinkClick).toHaveBeenCalledWith('doc-daily-1215');
  });

  it('TC-DARK-BG-05: 大綱側邊欄、文件主容器、AI 助理與分享頂欄不再以靜態淺色 !important 壓死深色模式', () => {
    const mainScss = readProjectFile('src/styles/main.scss');
    const rwdEditorScss = readProjectFile('src/styles/_rwd_editor.scss');

    expect(mainScss).not.toMatch(/\.nraft-outline-sidebar\s*\{[^}]*background:\s*\$bg-sidebar\s*!important;/);
    expect(mainScss).not.toMatch(/\.nui-docs-main-container\s*\{[^}]*background:\s*#ffffff\s*!important;/);
    expect(mainScss).not.toMatch(/\.nraft-ai-assistant\s*\{[^}]*background:\s*\$bg-sidebar\s*!important;/);
    expect(rwdEditorScss).not.toMatch(/\.nui-shared-global-header\s*\{[^}]*background:\s*\$bg-sidebar\s*!important;/);
  });
});
