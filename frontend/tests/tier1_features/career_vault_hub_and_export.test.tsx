import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { h } from 'preact';
import { mountComponent, waitNextTick } from '../test_helpers';
import {
  build104Sections,
  buildJsonResumeWithVC,
  countPlatformChars,
} from '../../src/plugins/career-asset-vault/exportFormats';
import {
  AssetCandidate,
  AssetRevision,
  CareerAsset,
  JDRequirements,
  PluginEntitlementStatus,
  ResumeTemplate,
  SourceMark,
} from '../../src/plugins/career-asset-vault/types';
import { toastMessage } from '../../src/state/ui';

// 保留真實 CareerVaultApiError 類別以驗證 instanceof 與錯誤碼分類，並將 API 請求替換為可控制的 mock
vi.mock('../../src/plugins/career-asset-vault/careerVaultApi', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../src/plugins/career-asset-vault/careerVaultApi')
  >();
  return {
    ...actual,
    getEntitlement: vi.fn(),
    listMarks: vi.fn(),
    extractCandidates: vi.fn(),
    listCandidates: vi.fn(),
    approveCandidate: vi.fn(),
    ignoreCandidate: vi.fn(),
    listAssets: vi.fn(),
    createAsset: vi.fn(),
    updateAsset: vi.fn(),
    deleteAsset: vi.fn(),
    listAssetRevisions: vi.fn(),
    rollbackAsset: vi.fn(),
    parseJobDescription: vi.fn(),
    compileResumeTemplate: vi.fn(),
    listTemplates: vi.fn(),
    createTemplate: vi.fn(),
    updateTemplate: vi.fn(),
    deleteTemplate: vi.fn(),
  };
});

import * as careerVaultApi from '../../src/plugins/career-asset-vault/careerVaultApi';
import { CareerVaultHub } from '../../src/plugins/career-asset-vault/CareerVaultHub';

const WORKSPACE_ID = 'ws-career-hub-test';

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeEntitlement(overrides?: Partial<PluginEntitlementStatus>): PluginEntitlementStatus {
  return {
    pluginId: 'career-asset-vault',
    workspaceId: WORKSPACE_ID,
    planTier: 'trial',
    managedCreditsLeft: 20,
    creditsUsedTotal: 0,
    trialClaimedByUser: true,
    hasByok: false,
    canActivate: true,
    ...overrides,
  };
}

function makeSampleMarks(): SourceMark[] {
  return [
    {
      docId: 'doc-perf-1',
      blockId: 'blk-needs-extract',
      docTitle: '2025 Q4 支付系統壓測復盤',
      blockType: 'paragraph',
      contentText: '主導高併發結帳管線重構，導入非同步寫入緩衝，將 P99 延遲由 820ms 降至 190ms。',
      imageRefs: [],
      sourceHash: 'sha256-mark-new',
      markedAt: 1735000100000,
      lastExtractedHash: '',
      needsExtraction: true,
      status: 'active',
    },
    {
      docId: 'doc-old-2',
      blockId: 'blk-already-extracted',
      docTitle: '2024 舊版架構筆記',
      blockType: 'paragraph',
      contentText: '完成舊版 SQLite 備份腳本與自動輪替。',
      imageRefs: [],
      sourceHash: 'sha256-mark-old',
      markedAt: 1734000000000,
      lastExtractedHash: 'sha256-mark-old',
      needsExtraction: false,
      status: 'active',
    },
  ];
}

function makeSampleCandidate(): AssetCandidate {
  return {
    id: 'cand-perf-1',
    sourceDocId: 'doc-perf-1',
    sourceBlockId: 'blk-needs-extract',
    sourceHash: 'sha256-mark-new',
    draftAsset: {
      category: 'project',
      org: 'Nraft Pay',
      role: 'Staff Backend Engineer',
      title: '重構高併發結帳管線降低 P99 延遲 76%',
      startIso: '2025-07',
      endIso: '2025-12',
      star: {
        situation: '雙十一檔期尖峰流量導致結帳 API 延遲飆升至 820ms。',
        task: '需在零停機前提下重新設計寫入緩衝與冪等機制。',
        action: '以 Go worker pool 與 WAL 批次提交重構交易路徑。',
        result: 'P99 延遲由 820ms 降至 190ms，尖峰零超時。',
      },
      metrics: ['P99 延遲降低 76%', '零停機上線'],
      skills: ['Go', 'SQLite', 'Concurrency'],
      privacyTier: 'public_ready',
    },
    followUpQuestion: '這次重構支撐的日均或尖峰交易量規模為何？',
    status: 'pending',
    createdAt: 1735000200000,
    updatedAt: 1735000200000,
  };
}

