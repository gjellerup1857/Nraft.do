import { h } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardListIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  FileTextIcon,
  GemIcon,
  GeminiSparkleIcon,
  HistoryIcon,
  LinkIcon,
  LockIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  TargetIcon,
  TrashIcon,
} from '../../components/Common/LineIcons';
import { currentUser } from '../../state/auth';
import { toastMessage } from '../../state/ui';
import { copyTextWithFallback } from '../../utils/inlineMarkdown';
import { playUISound } from '../../utils/soundHaptics';
import {
  approveCandidate,
  CareerVaultApiError,
  compileResumeTemplate,
  createAsset,
  createTemplate,
  deleteAsset,
  deleteTemplate,
  extractCandidates,
  getEntitlement,
  ignoreCandidate,
  listAssetRevisions,
  listAssets,
  listCandidates,
  listMarks,
  listTemplates,
  parseJobDescription,
  rollbackAsset,
  updateAsset,
  updateTemplate,
} from './careerVaultApi';
import { build104Sections, buildJsonResumeWithVC } from './exportFormats';
import { ResumePrintView } from './ResumePrintView';
import {
  AssetCandidate,
  AssetRevision,
  CareerAsset,
  CareerAssetCategory,
  CareerAssetDraft,
  CareerVaultHubProps,
  CompiledResumeItem,
  JDRequirements,
  LayoutVariant,
  PluginEntitlementStatus,
  PrivacyTier,
  ResumeProfileInfo,
  ResumeTemplate,
  ResumeTemplateDraft,
  SourceMark,
  TargetPlatform,
  TrustTier,
} from './types';
import './careerVault.scss';

type HubTabId = 'inbox' | 'assets' | 'templates' | 'export';

interface CandidateFormState {
  title: string;
  org: string;
  role: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  followUpAnswer: string;
  privacyTier: PrivacyTier;
}

interface AssetFormState {
  category: CareerAssetCategory;
  title: string;
  org: string;
  role: string;
  startIso: string;
  endIso: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  metricsText: string;
  skillsText: string;
  privacyTier: PrivacyTier;
  changeReason: string;
}

interface ActionAlert {
  tone: 'warning' | 'danger' | 'info';
  title: string;
  detail: string;
  showAiSettingsAction?: boolean;
  showManualAssetAction?: boolean;
}

const MAX_EXTRACT_BATCH = 10;

const CATEGORY_LABELS: Record<CareerAssetCategory, string> = {
  experience: '工作經歷',
  project: '專案成就',
  skill: '專業技能',
  cert: '證照認證',
};

const PRIVACY_LABELS: Record<PrivacyTier, { label: string; hint: string }> = {
  private_only: {
    label: '機密僅自存',
    hint: '僅存於工作區，絕不送入 AI 履歷編譯與外部匯出',
  },
  anonymized: {
    label: '脫敏可投遞',
    hint: '隱藏敏感客戶名稱或精確金額，可安全用於客製履歷',
  },
  public_ready: {
    label: '公開就緒',
    hint: '可直接呈現於 PDF、求職平台與公開作品集',
  },
};

const TRUST_LABELS: Record<TrustTier, string> = {
  L1_self: 'L1 自述',
  L2_logged: 'L2 筆記溯源',
  L3_public: 'L3 公開驗證',
  L4_attested: 'L4 簽章背書',
};

const PLATFORM_LABELS: Record<TargetPlatform, string> = {
  ats_pdf: 'ATS PDF 履歷',
  '104': '104 人力銀行',
  '1111': '1111 人力銀行',
  cake: 'Cake 現代履歷',
  en_cv: '英文標準 CV',
};

const LAYOUT_OPTIONS: Array<{ id: LayoutVariant; label: string; desc: string }> = [
  { id: '104_ats', label: '104 AI 掃描最佳化版', desc: '單欄高解析線性結構，ATS 零錯位' },
  { id: 'cake_dense', label: 'Cake 現代高密度版', desc: '雙欄重點佈局，突顯指標與技術棧' },
  { id: 'en_cv', label: '英文標準 CV 版', desc: '國際標準英文區塊與右對齊時間軸' },
];

function makeMarkKey(docId: string, blockId: string): string {
  return `${docId}::${blockId}`;
}

function isEmptyMarkContent(mark: SourceMark): boolean {
  return !String(mark.contentText || '').trim() && (!mark.imageRefs || mark.imageRefs.length === 0);
}

function createEmptyAssetForm(): AssetFormState {
  return {
    category: 'project',
    title: '',
    org: '',
    role: '',
    startIso: '',
    endIso: '',
    situation: '',
    task: '',
    action: '',
    result: '',
    metricsText: '',
    skillsText: '',
    privacyTier: 'anonymized',
    changeReason: '',
  };
}

function assetToFormState(asset: CareerAsset): AssetFormState {
  return {
    category: asset.category,
    title: asset.title || '',
    org: asset.org || '',
    role: asset.role || '',
    startIso: asset.startIso || '',
    endIso: asset.endIso || '',
    situation: asset.star?.situation || '',
    task: asset.star?.task || '',
    action: asset.star?.action || '',
    result: asset.star?.result || '',
    metricsText: (asset.metrics || []).join('\n'),
    skillsText: (asset.skills || []).join(', '),
    privacyTier: asset.privacyTier || 'anonymized',
    changeReason: '',
  };
}

