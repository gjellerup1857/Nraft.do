import { token as authTokenSignal } from '../../state/auth';
import {
  ApproveCandidatePayload,
  AssetCandidate,
  AssetRevision,
  CareerAsset,
  CareerAssetDraft,
  CompileResumePayload,
  ExtractCandidateSourceRef,
  ExtractCandidatesResult,
  JDRequirements,
  ListAssetsParams,
  ParseJobDescriptionPayload,
  ParseJobDescriptionResult,
  PluginEntitlementStatus,
  ResumeTemplate,
  ResumeTemplateDraft,
  SourceMark,
  UpdateAssetPayload,
} from './types';

export class CareerVaultApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly retryAfter?: number;

  constructor(
    message: string,
    status: number,
    options?: { code?: string; retryAfter?: number }
  ) {
    super(message);
    this.name = 'CareerVaultApiError';
    this.status = status;
    this.code = options?.code;
    this.retryAfter = options?.retryAfter;
    Object.setPrototypeOf(this, CareerVaultApiError.prototype);
  }
}

function buildPluginBaseUrl(workspaceId: string): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/plugins/career-asset-vault`;
}

function getAuthToken(): string | null {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('nraft_token') : null;
    if (stored) return stored;
  } catch {
    // 忽略儲存區存取限制
  }
  return authTokenSignal.value || null;
}

function buildHeaders(hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  const jwt = getAuthToken();
  if (jwt) {
    headers['Authorization'] = `Bearer ${jwt}`;
  }
  return headers;
}

function notifyUnauthorized(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('nraft:unauthorized', {
        detail: {
          message: '登入憑證已過期或已失效，請重新登入以存取職涯資產庫',
          preserveDocHash: false,
        },
      })
    );
  }
}

function parseRetryAfter(res: Response, body: Record<string, unknown>): number | undefined {
  const headerVal = res.headers?.get?.('Retry-After');
  if (headerVal) {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed > 0) return Math.ceil(parsed);
  }
  const bodyRetry = body.retryAfter ?? body.retry_after;
  if (typeof bodyRetry === 'number' && Number.isFinite(bodyRetry) && bodyRetry > 0) {
    return Math.ceil(bodyRetry);
  }
  return undefined;
}

function extractErrorCode(body: Record<string, unknown>): string | undefined {
  const candidates = [body.code, body.reasonCode, body.errorCode];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  const nestedData = body.data;
  if (nestedData && typeof nestedData === 'object' && !Array.isArray(nestedData)) {
    const dataRecord = nestedData as Record<string, unknown>;
    for (const candidate of [dataRecord.code, dataRecord.reasonCode]) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return undefined;
}

function unwrapEnvelope(json: unknown): unknown {
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    const record = json as Record<string, unknown>;
    if ('data' in record && record.data !== undefined) {
      return record.data;
    }
  }
  return json;
}

async function requestJson<T>(
  url: string,
  init: RequestInit = {},
  fallbackMsg = '職涯資產庫請求失敗'
): Promise<T> {
  const hasBody = init.body !== undefined && init.body !== null;
  const mergedHeaders: Record<string, string> = {
    ...buildHeaders(hasBody),
    ...(init.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? (init.headers as Record<string, string>)
      : {}),
  };

  const res = await fetch(url, {
    ...init,
    headers: mergedHeaders,
  });

  const isUpstreamAI = Boolean(res.headers?.get?.('X-AI-Upstream-Error'));
  const rawBody =
    typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
  const bodyObj: Record<string, unknown> =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : {};

  if (!res.ok || res.status === 401) {
    if (res.status === 401 && !isUpstreamAI) {
      notifyUnauthorized();
    }
    const code = extractErrorCode(bodyObj);
    const retryAfter = parseRetryAfter(res, bodyObj);
    const rawErrorMsg =
      (typeof bodyObj.error === 'string' && bodyObj.error.trim()) ||
      (typeof bodyObj.message === 'string' && bodyObj.message.trim()) ||
      `${fallbackMsg} (HTTP ${res.status})`;
    throw new CareerVaultApiError(rawErrorMsg, res.status, { code, retryAfter });
  }

  // 部分端點（如降級或反爬提示）可能於 200 payload 中附帶明確錯誤代碼
  if (bodyObj.success === false && typeof bodyObj.error === 'string') {
    throw new CareerVaultApiError(bodyObj.error, res.status, {
      code: extractErrorCode(bodyObj),
      retryAfter: parseRetryAfter(res, bodyObj),
    });
  }

  return unwrapEnvelope(rawBody) as T;
}

function normalizeList<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  return [];
}

function normalizeSingle<T>(payload: unknown, keys: string[]): T {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    for (const key of keys) {
      if (rec[key] && typeof rec[key] === 'object') {
        return rec[key] as T;
      }
    }
  }
  return payload as T;
}

export async function getEntitlement(wsId: string): Promise<PluginEntitlementStatus> {
  const url = `${buildPluginBaseUrl(wsId)}/entitlement`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法取得插件授權狀態');
  return normalizeSingle<PluginEntitlementStatus>(data, ['entitlement', 'status']);
}

export async function listMarks(wsId: string, rescan = false): Promise<SourceMark[]> {
  const qs = rescan ? '?rescan=true' : '';
  const url = `${buildPluginBaseUrl(wsId)}/marks${qs}`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法載入標記素材池');
  return normalizeList<SourceMark>(data, ['marks', 'items']);
}

export async function extractCandidates(
  wsId: string,
  items: ExtractCandidateSourceRef[]
): Promise<ExtractCandidatesResult> {
  const url = `${buildPluginBaseUrl(wsId)}/candidates/extract`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify({ items }),
    },
    'AI 批次提煉失敗'
  );

  if (Array.isArray(data)) {
    return { candidates: data as AssetCandidate[] };
  }
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (typeof rec.code === 'string' && rec.code === 'AI_UNAVAILABLE_MANUAL_ONLY') {
      throw new CareerVaultApiError(
        typeof rec.message === 'string' ? rec.message : '目前無可用 AI 金鑰，已降級為手動模式',
        503,
        { code: 'AI_UNAVAILABLE_MANUAL_ONLY' }
      );
    }
    return {
      candidates: normalizeList<AssetCandidate>(rec, ['candidates', 'items']),
      billingMode: typeof rec.billingMode === 'string' ? rec.billingMode : undefined,
      creditsDeducted: typeof rec.creditsDeducted === 'number' ? rec.creditsDeducted : undefined,
      managedCreditsLeft:
        typeof rec.managedCreditsLeft === 'number' ? rec.managedCreditsLeft : undefined,
      skippedCount: typeof rec.skippedCount === 'number' ? rec.skippedCount : undefined,
      warnings: Array.isArray(rec.warnings)
        ? rec.warnings.filter((w): w is string => typeof w === 'string')
        : undefined,
    };
  }
  return { candidates: [] };
}

export async function listCandidates(wsId: string): Promise<AssetCandidate[]> {
  const url = `${buildPluginBaseUrl(wsId)}/candidates`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法載入待審候選草稿');
  return normalizeList<AssetCandidate>(data, ['candidates', 'items']);
}

export async function approveCandidate(
  wsId: string,
  candidateId: string,
  payload: ApproveCandidatePayload
): Promise<CareerAsset> {
  const url = `${buildPluginBaseUrl(wsId)}/candidates/${encodeURIComponent(candidateId)}/approve`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    '拍板入庫失敗'
  );
  return normalizeSingle<CareerAsset>(data, ['asset']);
}

export async function ignoreCandidate(wsId: string, candidateId: string): Promise<void> {
  const url = `${buildPluginBaseUrl(wsId)}/candidates/${encodeURIComponent(candidateId)}/ignore`;
  await requestJson<unknown>(url, { method: 'POST', body: JSON.stringify({}) }, '忽略候選草稿失敗');
}

export async function listAssets(
  wsId: string,
  params?: ListAssetsParams
): Promise<CareerAsset[]> {
  const searchParams = new URLSearchParams();
  if (params?.q && params.q.trim()) searchParams.set('q', params.q.trim());
  if (params?.category && params.category !== 'all') searchParams.set('category', params.category);
  if (params?.skill && params.skill.trim()) searchParams.set('skill', params.skill.trim());
  if (params?.privacyTier && params.privacyTier !== 'all') {
    searchParams.set('privacyTier', params.privacyTier);
  }
  const qs = searchParams.toString();
  const url = `${buildPluginBaseUrl(wsId)}/assets${qs ? `?${qs}` : ''}`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法載入職涯資產');
  return normalizeList<CareerAsset>(data, ['assets', 'items']);
}

export async function createAsset(
  wsId: string,
  draft: CareerAssetDraft
): Promise<CareerAsset> {
  const url = `${buildPluginBaseUrl(wsId)}/assets`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify(draft),
    },
    '建立職涯資產失敗'
  );
  return normalizeSingle<CareerAsset>(data, ['asset']);
}

export async function updateAsset(
  wsId: string,
  assetId: string,
  payload: UpdateAssetPayload
): Promise<CareerAsset> {
  const url = `${buildPluginBaseUrl(wsId)}/assets/${encodeURIComponent(assetId)}`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    '更新職涯資產失敗'
  );
  return normalizeSingle<CareerAsset>(data, ['asset']);
}

export async function deleteAsset(wsId: string, assetId: string): Promise<void> {
  const url = `${buildPluginBaseUrl(wsId)}/assets/${encodeURIComponent(assetId)}`;
  await requestJson<unknown>(url, { method: 'DELETE' }, '刪除職涯資產失敗');
}

export async function listAssetRevisions(
  wsId: string,
  assetId: string
): Promise<AssetRevision[]> {
  const url = `${buildPluginBaseUrl(wsId)}/assets/${encodeURIComponent(assetId)}/revisions`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法載入版本歷史');
  return normalizeList<AssetRevision>(data, ['revisions', 'items']);
}

export async function rollbackAsset(
  wsId: string,
  assetId: string,
  revisionId: string
): Promise<CareerAsset> {
  const url = `${buildPluginBaseUrl(wsId)}/assets/${encodeURIComponent(assetId)}/rollback`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify({ revisionId }),
    },
    '版本回滾失敗'
  );
  return normalizeSingle<CareerAsset>(data, ['asset']);
}

export async function parseJobDescription(
  wsId: string,
  payload: ParseJobDescriptionPayload
): Promise<ParseJobDescriptionResult> {
  const url = `${buildPluginBaseUrl(wsId)}/jd/parse`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    '解析職缺說明失敗'
  );

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rec = data as Record<string, unknown>;
    if (rec.code === 'FETCH_BLOCKED_USE_PASTE') {
      throw new CareerVaultApiError(
        typeof rec.message === 'string'
          ? rec.message
          : '目標網站限制自動讀取，請改貼上職缺純文字內容',
        422,
        { code: 'FETCH_BLOCKED_USE_PASTE' }
      );
    }
    const reqObj =
      (rec.requirements as JDRequirements | undefined) ||
      (rec.jdRequirements as JDRequirements | undefined);
    if (reqObj && typeof reqObj === 'object') {
      return {
        requirements: reqObj,
        jdUrl: typeof rec.jdUrl === 'string' ? rec.jdUrl : payload.url,
        jdRawText: typeof rec.jdRawText === 'string' ? rec.jdRawText : payload.rawText,
        source: typeof rec.source === 'string' ? rec.source : undefined,
      };
    }
    if ('mustHaveSkills' in rec || 'title' in rec) {
      return {
        requirements: rec as unknown as JDRequirements,
        jdUrl: payload.url,
        jdRawText: payload.rawText,
      };
    }
  }

  throw new CareerVaultApiError('職缺解析回傳格式不完整', 502);
}

export async function compileResumeTemplate(
  wsId: string,
  payload: CompileResumePayload
): Promise<ResumeTemplate> {
  const url = `${buildPluginBaseUrl(wsId)}/templates/compile`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    '客製履歷編譯失敗'
  );
  return normalizeSingle<ResumeTemplate>(data, ['template']);
}

export async function listTemplates(wsId: string): Promise<ResumeTemplate[]> {
  const url = `${buildPluginBaseUrl(wsId)}/templates`;
  const data = await requestJson<unknown>(url, { method: 'GET' }, '無法載入履歷模板');
  return normalizeList<ResumeTemplate>(data, ['templates', 'items']);
}

export async function createTemplate(
  wsId: string,
  tpl: ResumeTemplateDraft
): Promise<ResumeTemplate> {
  const url = `${buildPluginBaseUrl(wsId)}/templates`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'POST',
      body: JSON.stringify(tpl),
    },
    '建立履歷模板失敗'
  );
  return normalizeSingle<ResumeTemplate>(data, ['template']);
}

export async function updateTemplate(
  wsId: string,
  tplId: string,
  tpl: ResumeTemplateDraft
): Promise<ResumeTemplate> {
  const url = `${buildPluginBaseUrl(wsId)}/templates/${encodeURIComponent(tplId)}`;
  const data = await requestJson<unknown>(
    url,
    {
      method: 'PUT',
      body: JSON.stringify(tpl),
    },
    '更新履歷模板失敗'
  );
  return normalizeSingle<ResumeTemplate>(data, ['template']);
}

export async function deleteTemplate(wsId: string, tplId: string): Promise<void> {
  const url = `${buildPluginBaseUrl(wsId)}/templates/${encodeURIComponent(tplId)}`;
  await requestJson<unknown>(url, { method: 'DELETE' }, '刪除履歷模板失敗');
}