function makeSampleAsset(overrides?: Partial<CareerAsset>): CareerAsset {
  return {
    id: 'asset-go-1',
    category: 'project',
    org: 'CloudPay Tech',
    role: 'Senior Backend Engineer',
    title: '分散式風控引擎架構重構',
    startIso: '2024-03',
    endIso: '2025-02',
    star: {
      situation: '既有一致性風控規則引擎在促銷期間頻繁逾時。',
      task: '重構規則評估執行期並建立全鏈路追蹤。',
      action: '採用 Go 併發管線與記憶體快取熱更新。',
      result: '吞吐量提升 3.4 倍，誤殺率下降 41%。',
    },
    metrics: ['吞吐量提升 3.4 倍', '誤殺率下降 41%'],
    skills: ['Go', 'Redis', 'Observability'],
    privacyTier: 'anonymized',
    trustTier: 'L2_logged',
    evidence: {
      docId: 'doc-origin-9',
      blockId: 'blk-origin-42',
      contentSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      capturedAt: 1735000000000,
    },
    version: 2,
    createdAt: 1734000000000,
    updatedAt: 1735000000000,
    ...overrides,
  };
}

function makeSampleTemplate(overrides?: Partial<ResumeTemplate>): ResumeTemplate {
  return {
    id: 'tpl-export-1',
    name: '資深後端工程師 — FinTech ATS 版',
    kind: 'jd_snapshot',
    targetPlatform: 'ats_pdf',
    layoutVariant: '104_ats',
    jdUrl: 'https://example.com/jobs/123',
    jdRawText: '熟悉 Go、SQLite、分散式系統',
    jdRequirements: {
      title: 'Senior Go Backend Engineer',
      company: 'FinTech Corp',
      mustHaveSkills: ['Go', 'SQLite', 'Redis'],
      niceToHaveSkills: ['Kubernetes'],
      keywords: ['高併發', 'ATS', '分散式'],
      responsibilities: ['主導核心金流系統設計'],
      summary: '負責核心支付與風控後端架構。',
    },
    selectedItems: [
      {
        id: 'item-exp-1',
        sourceAssetId: 'asset-exp-pub',
        section: 'experience',
        heading: 'Staff Backend Engineer',
        subheading: 'CloudPay Tech',
        period: '2023-01 – Present',
        bullets: [
          '帶領 5 人後端團隊維護高可用支付核心服務。',
          '推動零停機資料庫升級並將可用率提升至 99.99%。',
        ],
        metrics: ['可用率 99.99%'],
        skills: ['Go', 'PostgreSQL', 'gRPC'],
      },
      {
        id: 'item-proj-1',
        sourceAssetId: 'asset-go-1',
        section: 'project',
        heading: '分散式風控引擎架構重構',
        subheading: 'CloudPay Tech · Senior Backend Engineer',
        period: '2024-03 – 2025-02',
        bullets: ['採用 Go 併發管線與記憶體快取熱更新，吞吐量提升 3.4 倍。'],
        metrics: ['吞吐量提升 3.4 倍', '誤殺率下降 41%'],
        skills: ['Go', 'Redis', 'Observability'],
      },
      {
        id: 'item-cert-1',
        sourceAssetId: 'asset-cert-1',
        section: 'cert',
        heading: 'CKA: Certified Kubernetes Administrator',
        subheading: 'CNCF',
        period: '2024-08',
        bullets: ['通過官方實戰叢集維運認證'],
        skills: ['Kubernetes'],
      },
    ],
    createdAt: 1735000000000,
    updatedAt: 1735000500000,
    ...overrides,
  };
}