function parseDelimitedList(raw: string): string[] {
  return raw
    .split(/[\n,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Date(ms).toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

function buildAssetBullets(asset: CareerAsset): string[] {
  const bullets: string[] = [];
  if (asset.star?.action?.trim()) bullets.push(asset.star.action.trim());
  if (asset.star?.result?.trim()) bullets.push(asset.star.result.trim());
  if (bullets.length === 0 && asset.star?.task?.trim()) {
    bullets.push(asset.star.task.trim());
  }
  if (bullets.length === 0 && asset.star?.situation?.trim()) {
    bullets.push(asset.star.situation.trim());
  }
  return bullets;
}

function assetToCompiledItem(asset: CareerAsset): CompiledResumeItem {
  const periodParts = [asset.startIso?.trim(), asset.endIso?.trim()].filter(Boolean);
  return {
    id: `item-${asset.id}`,
    sourceAssetId: asset.id,
    section: asset.category,
    heading: asset.title || asset.role || '未命名項目',
    subheading: [asset.org, asset.role].filter(Boolean).join(' · ') || undefined,
    period: periodParts.length > 0 ? periodParts.join(' – ') : undefined,
    bullets: buildAssetBullets(asset),
    metrics: asset.metrics || [],
    skills: asset.skills || [],
  };
}

function buildCandidateFormMap(candidates: AssetCandidate[]): Record<string, CandidateFormState> {
  const next: Record<string, CandidateFormState> = {};
  for (const c of candidates) {
    next[c.id] = {
      title: c.draftAsset?.title || '',
      org: c.draftAsset?.org || '',
      role: c.draftAsset?.role || '',
      situation: c.draftAsset?.star?.situation || '',
      task: c.draftAsset?.star?.task || '',
      action: c.draftAsset?.star?.action || '',
      result: c.draftAsset?.star?.result || '',
      followUpAnswer: '',
      privacyTier: c.draftAsset?.privacyTier || 'anonymized',
    };
  }
  return next;
}

function showHubToast(text: string): void {
  toastMessage.value = { text };
}

export function CareerVaultHub({
  workspaceId,
  onNavigateToBlock,
  onOpenAiSettings,
}: CareerVaultHubProps) {
  // === 1. 核心分頁與全域資料狀態 ===
  const [activeTab, setActiveTab] = useState<HubTabId>('inbox');
  const [entitlement, setEntitlement] = useState<PluginEntitlementStatus | null>(null);
  const [aiManualOnly, setAiManualOnly] = useState<boolean>(false);
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [hubAlert, setHubAlert] = useState<ActionAlert | null>(null);

  // === 2. 提煉收件匣（Inbox）狀態 ===
  const [marks, setMarks] = useState<SourceMark[]>([]);
  const [selectedMarkKeys, setSelectedMarkKeys] = useState<Record<string, boolean>>({});
  const [rescanningMarks, setRescanningMarks] = useState<boolean>(false);
  const [extracting, setExtracting] = useState<boolean>(false);
  const [candidates, setCandidates] = useState<AssetCandidate[]>([]);
  const [candidateForms, setCandidateForms] = useState<Record<string, CandidateFormState>>({});
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);

  // === 3. 職涯資產庫（Assets）狀態 ===
  const [assets, setAssets] = useState<CareerAsset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [privacyFilter, setPrivacyFilter] = useState<string>('all');
  const [showAssetForm, setShowAssetForm] = useState<boolean>(false);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [assetForm, setAssetForm] = useState<AssetFormState>(() => createEmptyAssetForm());
  const [savingAsset, setSavingAsset] = useState<boolean>(false);
  const [expandedHistoryAssetId, setExpandedHistoryAssetId] = useState<string | null>(null);
  const [revisionsByAsset, setRevisionsByAsset] = useState<Record<string, AssetRevision[]>>({});
  const [loadingRevisionsId, setLoadingRevisionsId] = useState<string | null>(null);
  const [rollingBackRevId, setRollingBackRevId] = useState<string | null>(null);

  // === 4. 職缺客製與模板中心（Templates）狀態 ===
  const [templates, setTemplates] = useState<ResumeTemplate[]>([]);
  const [jdUrlInput, setJdUrlInput] = useState<string>('');
  const [jdRawTextInput, setJdRawTextInput] = useState<string>('');
  const [showJdPasteFallback, setShowJdPasteFallback] = useState<boolean>(false);
  const [jdPasteNotice, setJdPasteNotice] = useState<string>('');
  const [parsingJd, setParsingJd] = useState<boolean>(false);
  const [parsedJd, setParsedJd] = useState<JDRequirements | null>(null);
  const [compileName, setCompileName] = useState<string>('');
  const [compileKind, setCompileKind] = useState<'jd_snapshot' | 'role_preset'>('jd_snapshot');
  const [compilePlatform, setCompilePlatform] = useState<TargetPlatform>('ats_pdf');
  const [compileLayout, setCompileLayout] = useState<LayoutVariant>('104_ats');
  const [compilingResume, setCompilingResume] = useState<boolean>(false);
  const [showManualTplCreator, setShowManualTplCreator] = useState<boolean>(false);
  const [manualTplName, setManualTplName] = useState<string>('');
  const [manualTplPlatform, setManualTplPlatform] = useState<TargetPlatform>('ats_pdf');
  const [manualTplLayout, setManualTplLayout] = useState<LayoutVariant>('104_ats');
  const [manualTplAssetIds, setManualTplAssetIds] = useState<Record<string, boolean>>({});
  const [savingTemplate, setSavingTemplate] = useState<boolean>(false);
  const [editingTemplate, setEditingTemplate] = useState<ResumeTemplate | null>(null);

  // === 5. 多平台匯出（Export）狀態 ===
  const [exportTemplateId, setExportTemplateId] = useState<string>('');
  const [exportLayout, setExportLayout] = useState<LayoutVariant>('104_ats');
  const [profile, setProfile] = useState<ResumeProfileInfo>(() => ({
    name: currentUser.value?.displayName || '',
    email: currentUser.value?.email || '',
    headline: '',
    location: '',
  }));
  const [copiedSectionId, setCopiedSectionId] = useState<string | null>(null);

  const loadSeqRef = useRef<number>(0);
  const assetFilterInitializedRef = useRef<boolean>(false);
  const copyResetTimerRef = useRef<number | null>(null);

  const applyDefaultMarkSelections = useCallback((nextMarks: SourceMark[]) => {
    const map: Record<string, boolean> = {};
    for (const mark of nextMarks) {
      map[makeMarkKey(mark.docId, mark.blockId)] =
        mark.status === 'active' && Boolean(mark.needsExtraction) && !isEmptyMarkContent(mark);
    }
    setSelectedMarkKeys(map);
  }, []);

  const syncCandidates = useCallback((nextCandidates: AssetCandidate[]) => {
    setCandidates(nextCandidates);
    setCandidateForms((prev) => {
      const fresh = buildCandidateFormMap(nextCandidates);
      for (const id of Object.keys(fresh)) {
        if (prev[id]) {
          fresh[id] = {
            ...fresh[id],
            followUpAnswer: prev[id].followUpAnswer,
            privacyTier: prev[id].privacyTier,
          };
        }
      }
      return fresh;
    });
  }, []);

  const handleApiErrorAlert = useCallback((err: unknown, fallbackTitle: string) => {
    if (err instanceof CareerVaultApiError) {
      if (err.status === 402) {
        setHubAlert({
          tone: 'warning',
          title: '託管 AI 點數不足',
          detail: err.message || '目前工作區託管 AI 額度已用盡，可前往 AI 設定填寫自備 BYOK 金鑰（免扣點），或改用手動建立資產。',
          showAiSettingsAction: true,
          showManualAssetAction: true,
        });
        return;
      }
      if (err.status === 429) {
        const waitHint = err.retryAfter ? `請於約 ${err.retryAfter} 秒後再試。` : '請稍候數秒再重試。';
        setHubAlert({
          tone: 'warning',
          title: 'AI 併發處理達上限',
          detail: `${err.message || '目前系統正在處理多筆提煉任務。'} ${waitHint}`,
        });
        return;
      }
      if (err.code === 'AI_UNAVAILABLE_MANUAL_ONLY') {
        setAiManualOnly(true);
        setHubAlert({
          tone: 'info',
          title: '目前為離線／純手動模式',
          detail: '工作區尚未設定可用 AI 金鑰或處於無額度狀態。您仍可免費手動建立職涯資產、維護版本歷史與匯出靜態履歷模板。',
          showAiSettingsAction: true,
          showManualAssetAction: true,
        });
        return;
      }
      const isAiCallFailure =
        fallbackTitle.includes('AI') ||
        /AI API|HTTP 400|modalities|模型/i.test(err.message || '');
      setHubAlert({
        tone: 'danger',
        title: fallbackTitle,
        detail: err.message,
        showAiSettingsAction: isAiCallFailure,
      });
      return;
    }
    const rawMsg = err instanceof Error ? err.message : '發生未知錯誤，請稍後再試';
    setHubAlert({
      tone: 'danger',
      title: fallbackTitle,
      detail: rawMsg,
      showAiSettingsAction: fallbackTitle.includes('AI') || /AI API|HTTP 400|modalities|模型/i.test(rawMsg),
    });
  }, []);

  const refreshWorkspaceData = useCallback(async () => {
    if (!workspaceId) return;
    const seq = ++loadSeqRef.current;
    setInitialLoading(true);
    setHubAlert(null);

    const [entRes, marksRes, candRes, assetsRes, tplRes] = await Promise.allSettled([
      getEntitlement(workspaceId),
      listMarks(workspaceId, false),
      listCandidates(workspaceId),
      listAssets(workspaceId),
      listTemplates(workspaceId),
    ]);

    if (seq !== loadSeqRef.current) return;

    if (entRes.status === 'fulfilled' && entRes.value) {
      setEntitlement(entRes.value);
      if (entRes.value.hasByok || entRes.value.managedCreditsLeft > 0) {
        setAiManualOnly(false);
      }
    }
    if (marksRes.status === 'fulfilled') {
      setMarks(marksRes.value);
      applyDefaultMarkSelections(marksRes.value);
    }
    if (candRes.status === 'fulfilled') {
      syncCandidates(candRes.value);
    }
    if (assetsRes.status === 'fulfilled') {
      setAssets(assetsRes.value);
    }
    if (tplRes.status === 'fulfilled') {
      setTemplates(tplRes.value);
      setExportTemplateId((prev) => {
        if (prev && tplRes.value.some((t) => t.id === prev)) return prev;
        return tplRes.value[0]?.id || '';
      });
      if (tplRes.value[0]?.layoutVariant) {
        setExportLayout(tplRes.value[0].layoutVariant);
      }
    }

    setInitialLoading(false);
  }, [workspaceId, applyDefaultMarkSelections, syncCandidates]);

  useEffect(() => {
    assetFilterInitializedRef.current = false;
    setSearchTerm('');
    setCategoryFilter('all');
    setPrivacyFilter('all');
    setExpandedHistoryAssetId(null);
    setEditingTemplate(null);
    void refreshWorkspaceData();
  }, [workspaceId, refreshWorkspaceData]);

  // 資產庫搜尋與篩選（防抖 250ms 呼叫後端 FTS5 API）
  useEffect(() => {
    if (!workspaceId) return;
    if (!assetFilterInitializedRef.current) {
      assetFilterInitializedRef.current = true;
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setAssetsLoading(true);
      try {
        const result = await listAssets(workspaceId, {
          q: searchTerm,
          category: categoryFilter,
          privacyTier: privacyFilter,
        });
        if (!cancelled) {
          setAssets(result);
        }
      } catch (err) {
        if (!cancelled) {
          handleApiErrorAlert(err, '搜尋職涯資產失敗');
        }
      } finally {
        if (!cancelled) {
          setAssetsLoading(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workspaceId, searchTerm, categoryFilter, privacyFilter, handleApiErrorAlert]);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  // === 衍生狀態 ===
  const activeMarks = useMemo(
    () => marks.filter((m) => m.status !== 'removed'),
    [marks]
  );

  const selectedMarksList = useMemo(
    () =>
      activeMarks.filter((m) => Boolean(selectedMarkKeys[makeMarkKey(m.docId, m.blockId)])),
    [activeMarks, selectedMarkKeys]
  );

  const pendingCandidates = useMemo(
    () => candidates.filter((c) => c.status === 'pending'),
    [candidates]
  );

  const exportableAssets = useMemo(
    () => assets.filter((a) => a.privacyTier !== 'private_only'),
    [assets]
  );

  const activeExportTemplate = useMemo(() => {
    if (!templates.length) return null;
    return templates.find((t) => t.id === exportTemplateId) || templates[0] || null;
  }, [templates, exportTemplateId]);

  const sections104 = useMemo(() => {
    if (!activeExportTemplate) return [];
    return build104Sections(activeExportTemplate, profile.name);
  }, [activeExportTemplate, profile.name]);

  const aiModeSummary = useMemo(() => {
    if (entitlement?.hasByok) {
      return {
        kind: 'byok' as const,
        label: 'BYOK 免扣點直通',
        sub: '已偵測工作區自備 AI 金鑰，不消耗託管點數',
      };
    }
    if (!aiManualOnly && entitlement && entitlement.planTier !== 'none' && entitlement.managedCreditsLeft > 0) {
      return {
        kind: 'managed' as const,
        label: `託管 AI 剩餘 ${entitlement.managedCreditsLeft} 點`,
        sub: entitlement.planTier === 'trial' ? '試用方案' : '託管額度方案',
      };
    }
    return {
      kind: 'manual' as const,
      label: '離線手動模式',
      sub: '手動建立資產與套用靜態模板完全可用',
    };
  }, [entitlement, aiManualOnly]);

  // === Inbox 操作 ===
  const handleToggleMark = useCallback((mark: SourceMark) => {
    const key = makeMarkKey(mark.docId, mark.blockId);
    setSelectedMarkKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleSelectAllMarks = useCallback(
    (checked: boolean) => {
      const next: Record<string, boolean> = {};
      let selectedCount = 0;
      for (const mark of activeMarks) {
        const shouldCheck = checked && !isEmptyMarkContent(mark);
        next[makeMarkKey(mark.docId, mark.blockId)] = shouldCheck;
        if (shouldCheck) selectedCount += 1;
      }
      setSelectedMarkKeys(next);
      if (checked && activeMarks.length > 0 && selectedCount === 0) {
        showHubToast('目前標記段落皆無文字或附圖，請先點右側「原筆記」補上內容');
      }
    },
    [activeMarks]
  );

  const handleRescanMarks = useCallback(async () => {
    setRescanningMarks(true);
    setHubAlert(null);
    playUISound('click');
    try {
      const scanned = await listMarks(workspaceId, true);
      setMarks(scanned);
      applyDefaultMarkSelections(scanned);
      showHubToast(`已完成工作區掃描，共找到 ${scanned.filter((m) => m.status !== 'removed').length} 筆標記素材`);
    } catch (err) {
      handleApiErrorAlert(err, '重新掃描標記素材失敗');
    } finally {
      setRescanningMarks(false);
    }
  }, [workspaceId, applyDefaultMarkSelections, handleApiErrorAlert]);

  const handleExtractSelected = useCallback(async () => {
    if (selectedMarksList.length === 0) {
      showHubToast('請先勾選至少 1 筆標記素材');
      return;
    }
    const batch = selectedMarksList.slice(0, MAX_EXTRACT_BATCH);
    if (selectedMarksList.length > MAX_EXTRACT_BATCH) {
      showHubToast(`單次提煉上限為 ${MAX_EXTRACT_BATCH} 筆，將先提煉前 ${MAX_EXTRACT_BATCH} 筆素材`);
    }
    setExtracting(true);
    setHubAlert(null);
    playUISound('ai');
    try {
      const result = await extractCandidates(
        workspaceId,
        batch.map((m) => ({ docId: m.docId, blockId: m.blockId }))
      );
      if (typeof result.managedCreditsLeft === 'number') {
        setEntitlement((prev) =>
          prev
            ? {
                ...prev,
                managedCreditsLeft: result.managedCreditsLeft as number,
                creditsUsedTotal: prev.creditsUsedTotal + (result.creditsDeducted || 0),
              }
            : prev
        );
      }
      const [refreshedCandidates, refreshedMarks] = await Promise.all([
        listCandidates(workspaceId),
        listMarks(workspaceId, false),
      ]);
      syncCandidates(
        refreshedCandidates.length > 0 ? refreshedCandidates : result.candidates
      );
      setMarks(refreshedMarks);
      applyDefaultMarkSelections(refreshedMarks);
      playUISound('complete');
      showHubToast(`AI 已提煉 ${result.candidates.length} 筆待審候選草稿，請檢核後拍板入庫`);
    } catch (err) {
      handleApiErrorAlert(err, 'AI 批次提煉失敗');
    } finally {
      setExtracting(false);
    }
  }, [
    workspaceId,
    selectedMarksList,
    syncCandidates,
    applyDefaultMarkSelections,
    handleApiErrorAlert,
  ]);

  const updateCandidateField = useCallback(
    <K extends keyof CandidateFormState>(candidateId: string, field: K, value: CandidateFormState[K]) => {
      setCandidateForms((prev) => ({
        ...prev,
        [candidateId]: {
          ...(prev[candidateId] || {
            title: '',
            org: '',
            role: '',
            situation: '',
            task: '',
            action: '',
            result: '',
            followUpAnswer: '',
            privacyTier: 'anonymized',
          }),
          [field]: value,
        },
      }));
    },
    []
  );

  const handleApproveCandidate = useCallback(
    async (candidate: AssetCandidate) => {
      const form = candidateForms[candidate.id];
      const draft: CareerAssetDraft = {
        category: candidate.draftAsset?.category || 'project',
        org: form?.org ?? candidate.draftAsset?.org ?? '',
        role: form?.role ?? candidate.draftAsset?.role ?? '',
        title: (form?.title ?? candidate.draftAsset?.title ?? '').trim() || '未命名職涯資產',
        startIso: candidate.draftAsset?.startIso || '',
        endIso: candidate.draftAsset?.endIso || '',
        star: {
          situation: form?.situation ?? candidate.draftAsset?.star?.situation ?? '',
          task: form?.task ?? candidate.draftAsset?.star?.task ?? '',
          action: form?.action ?? candidate.draftAsset?.star?.action ?? '',
          result: form?.result ?? candidate.draftAsset?.star?.result ?? '',
        },
        metrics: candidate.draftAsset?.metrics || [],
        skills: candidate.draftAsset?.skills || [],
        privacyTier: form?.privacyTier || candidate.draftAsset?.privacyTier || 'anonymized',
      };

      setBusyCandidateId(candidate.id);
      setHubAlert(null);
      try {
        const created = await approveCandidate(workspaceId, candidate.id, {
          asset: draft,
          followUpAnswer: form?.followUpAnswer?.trim() || undefined,
          privacyTier: draft.privacyTier,
        });
        setCandidates((prev) => prev.filter((c) => c.id !== candidate.id));
        setAssets((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
        const refreshedMarks = await listMarks(workspaceId, false).catch(() => null);
        if (refreshedMarks) {
          setMarks(refreshedMarks);
          applyDefaultMarkSelections(refreshedMarks);
        }
        playUISound('complete');
        showHubToast(`已拍板入庫：「${created.title}」`);
      } catch (err) {
        handleApiErrorAlert(err, '拍板入庫失敗');
      } finally {
        setBusyCandidateId(null);
      }
    },
    [workspaceId, candidateForms, applyDefaultMarkSelections, handleApiErrorAlert]
  );

  const handleIgnoreCandidate = useCallback(
    async (candidate: AssetCandidate) => {
      setBusyCandidateId(candidate.id);
      setHubAlert(null);
      try {
        await ignoreCandidate(workspaceId, candidate.id);
        setCandidates((prev) => prev.filter((c) => c.id !== candidate.id));
        playUISound('click');
        showHubToast('已忽略該候選草稿（原文變動前將不再重複提名）');
      } catch (err) {
        handleApiErrorAlert(err, '忽略候選草稿失敗');
      } finally {
        setBusyCandidateId(null);
      }
    },
    [workspaceId, handleApiErrorAlert]
  );

  // === Assets 操作 ===
  const openCreateAssetForm = useCallback(() => {
    setEditingAssetId(null);
    setAssetForm(createEmptyAssetForm());
    setShowAssetForm(true);
    setActiveTab('assets');
  }, []);

  const openEditAssetForm = useCallback((asset: CareerAsset) => {
    setEditingAssetId(asset.id);
    setAssetForm(assetToFormState(asset));
    setShowAssetForm(true);
  }, []);

  const handleSubmitAssetForm = useCallback(
    async (e: Event) => {
      e.preventDefault();
      const title = assetForm.title.trim();
      if (!title) {
        showHubToast('請輸入職涯資產標題');
        return;
      }
      const draft: CareerAssetDraft = {
        category: assetForm.category,
        title,
        org: assetForm.org.trim(),
        role: assetForm.role.trim(),
        startIso: assetForm.startIso.trim(),
        endIso: assetForm.endIso.trim(),
        star: {
          situation: assetForm.situation.trim(),
          task: assetForm.task.trim(),
          action: assetForm.action.trim(),
          result: assetForm.result.trim(),
        },
        metrics: parseDelimitedList(assetForm.metricsText),
        skills: parseDelimitedList(assetForm.skillsText),
        privacyTier: assetForm.privacyTier,
      };

      setSavingAsset(true);
      setHubAlert(null);
      try {
        if (editingAssetId) {
          const updated = await updateAsset(workspaceId, editingAssetId, {
            ...draft,
            changeReason: assetForm.changeReason.trim() || '手動更新資產內容',
          });
          setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
          if (expandedHistoryAssetId === updated.id) {
            const revs = await listAssetRevisions(workspaceId, updated.id).catch(() => null);
            if (revs) {
              setRevisionsByAsset((prev) => ({ ...prev, [updated.id]: revs }));
            }
          }
          showHubToast(`已更新資產「${updated.title}」（v${updated.version}）`);
        } else {
          const created = await createAsset(workspaceId, draft);
          setAssets((prev) => [created, ...prev]);
          showHubToast(`已手動建立職涯資產「${created.title}」`);
        }
        playUISound('complete');
        setShowAssetForm(false);
        setEditingAssetId(null);
        setAssetForm(createEmptyAssetForm());
      } catch (err) {
        handleApiErrorAlert(err, editingAssetId ? '更新職涯資產失敗' : '建立職涯資產失敗');
      } finally {
        setSavingAsset(false);
      }
    },
    [workspaceId, assetForm, editingAssetId, expandedHistoryAssetId, handleApiErrorAlert]
  );

  const handleDeleteAsset = useCallback(
    async (asset: CareerAsset) => {
      setHubAlert(null);
      try {
        await deleteAsset(workspaceId, asset.id);
        setAssets((prev) => prev.filter((a) => a.id !== asset.id));
        if (expandedHistoryAssetId === asset.id) setExpandedHistoryAssetId(null);
        playUISound('click');
        showHubToast(`已移除職涯資產「${asset.title}」`);
      } catch (err) {
        handleApiErrorAlert(err, '刪除職涯資產失敗');
      }
    },
    [workspaceId, expandedHistoryAssetId, handleApiErrorAlert]
  );

  const handleToggleAssetHistory = useCallback(
    async (assetId: string) => {
      if (expandedHistoryAssetId === assetId) {
        setExpandedHistoryAssetId(null);
        return;
      }
      setExpandedHistoryAssetId(assetId);
      setLoadingRevisionsId(assetId);
      try {
        const revs = await listAssetRevisions(workspaceId, assetId);
        setRevisionsByAsset((prev) => ({ ...prev, [assetId]: revs }));
      } catch (err) {
        handleApiErrorAlert(err, '無法載入版本歷史');
      } finally {
        setLoadingRevisionsId(null);
      }
    },
    [workspaceId, expandedHistoryAssetId, handleApiErrorAlert]
  );

  const handleRollbackAsset = useCallback(
    async (assetId: string, revision: AssetRevision) => {
      setRollingBackRevId(revision.revisionId);
      setHubAlert(null);
      try {
        const restored = await rollbackAsset(workspaceId, assetId, revision.revisionId);
        setAssets((prev) => prev.map((a) => (a.id === restored.id ? restored : a)));
        const refreshedRevs = await listAssetRevisions(workspaceId, assetId).catch(() => null);
        if (refreshedRevs) {
          setRevisionsByAsset((prev) => ({ ...prev, [assetId]: refreshedRevs }));
        }
        playUISound('complete');
        showHubToast(`已回滾至 v${revision.version} 快照（目前為 v${restored.version}）`);
      } catch (err) {
        handleApiErrorAlert(err, '版本回滾失敗');
      } finally {
        setRollingBackRevId(null);
      }
    },
    [workspaceId, handleApiErrorAlert]
  );

  // === Templates 與職缺解析操作 ===
  const handleParseJd = useCallback(
    async (mode: 'url' | 'rawText') => {
      const urlVal = jdUrlInput.trim();
      const rawVal = jdRawTextInput.trim();
      if (mode === 'url' && !urlVal) {
        showHubToast('請輸入職缺頁面網址');
        return;
      }
      if (mode === 'rawText' && !rawVal) {
        showHubToast('請貼上職缺說明純文字內容');
        return;
      }

      setParsingJd(true);
      setHubAlert(null);
      setJdPasteNotice('');
      playUISound('ai');
      try {
        const res = await parseJobDescription(
          workspaceId,
          mode === 'url' ? { url: urlVal } : { url: urlVal || undefined, rawText: rawVal }
        );
        setParsedJd(res.requirements);
        if (res.requirements?.title && !compileName.trim()) {
          const suffix = res.requirements.company ? ` - ${res.requirements.company}` : '';
          setCompileName(`${res.requirements.title}${suffix}`);
        }
        playUISound('complete');
        showHubToast(`職缺解析完成：${res.requirements.title || '已萃取需求技能'}`);
      } catch (err) {
        if (err instanceof CareerVaultApiError && err.code === 'FETCH_BLOCKED_USE_PASTE') {
          setShowJdPasteFallback(true);
          setJdPasteNotice(
            err.message ||
              '該職缺網站已阻擋自動讀取，請改貼上職缺說明純文字進行解析。'
          );
          return;
        }
        handleApiErrorAlert(err, '解析職缺說明失敗');
      } finally {
        setParsingJd(false);
      }
    },
    [workspaceId, jdUrlInput, jdRawTextInput, compileName, handleApiErrorAlert]
  );

  const handleCompileResume = useCallback(async () => {
    setCompilingResume(true);
    setHubAlert(null);
    playUISound('ai');
    try {
      const generated = await compileResumeTemplate(workspaceId, {
        name:
          compileName.trim() ||
          parsedJd?.title?.trim() ||
          (compileKind === 'role_preset' ? '常駐角色履歷模板' : '職缺客製履歷'),
        kind: compileKind,
        targetPlatform: compilePlatform,
        layoutVariant: compileLayout,
        jdUrl: jdUrlInput.trim() || undefined,
        jdRawText: jdRawTextInput.trim() || undefined,
        jdRequirements: parsedJd || undefined,
        saveTemplate: true,
      });
      setTemplates((prev) => [generated, ...prev.filter((t) => t.id !== generated.id)]);
      setExportTemplateId(generated.id);
      setExportLayout(generated.layoutVariant || compileLayout);
      setEditingTemplate(generated);
      playUISound('complete');
      showHubToast(`已生成零幻覺客製履歷「${generated.name}」（共 ${generated.selectedItems.length} 條實證項目）`);
    } catch (err) {
      handleApiErrorAlert(err, '生成客製履歷失敗');
    } finally {
      setCompilingResume(false);
    }
  }, [
    workspaceId,
    compileName,
    compileKind,
    compilePlatform,
    compileLayout,
    jdUrlInput,
    jdRawTextInput,
    parsedJd,
    handleApiErrorAlert,
  ]);

  const handleCreateManualTemplate = useCallback(async () => {
    const name = manualTplName.trim();
    if (!name) {
      showHubToast('請輸入常駐模板名稱');
      return;
    }
    const chosenAssets = exportableAssets.filter((a) => Boolean(manualTplAssetIds[a.id]));
    const items = (chosenAssets.length > 0 ? chosenAssets : exportableAssets.slice(0, 5)).map(
      assetToCompiledItem
    );

    const draft: ResumeTemplateDraft = {
      name,
      kind: 'role_preset',
      targetPlatform: manualTplPlatform,
      layoutVariant: manualTplLayout,
      jdUrl: '',
      jdRawText: '',
      selectedItems: items,
    };

    setSavingTemplate(true);
    setHubAlert(null);
    try {
      const created = await createTemplate(workspaceId, draft);
      setTemplates((prev) => [created, ...prev]);
      setExportTemplateId(created.id);
      setExportLayout(created.layoutVariant);
      setShowManualTplCreator(false);
      setManualTplName('');
      setManualTplAssetIds({});
      playUISound('complete');
      showHubToast(`已建立常駐模板「${created.name}」`);
    } catch (err) {
      handleApiErrorAlert(err, '建立常駐模板失敗');
    } finally {
      setSavingTemplate(false);
    }
  }, [
    workspaceId,
    manualTplName,
    manualTplPlatform,
    manualTplLayout,
    manualTplAssetIds,
    exportableAssets,
    handleApiErrorAlert,
  ]);

  const handleMoveEditingItem = useCallback((index: number, delta: -1 | 1) => {
    setEditingTemplate((prev) => {
      if (!prev) return prev;
      const target = index + delta;
      if (target < 0 || target >= prev.selectedItems.length) return prev;
      const nextItems = [...prev.selectedItems];
      const [moved] = nextItems.splice(index, 1);
      nextItems.splice(target, 0, moved);
      return { ...prev, selectedItems: nextItems };
    });
  }, []);

  const handleUpdateEditingItem = useCallback(
    (index: number, patch: Partial<CompiledResumeItem>) => {
      setEditingTemplate((prev) => {
        if (!prev) return prev;
        const nextItems = prev.selectedItems.map((item, idx) =>
          idx === index ? { ...item, ...patch } : item
        );
        return { ...prev, selectedItems: nextItems };
      });
    },
    []
  );

  const handleRemoveEditingItem = useCallback((index: number) => {
    setEditingTemplate((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        selectedItems: prev.selectedItems.filter((_, idx) => idx !== index),
      };
    });
  }, []);

  const handleSaveEditingTemplate = useCallback(async () => {
    if (!editingTemplate) return;
    setSavingTemplate(true);
    setHubAlert(null);
    try {
      const updated = await updateTemplate(workspaceId, editingTemplate.id, {
        name: editingTemplate.name.trim() || '未命名模板',
        kind: editingTemplate.kind,
        targetPlatform: editingTemplate.targetPlatform,
        layoutVariant: editingTemplate.layoutVariant,
        jdUrl: editingTemplate.jdUrl || '',
        jdRawText: editingTemplate.jdRawText || '',
        jdRequirements: editingTemplate.jdRequirements,
        selectedItems: editingTemplate.selectedItems,
      });
      setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setEditingTemplate(updated);
      playUISound('complete');
      showHubToast(`已儲存模板「${updated.name}」`);
    } catch (err) {
      handleApiErrorAlert(err, '更新履歷模板失敗');
    } finally {
      setSavingTemplate(false);
    }
  }, [workspaceId, editingTemplate, handleApiErrorAlert]);

  const handleDeleteTemplate = useCallback(
    async (tpl: ResumeTemplate) => {
      setHubAlert(null);
      try {
        await deleteTemplate(workspaceId, tpl.id);
        setTemplates((prev) => {
          const remaining = prev.filter((t) => t.id !== tpl.id);
          if (exportTemplateId === tpl.id) {
            setExportTemplateId(remaining[0]?.id || '');
          }
          return remaining;
        });
        if (editingTemplate?.id === tpl.id) {
          setEditingTemplate(null);
        }
        playUISound('click');
        showHubToast(`已刪除模板「${tpl.name}」`);
      } catch (err) {
        handleApiErrorAlert(err, '刪除履歷模板失敗');
      }
    },
    [workspaceId, exportTemplateId, editingTemplate, handleApiErrorAlert]
  );

  const handleGoToExport = useCallback((tpl: ResumeTemplate) => {
    setExportTemplateId(tpl.id);
    setExportLayout(tpl.layoutVariant || '104_ats');
    setActiveTab('export');
    playUISound('click');
  }, []);

  // === Export 操作 ===
  const handleCopySection = useCallback(async (sectionId: string, content: string, label: string) => {
    if (!content.trim()) {
      showHubToast(`「${label}」目前為空，無法複製`);
      return;
    }
    const ok = await copyTextWithFallback(content);
    if (ok) {
      playUISound('complete');
      setCopiedSectionId(sectionId);
      showHubToast(`已複製「${label}」至剪貼簿`);
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopiedSectionId(null);
      }, 2200);
    } else {
      showHubToast('複製失敗，請手動選取文字複製');
    }
  }, []);

  const handleDownloadJsonResume = useCallback(() => {
    if (!activeExportTemplate) {
      showHubToast('請先選擇一份履歷模板');
      return;
    }
    const payload = buildJsonResumeWithVC(activeExportTemplate, assets, profile);
    const jsonText = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const safeName = (activeExportTemplate.name || 'resume')
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
      .slice(0, 48);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}_json_resume_vc2.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    playUISound('complete');
    showHubToast('已下載 JSON Resume（含 W3C VC 2.0 預留憑證結構）');
  }, [activeExportTemplate, assets, profile]);

  const handleCopyJsonResume = useCallback(async () => {
    if (!activeExportTemplate) return;
    const payload = buildJsonResumeWithVC(activeExportTemplate, assets, profile);
    const ok = await copyTextWithFallback(JSON.stringify(payload, null, 2));
    if (ok) {
      playUISound('complete');
      showHubToast('已複製 JSON Resume (VC 2.0) 至剪貼簿');
    }
  }, [activeExportTemplate, assets, profile]);

  return (
    <div class="cv-hub" data-testid="career-vault-hub">
      {/* 頂部工作台狀態列 */}
      <header class="cv-hub__header no-print">
        <div class="cv-hub__brand">
          <div class="cv-hub__brand-icon">
            <GemIcon size={20} />
          </div>
          <div class="cv-hub__brand-text">
            <h1 class="cv-hub__title">職涯資產庫</h1>
            <p class="cv-hub__subtitle">
              從日常筆記沉澱可溯源 STAR 實績，零幻覺編譯多平台履歷
            </p>
          </div>
        </div>

        <div class="cv-hub__status-bar">
          <div
            class={`cv-ai-badge cv-ai-badge--${aiModeSummary.kind}`}
            data-testid="cv-ai-status-badge"
            title={aiModeSummary.sub}
          >
            <GeminiSparkleIcon size={14} gradient={aiModeSummary.kind !== 'manual'} />
            <span>{aiModeSummary.label}</span>
          </div>

          {onOpenAiSettings && (
            <button
              type="button"
              class="cv-btn cv-btn--ghost"
              data-testid="cv-open-ai-settings-btn"
              onClick={() => {
                playUISound('click');
                onOpenAiSettings();
              }}
            >
              <SettingsIcon size={15} />
              <span>AI 金鑰設定</span>
            </button>
          )}

          <button
            type="button"
            class="cv-btn cv-btn--ghost"
            onClick={() => {
              playUISound('click');
              void refreshWorkspaceData();
            }}
            disabled={initialLoading}
            title="重新同步工作區資料"
          >
            <RefreshIcon size={15} />
          </button>
        </div>
      </header>

      {/* 4 分頁導覽列 */}
      <nav class="cv-tabs no-print" role="tablist" aria-label="職涯資產庫工作區分頁">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'inbox'}
          class={`cv-tab ${activeTab === 'inbox' ? 'is-active' : ''}`}
          data-testid="cv-tab-inbox"
          onClick={() => {
            playUISound('click');
            setActiveTab('inbox');
          }}
        >
          <SparklesIcon size={15} />
          <span>提煉收件匣</span>
          {pendingCandidates.length > 0 && (
            <span class="cv-tab__count">{pendingCandidates.length}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'assets'}
          class={`cv-tab ${activeTab === 'assets' ? 'is-active' : ''}`}
          data-testid="cv-tab-assets"
          onClick={() => {
            playUISound('click');
            setActiveTab('assets');
          }}
        >
          <ClipboardListIcon size={15} />
          <span>職涯資產庫</span>
          <span class="cv-tab__count">{assets.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'templates'}
          class={`cv-tab ${activeTab === 'templates' ? 'is-active' : ''}`}
          data-testid="cv-tab-templates"
          onClick={() => {
            playUISound('click');
            setActiveTab('templates');
          }}
        >
          <TargetIcon size={15} />
          <span>職缺客製與模板</span>
          <span class="cv-tab__count">{templates.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'export'}
          class={`cv-tab ${activeTab === 'export' ? 'is-active' : ''}`}
          data-testid="cv-tab-export"
          onClick={() => {
            playUISound('click');
            setActiveTab('export');
          }}
        >
          <DownloadIcon size={15} />
          <span>多平台匯出</span>
        </button>
      </nav>

      {/* 全域錯誤／降級提示橫幅 */}
      {hubAlert && (
        <div
          class={`cv-alert cv-alert--${hubAlert.tone} no-print`}
          role="alert"
          data-testid="cv-hub-alert"
        >
          <AlertTriangleIcon size={16} />
          <div class="cv-alert__body">
            <strong>{hubAlert.title}</strong>
            <p>{hubAlert.detail}</p>
            <div class="cv-alert__actions">
              {hubAlert.showAiSettingsAction && onOpenAiSettings && (
                <button
                  type="button"
                  class="cv-btn cv-btn--secondary cv-btn--sm"
                  data-testid="cv-alert-open-ai-settings"
                  onClick={onOpenAiSettings}
                >
                  {hubAlert.tone === 'danger' ? '調整 AI 模型／金鑰設定' : '前往設定 BYOK 金鑰'}
                </button>
              )}
              {hubAlert.showManualAssetAction && (
                <button
                  type="button"
                  class="cv-btn cv-btn--secondary cv-btn--sm"
                  onClick={openCreateAssetForm}
                >
                  改用手動新增資產
                </button>
              )}
              <button
                type="button"
                class="cv-btn cv-btn--ghost cv-btn--sm"
                onClick={() => setHubAlert(null)}
              >
                關閉提示
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 分頁內容區 */}
      <div class="cv-hub__body">
        {/* ==================== TAB 1: 提煉收件匣 ==================== */}
        {activeTab === 'inbox' && (
          <div class="cv-panel-stack" data-testid="cv-panel-inbox">
            {/* 上半：近期標記素材勾選池 */}
            <section class="cv-section-card">
              <div class="cv-section-card__head">
                <div>
                  <h2 class="cv-section-card__title">近期標記素材勾選池</h2>
                  <p class="cv-section-card__desc">
                    在任意筆記輸入 <code>/+職涯資產庫</code> 標記段落。新標記或已修改段落預設勾選；已提煉未變動段落預設略過。
                  </p>
                </div>
                <div class="cv-toolbar-actions">
                  <button
                    type="button"
                    class="cv-btn cv-btn--ghost cv-btn--sm"
                    onClick={() => handleSelectAllMarks(true)}
                    disabled={activeMarks.length === 0}
                  >
                    全選
                  </button>
                  <button
                    type="button"
                    class="cv-btn cv-btn--ghost cv-btn--sm"
                    onClick={() => handleSelectAllMarks(false)}
                    disabled={selectedMarksList.length === 0}
                  >
                    取消全選
                  </button>
                  <button
                    type="button"
                    class="cv-btn cv-btn--secondary cv-btn--sm"
                    data-testid="cv-rescan-marks-btn"
                    onClick={handleRescanMarks}
                    disabled={rescanningMarks}
                  >
                    <RefreshIcon size={14} />
                    <span>{rescanningMarks ? '掃描中…' : '重新掃描'}</span>
                  </button>
                  <button
                    type="button"
                    class="cv-btn cv-btn--primary cv-btn--sm"
                    data-testid="cv-extract-batch-btn"
                    onClick={handleExtractSelected}
                    disabled={extracting || selectedMarksList.length === 0}
                  >
                    <SparklesIcon size={14} />
                    <span>
                      {extracting
                        ? 'AI 提煉中…'
                        : `AI 批次提煉 (${selectedMarksList.length}/${Math.min(activeMarks.length, MAX_EXTRACT_BATCH)})`}
                    </span>
                  </button>
                </div>
              </div>

              {activeMarks.length === 0 ? (
                <div class="cv-empty-state" data-testid="cv-marks-empty">
                  <FileTextIcon size={24} />
                  <p>目前尚未偵測到標記素材。請於筆記段落使用「/+職涯資產庫」標記，或點擊「重新掃描」。</p>
                </div>
              ) : (
                <ul class="cv-marks-list" data-testid="cv-marks-list">
                  {activeMarks.map((mark) => {
                    const key = makeMarkKey(mark.docId, mark.blockId);
                    const checked = Boolean(selectedMarkKeys[key]);
                    const isEmptyMark = isEmptyMarkContent(mark);
                    return (
                      <li
                        key={key}
                        class={`cv-mark-row ${checked ? 'is-selected' : ''}`}
                        data-testid={`cv-mark-row-${mark.blockId}`}
                      >
                        <label class="cv-mark-row__check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleMark(mark)}
                            aria-label={`勾選素材 ${mark.docTitle}`}
                          />
                        </label>
                        <div class="cv-mark-row__main">
                          <div class="cv-mark-row__meta">
                            <span class="cv-mark-row__doc">{mark.docTitle || '未命名筆記'}</span>
                            <span
                              class={`cv-pill ${
                                mark.needsExtraction ? 'cv-pill--primary' : 'cv-pill--muted'
                              }`}
                            >
                              {mark.needsExtraction ? '新標記 / 已修改' : '已提煉未變動'}
                            </span>
                            {isEmptyMark && (
                              <span
                                class="cv-pill cv-pill--warning"
                                data-testid={`cv-mark-empty-pill-${mark.blockId}`}
                              >
                                缺少內容
                              </span>
                            )}
                            {mark.imageRefs && mark.imageRefs.length > 0 && (
                              <span class="cv-pill cv-pill--lavender">
                                附圖 {mark.imageRefs.length} 張
                              </span>
                            )}
                          </div>
                          <p class="cv-mark-row__excerpt">
                            {isEmptyMark
                              ? '（此標記段落目前沒有文字或附圖，請點右側「原筆記」補上經歷內容，或改標記有內容的段落）'
                              : mark.contentText || '（僅含圖片素材）'}
                          </p>
                        </div>
                        {onNavigateToBlock && (
                          <button
                            type="button"
                            class="cv-btn cv-btn--ghost cv-btn--sm"
                            onClick={() => onNavigateToBlock(mark.docId, mark.blockId)}
                            title="跳回原始筆記區塊"
                          >
                            <LinkIcon size={14} />
                            <span>原筆記</span>
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* 下半：待審候選草稿收件匣 */}
            <section class="cv-section-card">
              <div class="cv-section-card__head">
                <div>
                  <h2 class="cv-section-card__title">待審候選草稿（AI 提名 ＋ 人類拍板）</h2>
                  <p class="cv-section-card__desc">
                    所有 AI 提煉草稿須經您確認量化數據與隱私分級後，才會寫入正式職涯資產庫。
                  </p>
                </div>
              </div>

              {pendingCandidates.length === 0 ? (
                <div class="cv-empty-state" data-testid="cv-candidates-empty">
                  <CheckCircleIcon size={24} />
                  <p>目前沒有待審候選草稿。請從上方勾選標記素材觸發提煉，或直接前往資產庫手動新增。</p>
                </div>
              ) : (
                <div class="cv-card-grid" data-testid="cv-candidates-list">
                  {pendingCandidates.map((cand) => {
                    const form = candidateForms[cand.id] || {
                      title: cand.draftAsset?.title || '',
                      org: cand.draftAsset?.org || '',
                      role: cand.draftAsset?.role || '',
                      situation: cand.draftAsset?.star?.situation || '',
                      task: cand.draftAsset?.star?.task || '',
                      action: cand.draftAsset?.star?.action || '',
                      result: cand.draftAsset?.star?.result || '',
                      followUpAnswer: '',
                      privacyTier: cand.draftAsset?.privacyTier || 'anonymized',
                    };
                    const isBusy = busyCandidateId === cand.id;

                    return (
                      <article
                        key={cand.id}
                        class="cv-candidate-card"
                        data-testid={`cv-candidate-card-${cand.id}`}
                      >
                        <div class="cv-candidate-card__head">
                          <span class="cv-pill cv-pill--primary">
                            {CATEGORY_LABELS[cand.draftAsset?.category || 'project']}
                          </span>
                          {onNavigateToBlock && (
                            <button
                              type="button"
                              class="cv-btn cv-btn--ghost cv-btn--sm"
                              data-testid={`cv-candidate-source-${cand.id}`}
                              onClick={() => onNavigateToBlock(cand.sourceDocId, cand.sourceBlockId)}
                            >
                              <LinkIcon size={14} />
                              <span>原始筆記溯源</span>
                            </button>
                          )}
                        </div>

                        <div class="cv-form-row">
                          <label class="cv-field">
                            <span>標題</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={form.title}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'title',
                                  (e.currentTarget as HTMLInputElement).value
                                )
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>組織 / 公司</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={form.org}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'org',
                                  (e.currentTarget as HTMLInputElement).value
                                )
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>角色 / 職稱</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={form.role}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'role',
                                  (e.currentTarget as HTMLInputElement).value
                                )
                              }
                            />
                          </label>
                        </div>

                        <div class="cv-star-grid">
                          <label class="cv-field">
                            <span>S — 情境 (Situation)</span>
                            <textarea
                              class="cv-textarea"
                              rows={2}
                              value={form.situation}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'situation',
                                  (e.currentTarget as HTMLTextAreaElement).value
                                )
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>T — 任務 (Task)</span>
                            <textarea
                              class="cv-textarea"
                              rows={2}
                              value={form.task}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'task',
                                  (e.currentTarget as HTMLTextAreaElement).value
                                )
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>A — 行動 (Action)</span>
                            <textarea
                              class="cv-textarea"
                              rows={2}
                              value={form.action}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'action',
                                  (e.currentTarget as HTMLTextAreaElement).value
                                )
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>R — 成果 (Result)</span>
                            <textarea
                              class="cv-textarea"
                              rows={2}
                              value={form.result}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'result',
                                  (e.currentTarget as HTMLTextAreaElement).value
                                )
                              }
                            />
                          </label>
                        </div>

                        {(cand.draftAsset?.metrics?.length > 0 ||
                          cand.draftAsset?.skills?.length > 0) && (
                          <div class="cv-chip-row">
                            {(cand.draftAsset?.metrics || []).map((m, idx) => (
                              <span key={`cm-${idx}`} class="cv-pill cv-pill--success">
                                {m}
                              </span>
                            ))}
                            {(cand.draftAsset?.skills || []).map((s, idx) => (
                              <span key={`cs-${idx}`} class="cv-pill cv-pill--muted">
                                {s}
                              </span>
                            ))}
                          </div>
                        )}

                        {cand.followUpQuestion && (
                          <div class="cv-followup-box">
                            <p class="cv-followup-box__question">
                              <SparklesIcon size={14} />
                              <span>AI 量化微追問：{cand.followUpQuestion}</span>
                            </p>
                            <input
                              type="text"
                              class="cv-input"
                              data-testid={`cv-candidate-followup-${cand.id}`}
                              placeholder="補充具體數據、百分比或規模（選填）"
                              value={form.followUpAnswer}
                              onInput={(e) =>
                                updateCandidateField(
                                  cand.id,
                                  'followUpAnswer',
                                  (e.currentTarget as HTMLInputElement).value
                                )
                              }
                            />
                          </div>
                        )}

                        <fieldset class="cv-privacy-fieldset">
                          <legend>入庫隱私分級</legend>
                          <div class="cv-privacy-options">
                            {(['private_only', 'anonymized', 'public_ready'] as PrivacyTier[]).map(
                              (tier) => (
                                <label
                                  key={tier}
                                  class={`cv-privacy-option ${
                                    form.privacyTier === tier ? 'is-selected' : ''
                                  }`}
                                >
                                  <input
                                    type="radio"
                                    name={`privacy-${cand.id}`}
                                    value={tier}
                                    checked={form.privacyTier === tier}
                                    onChange={() =>
                                      updateCandidateField(cand.id, 'privacyTier', tier)
                                    }
                                  />
                                  <span class="cv-privacy-option__label">
                                    {PRIVACY_LABELS[tier].label}
                                  </span>
                                  <span class="cv-privacy-option__hint">
                                    {PRIVACY_LABELS[tier].hint}
                                  </span>
                                </label>
                              )
                            )}
                          </div>
                        </fieldset>

                        <div class="cv-candidate-card__footer">
                          <button
                            type="button"
                            class="cv-btn cv-btn--ghost"
                            data-testid={`cv-ignore-candidate-${cand.id}`}
                            disabled={isBusy}
                            onClick={() => handleIgnoreCandidate(cand)}
                          >
                            忽略此草稿
                          </button>
                          <button
                            type="button"
                            class="cv-btn cv-btn--primary"
                            data-testid={`cv-approve-candidate-${cand.id}`}
                            disabled={isBusy}
                            onClick={() => handleApproveCandidate(cand)}
                          >
                            <CheckIcon size={15} />
                            <span>{isBusy ? '入庫中…' : '拍板入庫'}</span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ==================== TAB 2: 職涯資產庫 ==================== */}
        {activeTab === 'assets' && (
          <div class="cv-panel-stack" data-testid="cv-panel-assets">
            <section class="cv-section-card">
              <div class="cv-assets-toolbar">
                <div class="cv-search-box">
                  <SearchIcon size={15} />
                  <input
                    type="search"
                    class="cv-input cv-input--search"
                    data-testid="cv-assets-search-input"
                    placeholder="搜尋標題、組織、STAR 成果或技能關鍵字 (FTS5)…"
                    value={searchTerm}
                    onInput={(e) => setSearchTerm((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>

                <select
                  class="cv-select"
                  aria-label="分類篩選"
                  data-testid="cv-assets-category-filter"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter((e.currentTarget as HTMLSelectElement).value)}
                >
                  <option value="all">全部分類</option>
                  <option value="experience">工作經歷</option>
                  <option value="project">專案成就</option>
                  <option value="skill">專業技能</option>
                  <option value="cert">證照認證</option>
                </select>

                <select
                  class="cv-select"
                  aria-label="隱私分級篩選"
                  data-testid="cv-assets-privacy-filter"
                  value={privacyFilter}
                  onChange={(e) => setPrivacyFilter((e.currentTarget as HTMLSelectElement).value)}
                >
                  <option value="all">全部隱私等級</option>
                  <option value="public_ready">公開就緒</option>
                  <option value="anonymized">脫敏可投遞</option>
                  <option value="private_only">機密僅自存</option>
                </select>

                <button
                  type="button"
                  class="cv-btn cv-btn--primary"
                  data-testid="cv-add-asset-btn"
                  onClick={openCreateAssetForm}
                >
                  <PlusIcon size={15} />
                  <span>手動新增資產</span>
                </button>
              </div>

              {/* 手動新增 / 編輯表單 */}
              {showAssetForm && (
                <form
                  class="cv-editor-drawer"
                  data-testid="cv-asset-form"
                  onSubmit={handleSubmitAssetForm}
                >
                  <div class="cv-editor-drawer__head">
                    <h3>{editingAssetId ? '編輯職涯資產（將自動建立新版本快照）' : '手動新增職涯資產'}</h3>
                    <button
                      type="button"
                      class="cv-btn cv-btn--ghost cv-btn--sm"
                      onClick={() => {
                        setShowAssetForm(false);
                        setEditingAssetId(null);
                      }}
                    >
                      取消
                    </button>
                  </div>

                  <div class="cv-form-row">
                    <label class="cv-field">
                      <span>分類</span>
                      <select
                        class="cv-select"
                        value={assetForm.category}
                        onChange={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            category: (e.currentTarget as HTMLSelectElement)
                              .value as CareerAssetCategory,
                          }))
                        }
                      >
                        <option value="experience">工作經歷</option>
                        <option value="project">專案成就</option>
                        <option value="skill">專業技能</option>
                        <option value="cert">證照認證</option>
                      </select>
                    </label>
                    <label class="cv-field">
                      <span>標題 *</span>
                      <input
                        type="text"
                        class="cv-input"
                        required
                        placeholder="例：主導支付風控重構降延遲 42%"
                        value={assetForm.title}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            title: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>隱私等級</span>
                      <select
                        class="cv-select"
                        value={assetForm.privacyTier}
                        onChange={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            privacyTier: (e.currentTarget as HTMLSelectElement).value as PrivacyTier,
                          }))
                        }
                      >
                        <option value="public_ready">公開就緒</option>
                        <option value="anonymized">脫敏可投遞</option>
                        <option value="private_only">機密僅自存</option>
                      </select>
                    </label>
                  </div>

                  <div class="cv-form-row">
                    <label class="cv-field">
                      <span>公司 / 組織</span>
                      <input
                        type="text"
                        class="cv-input"
                        value={assetForm.org}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            org: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>角色 / 職稱</span>
                      <input
                        type="text"
                        class="cv-input"
                        value={assetForm.role}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            role: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>開始時間</span>
                      <input
                        type="text"
                        class="cv-input"
                        placeholder="YYYY-MM"
                        value={assetForm.startIso}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            startIso: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>結束時間</span>
                      <input
                        type="text"
                        class="cv-input"
                        placeholder="YYYY-MM 或 Present"
                        value={assetForm.endIso}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            endIso: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <div class="cv-star-grid">
                    <label class="cv-field">
                      <span>Situation (情境)</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        value={assetForm.situation}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            situation: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>Task (任務)</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        value={assetForm.task}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            task: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>Action (行動)</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        value={assetForm.action}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            action: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>Result (成果)</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        value={assetForm.result}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            result: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <div class="cv-form-row">
                    <label class="cv-field">
                      <span>量化指標（逗號或換行分隔）</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        placeholder="例：P99 延遲降低 42%, 轉換率提升 18%"
                        value={assetForm.metricsText}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            metricsText: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>技能標籤（逗號分隔）</span>
                      <textarea
                        class="cv-textarea"
                        rows={2}
                        placeholder="例：Go, TypeScript, SQLite, Preact"
                        value={assetForm.skillsText}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            skillsText: (e.currentTarget as HTMLTextAreaElement).value,
                          }))
                        }
                      />
                    </label>
                  </div>

                  {editingAssetId && (
                    <label class="cv-field">
                      <span>變更備註（寫入不可變版本紀錄）</span>
                      <input
                        type="text"
                        class="cv-input"
                        placeholder="例：補齊 Q4 營運成效數據"
                        value={assetForm.changeReason}
                        onInput={(e) =>
                          setAssetForm((prev) => ({
                            ...prev,
                            changeReason: (e.currentTarget as HTMLInputElement).value,
                          }))
                        }
                      />
                    </label>
                  )}

                  <div class="cv-editor-drawer__footer">
                    <button
                      type="submit"
                      class="cv-btn cv-btn--primary"
                      data-testid="cv-save-asset-btn"
                      disabled={savingAsset}
                    >
                      <CheckIcon size={15} />
                      <span>{savingAsset ? '儲存中…' : editingAssetId ? '儲存新版本' : '建立資產'}</span>
                    </button>
                  </div>
                </form>
              )}

              {/* 資產卡片清單 */}
              {assetsLoading ? (
                <div class="cv-empty-state">
                  <p>正在檢索職涯資產…</p>
                </div>
              ) : assets.length === 0 ? (
                <div class="cv-empty-state" data-testid="cv-assets-empty">
                  <ClipboardListIcon size={24} />
                  <p>目前查無符合條件的職涯資產，請調整篩選或點擊「手動新增資產」。</p>
                </div>
              ) : (
                <div class="cv-card-grid" data-testid="cv-assets-list">
                  {assets.map((asset) => {
                    const isHistoryOpen = expandedHistoryAssetId === asset.id;
                    const revs = revisionsByAsset[asset.id] || [];
                    const period = [asset.startIso, asset.endIso].filter(Boolean).join(' – ');

                    return (
                      <article
                        key={asset.id}
                        class="cv-asset-card"
                        data-testid={`cv-asset-card-${asset.id}`}
                      >
                        <div class="cv-asset-card__head">
                          <div class="cv-chip-row">
                            <span class="cv-pill cv-pill--primary">
                              {CATEGORY_LABELS[asset.category] || asset.category}
                            </span>
                            <span
                              class={`cv-pill ${
                                asset.privacyTier === 'private_only'
                                  ? 'cv-pill--danger'
                                  : asset.privacyTier === 'anonymized'
                                  ? 'cv-pill--warning'
                                  : 'cv-pill--success'
                              }`}
                            >
                              {asset.privacyTier === 'private_only' && <LockIcon size={12} />}
                              <span>{PRIVACY_LABELS[asset.privacyTier]?.label || asset.privacyTier}</span>
                            </span>
                            <span class="cv-pill cv-pill--lavender">
                              {TRUST_LABELS[asset.trustTier] || asset.trustTier}
                            </span>
                          </div>
                          {period && <span class="cv-asset-card__period">{period}</span>}
                        </div>

                        <h3 class="cv-asset-card__title">{asset.title}</h3>
                        {(asset.org || asset.role) && (
                          <p class="cv-asset-card__sub">
                            {[asset.org, asset.role].filter(Boolean).join(' · ')}
                          </p>
                        )}

                        <dl class="cv-star-summary">
                          {asset.star?.situation && (
                            <div>
                              <dt>S</dt>
                              <dd>{asset.star.situation}</dd>
                            </div>
                          )}
                          {asset.star?.task && (
                            <div>
                              <dt>T</dt>
                              <dd>{asset.star.task}</dd>
                            </div>
                          )}
                          {asset.star?.action && (
                            <div>
                              <dt>A</dt>
                              <dd>{asset.star.action}</dd>
                            </div>
                          )}
                          {asset.star?.result && (
                            <div>
                              <dt>R</dt>
                              <dd>{asset.star.result}</dd>
                            </div>
                          )}
                        </dl>

                        {(asset.metrics?.length > 0 || asset.skills?.length > 0) && (
                          <div class="cv-chip-row">
                            {(asset.metrics || []).map((m, idx) => (
                              <span key={`am-${idx}`} class="cv-pill cv-pill--success">
                                {m}
                              </span>
                            ))}
                            {(asset.skills || []).map((s, idx) => (
                              <span key={`as-${idx}`} class="cv-pill cv-pill--muted">
                                {s}
                              </span>
                            ))}
                          </div>
                        )}

                        <div class="cv-asset-card__actions">
                          {asset.evidence?.docId &&
                            asset.evidence?.blockId &&
                            onNavigateToBlock && (
                              <button
                                type="button"
                                class="cv-btn cv-btn--ghost cv-btn--sm"
                                data-testid={`cv-asset-source-${asset.id}`}
                                onClick={() =>
                                  onNavigateToBlock(
                                    asset.evidence!.docId,
                                    asset.evidence!.blockId
                                  )
                                }
                              >
                                <LinkIcon size={14} />
                                <span>溯源原筆記</span>
                              </button>
                            )}

                          <button
                            type="button"
                            class="cv-btn cv-btn--ghost cv-btn--sm"
                            data-testid={`cv-asset-history-btn-${asset.id}`}
                            onClick={() => handleToggleAssetHistory(asset.id)}
                          >
                            <HistoryIcon size={14} />
                            <span>版本歷史 (v{asset.version})</span>
                          </button>

                          <button
                            type="button"
                            class="cv-btn cv-btn--ghost cv-btn--sm"
                            onClick={() => openEditAssetForm(asset)}
                          >
                            <EditIcon size={14} />
                            <span>編輯</span>
                          </button>

                          <button
                            type="button"
                            class="cv-btn cv-btn--ghost cv-btn--sm cv-btn--danger-text"
                            onClick={() => handleDeleteAsset(asset)}
                          >
                            <TrashIcon size={14} />
                            <span>刪除</span>
                          </button>
                        </div>

                        {/* Append-only 版本歷史展開區 */}
                        {isHistoryOpen && (
                          <div
                            class="cv-revision-drawer"
                            data-testid={`cv-asset-revisions-${asset.id}`}
                          >
                            <div class="cv-revision-drawer__title">不可變版本快照紀錄</div>
                            {loadingRevisionsId === asset.id ? (
                              <p class="cv-muted-text">載入版本歷史中…</p>
                            ) : revs.length === 0 ? (
                              <p class="cv-muted-text">尚無歷史修訂紀錄</p>
                            ) : (
                              <ul class="cv-revision-list">
                                {revs.map((rev) => (
                                  <li key={rev.revisionId} class="cv-revision-item">
                                    <div class="cv-revision-item__info">
                                      <strong>
                                        v{rev.version} · {rev.snapshot?.title || asset.title}
                                      </strong>
                                      <span>
                                        {rev.changeReason || '快照記錄'} ·{' '}
                                        {formatTimestamp(rev.createdAt)}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      class="cv-btn cv-btn--secondary cv-btn--sm"
                                      data-testid={`cv-rollback-btn-${rev.revisionId}`}
                                      disabled={rollingBackRevId === rev.revisionId}
                                      onClick={() => handleRollbackAsset(asset.id, rev)}
                                    >
                                      {rollingBackRevId === rev.revisionId
                                        ? '回滾中…'
                                        : '回滾至此版本'}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ==================== TAB 3: 職缺客製與模板中心 ==================== */}
        {activeTab === 'templates' && (
          <div class="cv-panel-stack" data-testid="cv-panel-templates">
            {/* 職缺解析與零幻覺編譯 */}
            <section class="cv-section-card">
              <div class="cv-section-card__head">
                <div>
                  <h2 class="cv-section-card__title">職缺解析與零幻覺客製履歷</h2>
                  <p class="cv-section-card__desc">
                    編譯時系統自動硬排除所有「機密僅自存」資產，並強制驗證每條履歷輸出皆綁定真實 <code>asset_id</code>。
                  </p>
                </div>
                <button
                  type="button"
                  class="cv-btn cv-btn--secondary cv-btn--sm"
                  data-testid="cv-manual-template-btn"
                  onClick={() => setShowManualTplCreator((v) => !v)}
                >
                  <PlusIcon size={14} />
                  <span>{showManualTplCreator ? '收起手動建立' : '手動建立常駐模板'}</span>
                </button>
              </div>

              <div class="cv-jd-parse-bar">
                <input
                  type="url"
                  class="cv-input"
                  data-testid="cv-jd-url-input"
                  placeholder="貼上目標職缺網址 (https://...)"
                  value={jdUrlInput}
                  onInput={(e) => setJdUrlInput((e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="cv-btn cv-btn--primary"
                  data-testid="cv-jd-parse-url-btn"
                  disabled={parsingJd}
                  onClick={() => handleParseJd('url')}
                >
                  <TargetIcon size={15} />
                  <span>{parsingJd ? '解析中…' : '解析職缺'}</span>
                </button>
                <button
                  type="button"
                  class="cv-btn cv-btn--ghost"
                  data-testid="cv-toggle-jd-paste-btn"
                  onClick={() => setShowJdPasteFallback((v) => !v)}
                >
                  {showJdPasteFallback ? '隱藏純文字欄' : '改貼職缺純文字'}
                </button>
              </div>

              {/* 反爬備援：職缺純文字貼上區 */}
              {showJdPasteFallback && (
                <div class="cv-jd-paste-box" data-testid="cv-jd-paste-area">
                  {jdPasteNotice && (
                    <p class="cv-jd-paste-box__notice" data-testid="cv-jd-blocked-notice">
                      <AlertTriangleIcon size={14} />
                      <span>{jdPasteNotice}</span>
                    </p>
                  )}
                  <label class="cv-field">
                    <span>貼上職缺說明純文字</span>
                    <textarea
                      class="cv-textarea"
                      rows={5}
                      data-testid="cv-jd-raw-textarea"
                      placeholder="將目標職缺的職務說明、必備條件與加分項目直接複製貼上於此…"
                      value={jdRawTextInput}
                      onInput={(e) =>
                        setJdRawTextInput((e.currentTarget as HTMLTextAreaElement).value)
                      }
                    />
                  </label>
                  <div class="cv-toolbar-actions">
                    <button
                      type="button"
                      class="cv-btn cv-btn--secondary cv-btn--sm"
                      data-testid="cv-jd-parse-raw-btn"
                      disabled={parsingJd}
                      onClick={() => handleParseJd('rawText')}
                    >
                      {parsingJd ? '解析中…' : '解析職缺純文字'}
                    </button>
                  </div>
                </div>
              )}

              {/* 已解析職缺要件卡片 */}
              {parsedJd && (
                <div class="cv-jd-summary" data-testid="cv-jd-requirements-card">
                  <div class="cv-jd-summary__head">
                    <h3>
                      {parsedJd.title}
                      {parsedJd.company ? ` — ${parsedJd.company}` : ''}
                    </h3>
                    {parsedJd.summary && <p>{parsedJd.summary}</p>}
                  </div>
                  <div class="cv-jd-summary__groups">
                    {parsedJd.mustHaveSkills?.length > 0 && (
                      <div>
                        <span class="cv-jd-summary__label">必備技能</span>
                        <div class="cv-chip-row">
                          {parsedJd.mustHaveSkills.map((s, idx) => (
                            <span key={`mh-${idx}`} class="cv-pill cv-pill--primary">
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {parsedJd.niceToHaveSkills?.length > 0 && (
                      <div>
                        <span class="cv-jd-summary__label">加分條件</span>
                        <div class="cv-chip-row">
                          {parsedJd.niceToHaveSkills.map((s, idx) => (
                            <span key={`nh-${idx}`} class="cv-pill cv-pill--lavender">
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {parsedJd.keywords?.length > 0 && (
                      <div>
                        <span class="cv-jd-summary__label">ATS 關鍵字</span>
                        <div class="cv-chip-row">
                          {parsedJd.keywords.map((k, idx) => (
                            <span key={`kw-${idx}`} class="cv-pill cv-pill--muted">
                              {k}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 零幻覺編譯設定列 */}
              <div class="cv-compile-bar">
                <label class="cv-field">
                  <span>模板名稱</span>
                  <input
                    type="text"
                    class="cv-input"
                    placeholder="例：資深後端工程師 — 雲端支付"
                    value={compileName}
                    onInput={(e) => setCompileName((e.currentTarget as HTMLInputElement).value)}
                  />
                </label>
                <label class="cv-field">
                  <span>模板性質</span>
                  <select
                    class="cv-select"
                    value={compileKind}
                    onChange={(e) =>
                      setCompileKind(
                        (e.currentTarget as HTMLSelectElement).value as 'jd_snapshot' | 'role_preset'
                      )
                    }
                  >
                    <option value="jd_snapshot">職缺客製快照</option>
                    <option value="role_preset">常駐角色模板</option>
                  </select>
                </label>
                <label class="cv-field">
                  <span>目標平台</span>
                  <select
                    class="cv-select"
                    value={compilePlatform}
                    onChange={(e) =>
                      setCompilePlatform(
                        (e.currentTarget as HTMLSelectElement).value as TargetPlatform
                      )
                    }
                  >
                    {(Object.keys(PLATFORM_LABELS) as TargetPlatform[]).map((p) => (
                      <option key={p} value={p}>
                        {PLATFORM_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </label>
                <label class="cv-field">
                  <span>預設版型</span>
                  <select
                    class="cv-select"
                    value={compileLayout}
                    onChange={(e) =>
                      setCompileLayout(
                        (e.currentTarget as HTMLSelectElement).value as LayoutVariant
                      )
                    }
                  >
                    {LAYOUT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  class="cv-btn cv-btn--primary"
                  data-testid="cv-compile-resume-btn"
                  disabled={compilingResume}
                  onClick={handleCompileResume}
                >
                  <SparklesIcon size={15} />
                  <span>{compilingResume ? '編譯中…' : '生成零幻覺客製履歷'}</span>
                </button>
              </div>

              {/* 手動建立常駐模板（離線 / 無額度可用） */}
              {showManualTplCreator && (
                <div class="cv-editor-drawer" data-testid="cv-manual-template-form">
                  <div class="cv-editor-drawer__head">
                    <h3>手動建立常駐角色模板（自動排除機密資產）</h3>
                  </div>
                  <div class="cv-form-row">
                    <label class="cv-field">
                      <span>常駐模板名稱 *</span>
                      <input
                        type="text"
                        class="cv-input"
                        placeholder="例：資深全端工程師（通用中文版）"
                        value={manualTplName}
                        onInput={(e) =>
                          setManualTplName((e.currentTarget as HTMLInputElement).value)
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>目標平台</span>
                      <select
                        class="cv-select"
                        value={manualTplPlatform}
                        onChange={(e) =>
                          setManualTplPlatform(
                            (e.currentTarget as HTMLSelectElement).value as TargetPlatform
                          )
                        }
                      >
                        {(Object.keys(PLATFORM_LABELS) as TargetPlatform[]).map((p) => (
                          <option key={p} value={p}>
                            {PLATFORM_LABELS[p]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class="cv-field">
                      <span>預設版型</span>
                      <select
                        class="cv-select"
                        value={manualTplLayout}
                        onChange={(e) =>
                          setManualTplLayout(
                            (e.currentTarget as HTMLSelectElement).value as LayoutVariant
                          )
                        }
                      >
                        {LAYOUT_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div class="cv-manual-asset-picker">
                    <span class="cv-jd-summary__label">
                      勾選納入模板的非機密資產（未勾選時預設帶入前 5 筆）：
                    </span>
                    {exportableAssets.length === 0 ? (
                      <p class="cv-muted-text">尚無可供投遞的非機密資產，仍可先建立空白模板。</p>
                    ) : (
                      <div class="cv-checkbox-grid">
                        {exportableAssets.map((a) => (
                          <label key={a.id} class="cv-checkbox-pill">
                            <input
                              type="checkbox"
                              checked={Boolean(manualTplAssetIds[a.id])}
                              onChange={() =>
                                setManualTplAssetIds((prev) => ({
                                  ...prev,
                                  [a.id]: !prev[a.id],
                                }))
                              }
                            />
                            <span>
                              [{CATEGORY_LABELS[a.category]}] {a.title}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  <div class="cv-editor-drawer__footer">
                    <button
                      type="button"
                      class="cv-btn cv-btn--primary"
                      disabled={savingTemplate}
                      onClick={handleCreateManualTemplate}
                    >
                      <CheckIcon size={15} />
                      <span>{savingTemplate ? '建立中…' : '建立常駐模板'}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* 已儲存模板列表 */}
            <section class="cv-section-card">
              <div class="cv-section-card__head">
                <div>
                  <h2 class="cv-section-card__title">履歷模板庫（常駐角色 ＋ 職缺快照）</h2>
                </div>
              </div>

              {templates.length === 0 ? (
                <div class="cv-empty-state" data-testid="cv-templates-empty">
                  <FileTextIcon size={24} />
                  <p>尚未建立任何履歷模板。可透過上方「生成零幻覺客製履歷」或「手動建立常駐模板」。</p>
                </div>
              ) : (
                <div class="cv-card-grid" data-testid="cv-templates-list">
                  {templates.map((tpl) => (
                    <article
                      key={tpl.id}
                      class={`cv-template-card ${
                        editingTemplate?.id === tpl.id ? 'is-selected' : ''
                      }`}
                      data-testid={`cv-template-card-${tpl.id}`}
                    >
                      <div class="cv-template-card__head">
                        <div class="cv-chip-row">
                          <span
                            class={`cv-pill ${
                              tpl.kind === 'jd_snapshot' ? 'cv-pill--primary' : 'cv-pill--lavender'
                            }`}
                          >
                            {tpl.kind === 'jd_snapshot' ? '職缺客製' : '常駐角色'}
                          </span>
                          <span class="cv-pill cv-pill--muted">
                            {PLATFORM_LABELS[tpl.targetPlatform] || tpl.targetPlatform}
                          </span>
                        </div>
                        <span class="cv-muted-text">{tpl.selectedItems?.length || 0} 條目</span>
                      </div>

                      <h3 class="cv-template-card__title">{tpl.name}</h3>
                      {tpl.jdRequirements?.title && (
                        <p class="cv-muted-text">
                          目標職缺：{tpl.jdRequirements.title}
                          {tpl.jdRequirements.company ? `（${tpl.jdRequirements.company}）` : ''}
                        </p>
                      )}

                      <div class="cv-asset-card__actions">
                        <button
                          type="button"
                          class="cv-btn cv-btn--primary cv-btn--sm"
                          onClick={() => handleGoToExport(tpl)}
                        >
                          <DownloadIcon size={14} />
                          <span>匯出預覽</span>
                        </button>
                        <button
                          type="button"
                          class="cv-btn cv-btn--secondary cv-btn--sm"
                          onClick={() => setEditingTemplate(tpl)}
                        >
                          <EditIcon size={14} />
                          <span>編輯條目</span>
                        </button>
                        <button
                          type="button"
                          class="cv-btn cv-btn--ghost cv-btn--sm cv-btn--danger-text"
                          onClick={() => handleDeleteTemplate(tpl)}
                        >
                          <TrashIcon size={14} />
                          <span>刪除</span>
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}

              {/* 模板條目微調與排序編輯器 */}
              {editingTemplate && (
                <div class="cv-editor-drawer" data-testid="cv-template-editor">
                  <div class="cv-editor-drawer__head">
                    <h3>編輯模板條目與排序：{editingTemplate.name}</h3>
                    <div class="cv-toolbar-actions">
                      <button
                        type="button"
                        class="cv-btn cv-btn--ghost cv-btn--sm"
                        onClick={() => setEditingTemplate(null)}
                      >
                        收起
                      </button>
                      <button
                        type="button"
                        class="cv-btn cv-btn--primary cv-btn--sm"
                        data-testid="cv-save-template-btn"
                        disabled={savingTemplate}
                        onClick={handleSaveEditingTemplate}
                      >
                        <CheckIcon size={14} />
                        <span>{savingTemplate ? '儲存中…' : '儲存模板修改'}</span>
                      </button>
                    </div>
                  </div>

                  <div class="cv-form-row">
                    <label class="cv-field">
                      <span>模板名稱</span>
                      <input
                        type="text"
                        class="cv-input"
                        value={editingTemplate.name}
                        onInput={(e) =>
                          setEditingTemplate((prev) =>
                            prev
                              ? { ...prev, name: (e.currentTarget as HTMLInputElement).value }
                              : prev
                          )
                        }
                      />
                    </label>
                    <label class="cv-field">
                      <span>預設列印版型</span>
                      <select
                        class="cv-select"
                        value={editingTemplate.layoutVariant}
                        onChange={(e) =>
                          setEditingTemplate((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  layoutVariant: (e.currentTarget as HTMLSelectElement)
                                    .value as LayoutVariant,
                                }
                              : prev
                          )
                        }
                      >
                        {LAYOUT_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div class="cv-template-items-editor">
                    {editingTemplate.selectedItems.map((item, idx) => (
                      <div key={item.id} class="cv-template-item-row">
                        <div class="cv-template-item-row__head">
                          <span class="cv-pill cv-pill--muted">
                            #{idx + 1} · {item.section}
                          </span>
                          <span class="cv-muted-text">綁定資產：{item.sourceAssetId}</span>
                          <div class="cv-toolbar-actions">
                            <button
                              type="button"
                              class="cv-btn cv-btn--ghost cv-btn--sm"
                              disabled={idx === 0}
                              onClick={() => handleMoveEditingItem(idx, -1)}
                            >
                              上移
                            </button>
                            <button
                              type="button"
                              class="cv-btn cv-btn--ghost cv-btn--sm"
                              disabled={idx === editingTemplate.selectedItems.length - 1}
                              onClick={() => handleMoveEditingItem(idx, 1)}
                            >
                              下移
                            </button>
                            <button
                              type="button"
                              class="cv-btn cv-btn--ghost cv-btn--sm cv-btn--danger-text"
                              onClick={() => handleRemoveEditingItem(idx)}
                            >
                              移除
                            </button>
                          </div>
                        </div>

                        <div class="cv-form-row">
                          <label class="cv-field">
                            <span>標題</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={item.heading}
                              onInput={(e) =>
                                handleUpdateEditingItem(idx, {
                                  heading: (e.currentTarget as HTMLInputElement).value,
                                })
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>副標題 / 組織</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={item.subheading || ''}
                              onInput={(e) =>
                                handleUpdateEditingItem(idx, {
                                  subheading: (e.currentTarget as HTMLInputElement).value,
                                })
                              }
                            />
                          </label>
                          <label class="cv-field">
                            <span>期間</span>
                            <input
                              type="text"
                              class="cv-input"
                              value={item.period || ''}
                              onInput={(e) =>
                                handleUpdateEditingItem(idx, {
                                  period: (e.currentTarget as HTMLInputElement).value,
                                })
                              }
                            />
                          </label>
                        </div>

                        <label class="cv-field">
                          <span>條列內容（每行一條）</span>
                          <textarea
                            class="cv-textarea"
                            rows={3}
                            value={(item.bullets || []).join('\n')}
                            onInput={(e) =>
                              handleUpdateEditingItem(idx, {
                                bullets: (e.currentTarget as HTMLTextAreaElement).value
                                  .split('\n')
                                  .map((line) => line.trim())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ==================== TAB 4: 多平台匯出 ==================== */}
        {activeTab === 'export' && (
          <div class="cv-panel-stack" data-testid="cv-panel-export">
            <section class="cv-section-card no-print">
              <div class="cv-section-card__head">
                <div>
                  <h2 class="cv-section-card__title">多平台匯出控制中心</h2>
                  <p class="cv-section-card__desc">
                    切換三套原生文字層 ATS PDF 版型、一鍵複製 104 / 1111 分段欄位，或匯出內嵌 W3C VC 2.0 預留欄位的 JSON Resume。
                  </p>
                </div>
                <div class="cv-toolbar-actions">
                  <button
                    type="button"
                    class="cv-btn cv-btn--secondary"
                    data-testid="cv-copy-json-resume-btn"
                    disabled={!activeExportTemplate}
                    onClick={handleCopyJsonResume}
                  >
                    <CopyIcon size={15} />
                    <span>複製 JSON</span>
                  </button>
                  <button
                    type="button"
                    class="cv-btn cv-btn--primary"
                    data-testid="cv-download-json-resume-btn"
                    disabled={!activeExportTemplate}
                    onClick={handleDownloadJsonResume}
                  >
                    <DownloadIcon size={15} />
                    <span>下載 JSON Resume (VC 2.0 預留)</span>
                  </button>
                </div>
              </div>

              <div class="cv-form-row">
                <label class="cv-field">
                  <span>選擇匯出模板</span>
                  <select
                    class="cv-select"
                    data-testid="cv-export-template-select"
                    value={activeExportTemplate?.id || ''}
                    onChange={(e) => {
                      const nextId = (e.currentTarget as HTMLSelectElement).value;
                      setExportTemplateId(nextId);
                      const found = templates.find((t) => t.id === nextId);
                      if (found?.layoutVariant) setExportLayout(found.layoutVariant);
                    }}
                  >
                    {templates.length === 0 ? (
                      <option value="">（尚未建立模板）</option>
                    ) : (
                      templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}（{t.selectedItems.length} 項）
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label class="cv-field">
                  <span>姓名（顯示於標頭）</span>
                  <input
                    type="text"
                    class="cv-input"
                    placeholder="應徵者姓名"
                    value={profile.name || ''}
                    onInput={(e) =>
                      setProfile((prev) => ({
                        ...prev,
                        name: (e.currentTarget as HTMLInputElement).value,
                      }))
                    }
                  />
                </label>

                <label class="cv-field">
                  <span>聯絡 Email</span>
                  <input
                    type="email"
                    class="cv-input"
                    placeholder="name@example.com"
                    value={profile.email || ''}
                    onInput={(e) =>
                      setProfile((prev) => ({
                        ...prev,
                        email: (e.currentTarget as HTMLInputElement).value,
                      }))
                    }
                  />
                </label>

                <label class="cv-field">
                  <span>目標頭銜（選填）</span>
                  <input
                    type="text"
                    class="cv-input"
                    placeholder="Senior Software Engineer"
                    value={profile.headline || ''}
                    onInput={(e) =>
                      setProfile((prev) => ({
                        ...prev,
                        headline: (e.currentTarget as HTMLInputElement).value,
                      }))
                    }
                  />
                </label>
              </div>

              {/* 三套版型選擇器 */}
              <div class="cv-layout-picker" role="radiogroup" aria-label="ATS PDF 履歷版型">
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    class={`cv-layout-option ${exportLayout === opt.id ? 'is-selected' : ''}`}
                    data-testid={`cv-layout-option-${opt.id}`}
                    onClick={() => {
                      playUISound('click');
                      setExportLayout(opt.id);
                    }}
                  >
                    <strong>{opt.label}</strong>
                    <span>{opt.desc}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* ATS PDF 即時預覽與列印元件 */}
            <section class="cv-section-card cv-section-card--print-host">
              <ResumePrintView
                template={activeExportTemplate}
                layoutVariant={exportLayout}
                profile={profile}
                assets={assets}
                showPrintButton
              />
            </section>

            {/* 104 / 1111 分段複製卡 */}
            {activeExportTemplate && (
              <section class="cv-section-card no-print" data-testid="cv-104-sections">
                <div class="cv-section-card__head">
                  <div>
                    <h2 class="cv-section-card__title">104 / 1111 人力銀行分段複製卡</h2>
                    <p class="cv-section-card__desc">
                      即時統計中英文字數並對齊平台欄位上限，點擊即可單鍵複製貼上投遞。
                    </p>
                  </div>
                </div>

                <div class="cv-card-grid">
                  {sections104.map((sec) => {
                    const overLimit = sec.charCount > sec.charLimit;
                    const isCopied = copiedSectionId === sec.id;
                    return (
                      <article
                        key={sec.id}
                        class="cv-export-section-card"
                        data-testid={`cv-104-card-${sec.id}`}
                      >
                        <div class="cv-export-section-card__head">
                          <div>
                            <h3>{sec.label}</h3>
                            <span
                              class={`cv-char-counter ${overLimit ? 'is-over' : ''}`}
                              data-testid={`cv-104-count-${sec.id}`}
                            >
                              {sec.charCount} 字 · {sec.limitHint}
                            </span>
                          </div>
                          <button
                            type="button"
                            class="cv-btn cv-btn--secondary cv-btn--sm"
                            data-testid={`cv-104-copy-${sec.id}`}
                            onClick={() => handleCopySection(sec.id, sec.content, sec.label)}
                          >
                            {isCopied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                            <span>{isCopied ? '已複製' : '一鍵複製'}</span>
                          </button>
                        </div>
                        <pre class="cv-export-section-card__content">
                          {sec.content || '（此模板尚未包含對應區段內容）'}
                        </pre>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default CareerVaultHub;