describe('職涯資產庫工作台（CareerVaultHub）與多平台匯出整合測試', () => {
  const cleanups: Array<() => void> = [];
  let originalWindowPrint: typeof window.print | undefined;
  let hadOwnWindowPrint = false;

  const trackUnmount = (unmount: () => void) => {
    cleanups.push(unmount);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    toastMessage.value = null;
    if (document.body?.dataset?.nraftPrintMode) {
      delete document.body.dataset.nraftPrintMode;
    }

    hadOwnWindowPrint = Object.prototype.hasOwnProperty.call(window, 'print');
    originalWindowPrint = window.print;

    // 預設提供安全空回應，各測試依情境覆寫
    vi.mocked(careerVaultApi.getEntitlement).mockResolvedValue(makeEntitlement());
    vi.mocked(careerVaultApi.listMarks).mockResolvedValue([]);
    vi.mocked(careerVaultApi.listCandidates).mockResolvedValue([]);
    vi.mocked(careerVaultApi.listAssets).mockResolvedValue([]);
    vi.mocked(careerVaultApi.listTemplates).mockResolvedValue([]);
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    if (document.body?.dataset?.nraftPrintMode) {
      delete document.body.dataset.nraftPrintMode;
    }
    if (hadOwnWindowPrint) {
      window.print = originalWindowPrint as typeof window.print;
    } else if ('print' in window) {
      try {
        delete (window as any).print;
      } catch {
        window.print = originalWindowPrint as typeof window.print;
      }
    }
    vi.clearAllMocks();
    toastMessage.value = null;
  });

  it('TC-CV-HUB-01: 勾選池依 needsExtraction 預設打勾、批次提煉僅送勾選項目、完成追問與隱私拍板，並驗證 402 降級引導', async () => {
    const marks = makeSampleMarks();
    const cand = makeSampleCandidate();
    const approvedAsset = makeSampleAsset({
      id: 'asset-approved-1',
      title: cand.draftAsset.title,
      privacyTier: 'anonymized',
    });

    vi.mocked(careerVaultApi.listMarks).mockResolvedValue(marks);
    vi.mocked(careerVaultApi.listCandidates)
      .mockResolvedValueOnce([]) // 初始掛載
      .mockResolvedValueOnce([cand]); // 提煉後刷新
    vi.mocked(careerVaultApi.extractCandidates).mockResolvedValueOnce({
      candidates: [cand],
      billingMode: 'managed_env',
      creditsDeducted: 1,
      managedCreditsLeft: 19,
    });
    vi.mocked(careerVaultApi.approveCandidate).mockResolvedValueOnce(approvedAsset);

    const onOpenAiSettings = vi.fn();
    const { container, unmount } = mountComponent(
      h(CareerVaultHub, {
        workspaceId: WORKSPACE_ID,
        onNavigateToBlock: vi.fn(),
        onOpenAiSettings,
      })
    );
    trackUnmount(unmount);
    await waitNextTick(40);

    // 1. 驗證預設勾選規則：needsExtraction=true 預設打勾，false 預設不勾選
    const rowNewCheckbox = container.querySelector(
      '[data-testid="cv-mark-row-blk-needs-extract"] input[type="checkbox"]'
    ) as HTMLInputElement | null;
    const rowOldCheckbox = container.querySelector(
      '[data-testid="cv-mark-row-blk-already-extracted"] input[type="checkbox"]'
    ) as HTMLInputElement | null;
    expect(rowNewCheckbox).not.toBeNull();
    expect(rowOldCheckbox).not.toBeNull();
    expect(rowNewCheckbox!.checked).toBe(true);
    expect(rowOldCheckbox!.checked).toBe(false);

    // 2. 點擊「AI 批次提煉」僅送出勾選項目
    const extractBtn = container.querySelector(
      '[data-testid="cv-extract-batch-btn"]'
    ) as HTMLButtonElement | null;
    expect(extractBtn).not.toBeNull();
    expect(extractBtn!.disabled).toBe(false);
    extractBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.extractCandidates).toHaveBeenCalledTimes(1);
    expect(careerVaultApi.extractCandidates).toHaveBeenCalledWith(WORKSPACE_ID, [
      { docId: 'doc-perf-1', blockId: 'blk-needs-extract' },
    ]);

    // 3. 驗證候選草稿呈現 1 句追問輸入框與三級隱私單選
    const candCard = container.querySelector('[data-testid="cv-candidate-card-cand-perf-1"]');
    expect(candCard).not.toBeNull();
    expect(candCard!.textContent).toContain(cand.followUpQuestion);

    const followUpInput = container.querySelector(
      '[data-testid="cv-candidate-followup-cand-perf-1"]'
    ) as HTMLInputElement | null;
    expect(followUpInput).not.toBeNull();

    const privacyRadios = Array.from(
      container.querySelectorAll('input[type="radio"][name="privacy-cand-perf-1"]')
    ) as HTMLInputElement[];
    expect(privacyRadios.map((r) => r.value)).toEqual([
      'private_only',
      'anonymized',
      'public_ready',
    ]);

    // 填寫追問並切換隱私為 anonymized，點擊拍板入庫
    setInputValue(followUpInput!, '支撐日均 120 萬筆結帳交易');
    const anonymizedRadio = privacyRadios.find((r) => r.value === 'anonymized')!;
    anonymizedRadio.checked = true;
    anonymizedRadio.dispatchEvent(new Event('change', { bubbles: true }));
    await waitNextTick();

    const approveBtn = container.querySelector(
      '[data-testid="cv-approve-candidate-cand-perf-1"]'
    ) as HTMLButtonElement | null;
    expect(approveBtn).not.toBeNull();
    approveBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.approveCandidate).toHaveBeenCalledTimes(1);
    expect(careerVaultApi.approveCandidate).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'cand-perf-1',
      expect.objectContaining({
        followUpAnswer: '支撐日均 120 萬筆結帳交易',
        privacyTier: 'anonymized',
        asset: expect.objectContaining({
          title: cand.draftAsset.title,
          privacyTier: 'anonymized',
        }),
      })
    );
    // 拍板後候選卡片移除
    expect(container.querySelector('[data-testid="cv-candidate-card-cand-perf-1"]')).toBeNull();

    // 4. 驗證 402 點數耗盡降級處理：提示橫幅 + 引導 BYOK 設定與手動建立
    vi.mocked(careerVaultApi.extractCandidates).mockRejectedValueOnce(
      new careerVaultApi.CareerVaultApiError('託管點數已用完，請改用 BYOK 金鑰', 402, {
        code: 'INSUFFICIENT_CREDITS',
      })
    );
    const extractBtnAgain = container.querySelector(
      '[data-testid="cv-extract-batch-btn"]'
    ) as HTMLButtonElement;
    extractBtnAgain.click();
    await waitNextTick(40);

    const alertEl = container.querySelector('[data-testid="cv-hub-alert"]') as HTMLElement | null;
    expect(alertEl).not.toBeNull();
    expect(alertEl!.textContent).toContain('託管 AI 點數不足');
    expect(alertEl!.textContent).toContain('託管點數已用完');

    const byokActionBtn = Array.from(alertEl!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('BYOK')
    );
    expect(byokActionBtn).toBeDefined();
    byokActionBtn!.click();
    expect(onOpenAiSettings).toHaveBeenCalledTimes(1);
  });

  it('TC-CV-HUB-02: 資產庫支援防抖 FTS5 搜尋、單向筆記溯源與不可變版本歷史回滾', async () => {
    const assetV2 = makeSampleAsset({
      id: 'asset-go-1',
      title: '分散式風控引擎架構重構（v2 編修版）',
      version: 2,
    });
    const assetV1Snapshot = makeSampleAsset({
      id: 'asset-go-1',
      title: '分散式風控引擎架構重構（v1 原始版）',
      version: 1,
    });
    const revisions: AssetRevision[] = [
      {
        revisionId: 'rev-1',
        assetId: 'asset-go-1',
        version: 1,
        snapshot: assetV1Snapshot,
        changeReason: '初次拍板入庫',
        createdAt: 1734000000000,
      },
      {
        revisionId: 'rev-2',
        assetId: 'asset-go-1',
        version: 2,
        snapshot: assetV2,
        changeReason: '補齊誤殺率指標',
        createdAt: 1735000000000,
      },
    ];
    const rolledBackAsset: CareerAsset = {
      ...assetV1Snapshot,
      version: 3,
      updatedAt: 1735100000000,
    };

    vi.mocked(careerVaultApi.listAssets).mockResolvedValue([assetV2]);
    vi.mocked(careerVaultApi.listAssetRevisions).mockResolvedValue(revisions);
    vi.mocked(careerVaultApi.rollbackAsset).mockResolvedValue(rolledBackAsset);

    const onNavigateToBlock = vi.fn();
    const { container, unmount } = mountComponent(
      h(CareerVaultHub, {
        workspaceId: WORKSPACE_ID,
        onNavigateToBlock,
      })
    );
    trackUnmount(unmount);
    await waitNextTick(40);

    // 切換至「職涯資產庫」分頁
    const assetsTab = container.querySelector(
      '[data-testid="cv-tab-assets"]'
    ) as HTMLButtonElement | null;
    expect(assetsTab).not.toBeNull();
    assetsTab!.click();
    await waitNextTick(20);

    expect(container.querySelector('[data-testid="cv-asset-card-asset-go-1"]')).not.toBeNull();

    // 1. FTS5 搜尋觸發 listAssets 帶入查詢參數（含 250ms debounce）
    vi.mocked(careerVaultApi.listAssets).mockClear();
    const searchInput = container.querySelector(
      '[data-testid="cv-assets-search-input"]'
    ) as HTMLInputElement | null;
    expect(searchInput).not.toBeNull();
    setInputValue(searchInput!, '風控引擎');
    await waitNextTick(320);

    expect(careerVaultApi.listAssets).toHaveBeenCalledWith(WORKSPACE_ID, {
      q: '風控引擎',
      category: 'all',
      privacyTier: 'all',
    });

    // 2. 單向筆記溯源按鈕觸發 onNavigateToBlock(docId, blockId)
    const sourceBtn = container.querySelector(
      '[data-testid="cv-asset-source-asset-go-1"]'
    ) as HTMLButtonElement | null;
    expect(sourceBtn).not.toBeNull();
    sourceBtn!.click();
    expect(onNavigateToBlock).toHaveBeenCalledTimes(1);
    expect(onNavigateToBlock).toHaveBeenCalledWith('doc-origin-9', 'blk-origin-42');

    // 3. 展開版本歷史並點擊回滾至 rev-1
    const historyBtn = container.querySelector(
      '[data-testid="cv-asset-history-btn-asset-go-1"]'
    ) as HTMLButtonElement | null;
    expect(historyBtn).not.toBeNull();
    historyBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.listAssetRevisions).toHaveBeenCalledWith(WORKSPACE_ID, 'asset-go-1');
    const revDrawer = container.querySelector('[data-testid="cv-asset-revisions-asset-go-1"]');
    expect(revDrawer).not.toBeNull();

    const rollbackBtn = container.querySelector(
      '[data-testid="cv-rollback-btn-rev-1"]'
    ) as HTMLButtonElement | null;
    expect(rollbackBtn).not.toBeNull();
    rollbackBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.rollbackAsset).toHaveBeenCalledTimes(1);
    expect(careerVaultApi.rollbackAsset).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'asset-go-1',
      'rev-1'
    );
    // 卡片即時更新為回滾後的版本 v3 與標題
    const updatedCard = container.querySelector('[data-testid="cv-asset-card-asset-go-1"]');
    expect(updatedCard?.textContent).toContain('v3');
    expect(updatedCard?.textContent).toContain('v1 原始版');
  });

  it('TC-CV-HUB-03: 職缺 URL 遇 FETCH_BLOCKED_USE_PASTE 自動降級純文字貼上，解析後零幻覺編譯履歷', async () => {
    const parsedReqs: JDRequirements = {
      title: 'Senior Go Backend Engineer',
      company: 'FinTech Corp',
      mustHaveSkills: ['Go', 'SQLite', 'Redis'],
      niceToHaveSkills: ['Kubernetes'],
      keywords: ['高併發', '零停機'],
      responsibilities: ['主導高併發金流交易架構'],
      summary: '負責核心結帳與風控後端系統設計。',
    };
    const compiledTemplate = makeSampleTemplate({
      id: 'tpl-compiled-1',
      name: 'Senior Go Backend Engineer - FinTech Corp',
      jdUrl: 'https://www.104.com.tw/job/blocked123',
      jdRequirements: parsedReqs,
    });

    vi.mocked(careerVaultApi.parseJobDescription)
      .mockRejectedValueOnce(
        new careerVaultApi.CareerVaultApiError(
          '該職缺網站啟用反爬機制，請改貼上職缺說明純文字',
          422,
          { code: 'FETCH_BLOCKED_USE_PASTE' }
        )
      )
      .mockResolvedValueOnce({
        requirements: parsedReqs,
        jdUrl: 'https://www.104.com.tw/job/blocked123',
        jdRawText: '徵求 Senior Go Backend Engineer，熟悉 Go、SQLite、Redis 與高併發系統。',
      });
    vi.mocked(careerVaultApi.compileResumeTemplate).mockResolvedValueOnce(compiledTemplate);

    const { container, unmount } = mountComponent(
      h(CareerVaultHub, {
        workspaceId: WORKSPACE_ID,
      })
    );
    trackUnmount(unmount);
    await waitNextTick(40);

    // 切換至「職缺客製與模板」分頁
    const tplTab = container.querySelector(
      '[data-testid="cv-tab-templates"]'
    ) as HTMLButtonElement | null;
    expect(tplTab).not.toBeNull();
    tplTab!.click();
    await waitNextTick(20);

    // 初始未展開純文字備援框
    expect(container.querySelector('[data-testid="cv-jd-paste-area"]')).toBeNull();

    // 輸入 URL 並觸發解析 -> 後端回傳 422 FETCH_BLOCKED_USE_PASTE
    const urlInput = container.querySelector(
      '[data-testid="cv-jd-url-input"]'
    ) as HTMLInputElement | null;
    const parseUrlBtn = container.querySelector(
      '[data-testid="cv-jd-parse-url-btn"]'
    ) as HTMLButtonElement | null;
    expect(urlInput).not.toBeNull();
    expect(parseUrlBtn).not.toBeNull();

    setInputValue(urlInput!, 'https://www.104.com.tw/job/blocked123');
    await waitNextTick();
    parseUrlBtn!.click();
    await waitNextTick(40);

    // 介面自動展開純文字貼上備援區與引導訊息
    const pasteArea = container.querySelector('[data-testid="cv-jd-paste-area"]');
    const blockedNotice = container.querySelector('[data-testid="cv-jd-blocked-notice"]');
    expect(pasteArea).not.toBeNull();
    expect(blockedNotice?.textContent).toContain('反爬機制');

    // 貼上純文字並再次解析
    const rawTextarea = container.querySelector(
      '[data-testid="cv-jd-raw-textarea"]'
    ) as HTMLTextAreaElement | null;
    const parseRawBtn = container.querySelector(
      '[data-testid="cv-jd-parse-raw-btn"]'
    ) as HTMLButtonElement | null;
    expect(rawTextarea).not.toBeNull();
    expect(parseRawBtn).not.toBeNull();

    const jdRawText = '徵求 Senior Go Backend Engineer，熟悉 Go、SQLite、Redis 與高併發系統。';
    setInputValue(rawTextarea!, jdRawText);
    await waitNextTick();
    parseRawBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.parseJobDescription).toHaveBeenNthCalledWith(2, WORKSPACE_ID, {
      url: 'https://www.104.com.tw/job/blocked123',
      rawText: jdRawText,
    });

    const jdCard = container.querySelector('[data-testid="cv-jd-requirements-card"]');
    expect(jdCard).not.toBeNull();
    expect(jdCard!.textContent).toContain('Senior Go Backend Engineer');
    expect(jdCard!.textContent).toContain('SQLite');

    // 點擊生成零幻覺客製履歷呼叫 compileResumeTemplate
    const compileBtn = container.querySelector(
      '[data-testid="cv-compile-resume-btn"]'
    ) as HTMLButtonElement | null;
    expect(compileBtn).not.toBeNull();
    compileBtn!.click();
    await waitNextTick(40);

    expect(careerVaultApi.compileResumeTemplate).toHaveBeenCalledTimes(1);
    expect(careerVaultApi.compileResumeTemplate).toHaveBeenCalledWith(
      WORKSPACE_ID,
      expect.objectContaining({
        name: 'Senior Go Backend Engineer - FinTech Corp',
        jdUrl: 'https://www.104.com.tw/job/blocked123',
        jdRawText,
        jdRequirements: parsedReqs,
        saveTemplate: true,
      })
    );
    expect(container.querySelector('[data-testid="cv-template-card-tpl-compiled-1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="cv-template-editor"]')).not.toBeNull();
  });

  it('TC-CV-HUB-04: 多平台匯出三版型 class 切換正確，且 ATS PDF 列印與 afterprint 隔離清理無汙染', async () => {
    const sampleTpl = makeSampleTemplate({ layoutVariant: '104_ats' });
    vi.mocked(careerVaultApi.listTemplates).mockResolvedValue([sampleTpl]);
    vi.mocked(careerVaultApi.listAssets).mockResolvedValue([makeSampleAsset()]);

    // 確保 happy-dom 具備 window.print 並掛上 spy
    if (typeof window.print !== 'function') {
      (window as any).print = () => {};
    }
    let printModeDuringPrint: string | undefined;
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      printModeDuringPrint = document.body.dataset.nraftPrintMode;
    });

    const { container, unmount } = mountComponent(
      h(CareerVaultHub, {
        workspaceId: WORKSPACE_ID,
      })
    );
    trackUnmount(unmount);
    await waitNextTick(40);

    // 切換至「多平台匯出」分頁
    const exportTab = container.querySelector(
      '[data-testid="cv-tab-export"]'
    ) as HTMLButtonElement | null;
    expect(exportTab).not.toBeNull();
    exportTab!.click();
    await waitNextTick(20);

    const getPrintRoot = () =>
      container.querySelector('.nraft-resume-print-root') as HTMLElement | null;

    // 1. 驗證三版型切換 class
    expect(getPrintRoot()).not.toBeNull();
    expect(getPrintRoot()!.classList.contains('nraft-resume-print-root--104_ats')).toBe(true);

    const cakeBtn = container.querySelector(
      '[data-testid="cv-layout-option-cake_dense"]'
    ) as HTMLButtonElement;
    cakeBtn.click();
    await waitNextTick();
    expect(getPrintRoot()!.classList.contains('nraft-resume-print-root--cake_dense')).toBe(true);
    expect(getPrintRoot()!.classList.contains('nraft-resume-print-root--104_ats')).toBe(false);
    expect(container.querySelector('.nraft-resume-cake-grid')).not.toBeNull();

    const enCvBtn = container.querySelector(
      '[data-testid="cv-layout-option-en_cv"]'
    ) as HTMLButtonElement;
    enCvBtn.click();
    await waitNextTick();
    expect(getPrintRoot()!.classList.contains('nraft-resume-print-root--en_cv')).toBe(true);
    expect(getPrintRoot()!.textContent).toContain('EXPERIENCE');
    expect(getPrintRoot()!.textContent).toContain('PROJECTS');

    const ats104Btn = container.querySelector(
      '[data-testid="cv-layout-option-104_ats"]'
    ) as HTMLButtonElement;
    ats104Btn.click();
    await waitNextTick();
    expect(getPrintRoot()!.classList.contains('nraft-resume-print-root--104_ats')).toBe(true);

    // 2. 點擊匯出 ATS PDF：設定 data-nraft-print-mode="career-resume" 並呼叫 window.print()
    const printBtn = container.querySelector(
      '[data-testid="cv-print-ats-btn"]'
    ) as HTMLButtonElement | null;
    expect(printBtn).not.toBeNull();
    printBtn!.click();

    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(printModeDuringPrint).toBe('career-resume');
    expect(document.body.dataset.nraftPrintMode).toBe('career-resume');

    // 3. 派發 afterprint 事件後立即清除 body.dataset.nraftPrintMode，不汙染主站列印
    window.dispatchEvent(new Event('afterprint'));
    expect(document.body.dataset.nraftPrintMode).toBeUndefined();
  });

  it('TC-CV-HUB-05: exportFormats 純函式驗證字數統計、104 四分段與 JSON Resume (W3C VC 2.0 + 防禦性過濾 private_only)', () => {
    // 1. countPlatformChars 中英文、CRLF 與 Unicode 碼點統計
    expect(countPlatformChars('')).toBe(0);
    expect(countPlatformChars('   \r\n  ')).toBe(0);
    expect(countPlatformChars('Go 工程師')).toBe(6);
    expect(countPlatformChars('Hello 世界')).toBe(8);
    expect(countPlatformChars('Line1\r\nLine2')).toBe(11);
    expect(countPlatformChars('🚀效能')).toBe(3);

    // 2. build104Sections 產出 4 個 104/1111 分段欄位與正確字數
    const tpl = makeSampleTemplate();
    const sections = build104Sections(tpl, '林小明');
    expect(sections).toHaveLength(4);
    expect(sections.map((s) => s.id)).toEqual([
      'summary',
      'experience',
      'projects',
      'autobiography',
    ]);
    for (const sec of sections) {
      expect(sec.content.length).toBeGreaterThan(0);
      expect(sec.charCount).toBe(countPlatformChars(sec.content));
      expect(sec.charLimit).toBeGreaterThan(0);
    }
    const expSec = sections.find((s) => s.id === 'experience')!;
    const projSec = sections.find((s) => s.id === 'projects')!;
    const bioSec = sections.find((s) => s.id === 'autobiography')!;
    expect(expSec.content).toContain('Staff Backend Engineer');
    expect(projSec.content).toContain('分散式風控引擎架構重構');
    expect(projSec.content).toContain('CKA');
    expect(bioSec.content).toContain('您好，我是林小明。');

    // 3. buildJsonResumeWithVC 產出合法 JSON Resume、W3C VC 2.0 欄位並防禦性排除 private_only 資產
    const publicExpAsset = makeSampleAsset({
      id: 'asset-exp-pub',
      category: 'experience',
      org: 'CloudPay Tech',
      role: 'Staff Backend Engineer',
      title: 'Staff Backend Engineer',
      privacyTier: 'public_ready',
      evidence: {
        docId: 'doc-exp-1',
        blockId: 'blk-exp-1',
        contentSha256: '1111111111111111111111111111111111111111111111111111111111111111',
        capturedAt: 1735000001000,
      },
    });
    const anonymizedProjAsset = makeSampleAsset({
      id: 'asset-go-1',
      privacyTier: 'anonymized',
    });
    const secretAsset = makeSampleAsset({
      id: 'asset-secret-private',
      category: 'project',
      org: 'TopSecret Corp',
      role: 'Architect',
      title: '機密併購底價 50 億估值模型',
      privacyTier: 'private_only',
      evidence: {
        docId: 'doc-secret',
        blockId: 'blk-secret',
        contentSha256: '9999999999999999999999999999999999999999999999999999999999999999',
        capturedAt: 1735000009000,
      },
    });

    const templateWithLeakedPrivate: ResumeTemplate = {
      ...tpl,
      selectedItems: [
        ...tpl.selectedItems,
        {
          id: 'item-secret-leaked',
          sourceAssetId: 'asset-secret-private',
          section: 'project',
          heading: '機密併購底價 50 億估值模型',
          subheading: 'TopSecret Corp',
          period: '2025-01 – 2025-03',
          bullets: ['內部未公開併購機密數據'],
          metrics: ['保密合約 50 億'],
          skills: ['ConfidentialSkill'],
        },
      ],
    };

    const exported = buildJsonResumeWithVC(
      templateWithLeakedPrivate,
      [publicExpAsset, anonymizedProjAsset, secretAsset],
      {
        name: '林小明',
        email: 'ming@example.com',
        headline: 'Staff Backend Engineer',
        location: 'Taipei',
      }
    );

    // 可無損序列化為合法 JSON
    const serialized = JSON.stringify(exported);
    const reparsed = JSON.parse(serialized);
    expect(reparsed.$schema).toContain('jsonresume');
    expect(reparsed.basics.name).toBe('林小明');
    expect(reparsed.basics.email).toBe('ming@example.com');
    expect(reparsed.work).toHaveLength(1);
    expect(reparsed.projects).toHaveLength(1);

    // 驗證 W3C VC 2.0 預留欄位與 evidence.contentSha256
    const vc = reparsed['x-nraft-verifiable-claims'];
    expect(vc).toBeDefined();
    expect(vc['@context']).toContain('https://www.w3.org/ns/credentials/v2');
    expect(vc.type).toEqual(['VerifiableCredential', 'LearningAndEmploymentRecord']);
    expect(vc.credentialSubject.id).toBe('mailto:ming@example.com');

    const claims = vc.credentialSubject.claims;
    const expClaim = claims.find((c: any) => c.sourceAssetId === 'asset-exp-pub');
    const projClaim = claims.find((c: any) => c.sourceAssetId === 'asset-go-1');
    expect(expClaim).toBeDefined();
    expect(expClaim.evidence.contentSha256).toBe(
      '1111111111111111111111111111111111111111111111111111111111111111'
    );
    expect(projClaim).toBeDefined();
    expect(projClaim.evidence.contentSha256).toBe(anonymizedProjAsset.evidence!.contentSha256);

    // 防禦性排除 private_only：任何區段、skills、claims 與整個 JSON 字串皆不可外洩
    expect(claims.some((c: any) => c.sourceAssetId === 'asset-secret-private')).toBe(false);
    expect(serialized).not.toContain('asset-secret-private');
    expect(serialized).not.toContain('機密併購底價');
    expect(serialized).not.toContain('ConfidentialSkill');
  });

  it('空標記素材預設不勾選且顯示補填指引；AI 提煉發生 HTTP 400 錯誤時提供一鍵調整 AI 模型設定按鈕', async () => {
    const emptyMark: SourceMark = {
      docId: 'doc-empty-1',
      blockId: 'blk-empty-mark',
      docTitle: '產品開發項目',
      blockType: 'paragraph',
      contentText: '',
      imageRefs: [],
      sourceHash: 'sha256-empty',
      markedAt: 1735000300000,
      lastExtractedHash: '',
      needsExtraction: true,
      status: 'active',
    };
    const validMark = makeSampleMarks()[0];

    vi.mocked(careerVaultApi.listMarks).mockResolvedValue([emptyMark, validMark]);
    vi.mocked(careerVaultApi.extractCandidates).mockRejectedValue(
      new careerVaultApi.CareerVaultApiError(
        'AI API 呼叫失敗 (HTTP 400 / google/lyria-4): requires modalities to include audio',
        400,
        'AI_UPSTREAM_ERROR'
      )
    );

    const onOpenAiSettings = vi.fn();
    const view = mountComponent(
      h(CareerVaultHub, {
        workspaceId: WORKSPACE_ID,
        onOpenAiSettings,
      })
    );
    trackUnmount(view.unmount);
    await waitNextTick(40);

    // 1. 空標記不應被預設勾選，且顯示「缺少內容」提示膠囊與引導文
    const emptyCheckbox = view.container.querySelector(
      '[data-testid="cv-mark-row-blk-empty-mark"] input[type="checkbox"]'
    ) as HTMLInputElement | null;
    const validCheckbox = view.container.querySelector(
      '[data-testid="cv-mark-row-blk-needs-extract"] input[type="checkbox"]'
    ) as HTMLInputElement | null;
    expect(emptyCheckbox?.checked).toBe(false);
    expect(validCheckbox?.checked).toBe(true);
    expect(
      view.container.querySelector('[data-testid="cv-mark-empty-pill-blk-empty-mark"]')?.textContent
    ).toContain('缺少內容');
    expect(
      view.container.querySelector('[data-testid="cv-mark-row-blk-empty-mark"]')?.textContent
    ).toContain('請點右側「原筆記」補上經歷內容');

    // 2. 觸發提煉遭遇 HTTP 400 錯誤時，橫幅顯示「調整 AI 模型／金鑰設定」按鈕並可點擊呼叫
    const extractBtn = view.container.querySelector(
      '[data-testid="cv-extract-batch-btn"]'
    ) as HTMLButtonElement | null;
    expect(extractBtn?.disabled).toBe(false);
    extractBtn!.click();
    await waitNextTick(40);

    const alertEl = view.container.querySelector('[data-testid="cv-hub-alert"]');
    expect(alertEl?.textContent).toContain('HTTP 400');
    const openAiBtn = view.container.querySelector(
      '[data-testid="cv-alert-open-ai-settings"]'
    ) as HTMLButtonElement | null;
    expect(openAiBtn).not.toBeNull();
    openAiBtn!.click();
    expect(onOpenAiSettings).toHaveBeenCalledTimes(1);
  });
});
