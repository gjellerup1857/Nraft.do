import { Document, WorkspaceMeta, GraphData, MindmapNode, DocSummary, WorkspaceSettings, WorkspaceItem, WorkspaceMember, SharedDocItem, AIModelOption, AIConversation, InstalledPluginState, CustomPluginManifest, PluginEntitlementStatus, Block, UnifiedTaskItem, UnifiedTaskCounts, UnifiedTaskStatus, NotificationItem, ReminderItem, BlockCommentItem, LinkPreviewData, DeleteWorkspaceResponse } from '../types';

const API_BASE = '/api/v1';

export class ApiService {
  private static getToken(): string | null {
    return localStorage.getItem('nraft_token');
  }

  private static getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = this.getToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  private static notifyUnauthorized(preserveDocHash = false): void {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('nraft:unauthorized', {
          detail: {
            message: '登入憑證已過期或已失效，請重新登入以存取您的筆記',
            preserveDocHash,
          },
        })
      );
    }
  }

  private static async handleErrorResponse(
    res: Response,
    fallbackMsg: string,
    options?: { skipUnauthorizedRedirect?: boolean; preserveDocHashOn401?: boolean }
  ): Promise<never> {
    const isUpstreamAI = Boolean(res.headers?.get?.('X-AI-Upstream-Error'));
    const errJson = typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
    if (res.status === 401) {
      if (!options?.skipUnauthorizedRedirect && !isUpstreamAI) {
        this.notifyUnauthorized(Boolean(options?.preserveDocHashOn401));
      }
      const rawMsg = errJson?.error || 'Invalid or expired token';
      const err = new Error(
        /unauthorized|401/i.test(rawMsg) ? rawMsg : `Unauthorized (HTTP 401): ${rawMsg}`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    const err = new Error(errJson?.error || `${fallbackMsg} (HTTP ${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }

  private static async requestJSON<T = any>(
    url: string,
    init?: RequestInit,
    options?: { fallbackMsg?: string; skipUnauthorizedRedirect?: boolean; preserveDocHashOn401?: boolean }
  ): Promise<T> {
    const res = await fetch(url, init);
    if (res.status === 401 || res.ok === false) {
      await this.handleErrorResponse(res, options?.fallbackMsg || '請求失敗', options);
    }
    return res.json();
  }

  public static async getAuthConfig(): Promise<{ googleClientId: string }> {
    try {
      const res = await fetch(`${API_BASE}/auth/config`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return { googleClientId: '' };
      const json = await res.json();
      const id = typeof json?.data?.googleClientId === 'string' ? json.data.googleClientId.trim() : '';
      return { googleClientId: id };
    } catch {
      return { googleClientId: '' };
    }
  }

  public static async register(email: string, password: string) {
    const res = await fetch(`${API_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return res.json();
  }

  public static async login(email: string, password: string) {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return res.json();
  }

  public static async ssoLogin(
    provider: string,
    email: string,
    displayName?: string,
    avatarUrl?: string,
    oauthTokens?: { credential?: string; idToken?: string; accessToken?: string }
  ) {
    const res = await fetch(`${API_BASE}/auth/sso`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider,
        email,
        displayName,
        avatarUrl,
        ...(oauthTokens || {}),
      }),
    });
    return res.json();
  }

  public static async googleLogin(credential: string) {
    const res = await fetch(`${API_BASE}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    return res.json();
  }

  public static async getMeta(workspaceId: string): Promise<WorkspaceMeta> {
    const json = await this.requestJSON<{ code?: number; data?: WorkspaceMeta }>(
      `${API_BASE}/workspaces/${workspaceId}/meta`,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入工作區資料失敗' }
    );
    if (!json?.data || typeof json.data !== 'object') {
      throw new Error('伺服器回傳無效的工作區元資料');
    }
    return json.data;
  }

  public static async getDoc(workspaceId: string, docId: string): Promise<{ document: Document; backlinks: DocSummary[]; role?: 'owner' | 'editor' | 'viewer' }> {
    const hasDocHash = typeof window !== 'undefined' && window.location.hash.includes('#doc=');
    const json = await this.requestJSON<{ data: { document: Document; backlinks: DocSummary[]; role?: 'owner' | 'editor' | 'viewer' } }>(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}`,
      { headers: this.getHeaders() },
      { fallbackMsg: '無法讀取文件內容', preserveDocHashOn401: hasDocHash }
    );
    return json.data;
  }

  public static async getPublicDoc(docId: string): Promise<{
    document: Document;
    workspaceId: string;
    role: 'owner' | 'editor' | 'viewer';
    subDocs?: Record<string, Document>;
    ancestors?: Array<{ id: string; title: string }>;
  }> {
    const res = await fetch(`${API_BASE}/public/docs/${docId}`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || '無法讀取公開協作文檔');
    }
    const json = await res.json();
    return json.data;
  }

  private static attachCascadeMeta(
    doc: Document | null | undefined,
    meta: { deletedSubDocIds?: string[]; restoredSubDocIds?: string[] }
  ): Document | null {
    if (!doc || typeof doc !== 'object') return doc || null;
    if (Array.isArray(meta.deletedSubDocIds) || Array.isArray(meta.restoredSubDocIds)) {
      Object.defineProperty(doc, '__cascadeMeta', {
        value: {
          deletedSubDocIds: Array.isArray(meta.deletedSubDocIds) ? meta.deletedSubDocIds : undefined,
          restoredSubDocIds: Array.isArray(meta.restoredSubDocIds) ? meta.restoredSubDocIds : undefined,
        },
        enumerable: false,
        configurable: true,
      });
    }
    return doc;
  }

  public static async savePublicDoc(docId: string, doc: Document): Promise<Document> {
    const res = await fetch(`${API_BASE}/public/docs/${docId}`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify(doc),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || '無法更新公開協作文檔');
    }
    const json = await res.json();
    return this.attachCascadeMeta(json.data, json) as Document;
  }

  public static async addPublicBlockComment(
    docId: string,
    blockId: string,
    payload: { content: string; quote?: string; guestName?: string }
  ): Promise<{ comment: any; comments: any[] }> {
    const res = await fetch(
      `${API_BASE}/public/docs/${encodeURIComponent(docId)}/blocks/${encodeURIComponent(blockId)}/comments`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const err: any = new Error(errJson.error || '發表評論失敗');
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    return json.data || { comment: null, comments: [] };
  }

  public static async togglePublicBlockReaction(
    docId: string,
    blockId: string,
    payload: { emoji: string; action?: 'add' | 'remove' | 'toggle' }
  ): Promise<{ emoji: string; added: boolean; reactions: string[] }> {
    const res = await fetch(
      `${API_BASE}/public/docs/${encodeURIComponent(docId)}/blocks/${encodeURIComponent(blockId)}/reactions`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const err: any = new Error(errJson.error || '更新表情回應失敗');
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    return json.data || { emoji: payload.emoji, added: false, reactions: [] };
  }

  public static async saveDoc(workspaceId: string, doc: Document): Promise<Document> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${doc.id}`,
      {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(doc),
      },
      { fallbackMsg: '儲存失敗' }
    );
    return this.attachCascadeMeta(json.data, json) as Document;
  }

  public static async quickCreateDoc(
    workspaceId: string,
    title: string,
    folderId = '',
    parentDocId = '',
    isSubDoc = false
  ): Promise<Document> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/quick-create`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ title, folderId, parentDocId, isSubDoc }),
      },
      { fallbackMsg: '建立失敗' }
    );
    if (!json.data) {
      throw new Error(json.error || '建立失敗：伺服器未回傳文檔資料');
    }
    return json.data;
  }

  public static async deleteDoc(
    workspaceId: string,
    docId: string
  ): Promise<{ deletedSubDocIds?: string[] } | void> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除文件失敗' }
    );
    if (json && Array.isArray(json.deletedSubDocIds) && json.deletedSubDocIds.length > 0) {
      return { deletedSubDocIds: json.deletedSubDocIds };
    }
    return undefined;
  }

  public static async batchDeleteDocs(
    workspaceId: string,
    docIds: string[]
  ): Promise<{ deletedDocIds: string[]; deletedSubDocIds: string[] }> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/batch-delete`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ docIds }),
      },
      { fallbackMsg: '批量刪除文件失敗' }
    );
    return {
      deletedDocIds: Array.isArray(json?.deletedDocIds) ? json.deletedDocIds : [],
      deletedSubDocIds: Array.isArray(json?.deletedSubDocIds) ? json.deletedSubDocIds : [],
    };
  }

  public static async createFolder(workspaceId: string, name: string, parentId = '') {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/folders`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ name, parentId }),
      },
      { fallbackMsg: '建立資料夾失敗' }
    );
  }

  public static async deleteFolder(
    workspaceId: string,
    folderId: string,
    mode: 'move_to_root' | 'trash_docs' = 'move_to_root'
  ): Promise<{
    code?: number;
    message?: string;
    error?: string;
    mode?: string;
    deletedFolderIds?: string[];
    trashedDocIds?: string[];
  }> {
    const url =
      mode === 'trash_docs'
        ? `${API_BASE}/workspaces/${workspaceId}/folders/${folderId}?mode=trash_docs`
        : `${API_BASE}/workspaces/${workspaceId}/folders/${folderId}`;
    return this.requestJSON(
      url,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除資料夾失敗' }
    );
  }

  public static async getGraph(workspaceId: string, folderId?: string): Promise<GraphData> {
    const url = folderId
      ? `${API_BASE}/workspaces/${workspaceId}/graph?folderId=${encodeURIComponent(folderId)}`
      : `${API_BASE}/workspaces/${workspaceId}/graph`;
    const json = await this.requestJSON(url, { headers: this.getHeaders() }, { fallbackMsg: '載入知識圖譜失敗' });
    return json.data;
  }

  public static async getMindmap(workspaceId: string, rootFolderId?: string): Promise<MindmapNode> {
    const url = rootFolderId
      ? `${API_BASE}/workspaces/${workspaceId}/mindmap?rootFolderId=${encodeURIComponent(rootFolderId)}`
      : `${API_BASE}/workspaces/${workspaceId}/mindmap`;
    const json = await this.requestJSON(url, { headers: this.getHeaders() }, { fallbackMsg: '載入心智圖失敗' });
    return json.data;
  }

  public static async publishDoc(workspaceId: string, docId: string, slug?: string) {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}/publish`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ slug }),
      },
      { fallbackMsg: '發布文件失敗' }
    );
  }

  public static async unpublishDoc(workspaceId: string, docId: string) {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}/unpublish`,
      {
        method: 'POST',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '取消發布失敗' }
    );
  }

  public static async revokeAllSessions(keepCurrentSession = false): Promise<{
    revoked: boolean;
    tokenVersion: number;
    token?: string;
    workspaceId?: string;
  }> {
    const json = await this.requestJSON(
      `${API_BASE}/auth/revoke-sessions`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ keepCurrentSession }),
      },
      { fallbackMsg: '撤銷工作階段憑證失敗' }
    );
    return json.data;
  }

  public static async publishFolder(workspaceId: string, folderId: string) {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/folders/${folderId}/publish`,
      {
        method: 'POST',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '發布資料夾失敗' }
    );
  }

  public static async getRecentDocs(workspaceId: string, days = 3): Promise<Document[]> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/sync/recent?days=${days}`,
      { headers: this.getHeaders() },
      { fallbackMsg: '同步近期文件失敗' }
    );
    return json.data?.docs || [];
  }

  public static async updateSettings(workspaceId: string, settings: any) {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/settings`,
      {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(settings),
      },
      { fallbackMsg: '更新工作區設定失敗' }
    );
  }

  // 檔案附件：上傳
  public static async uploadAttachment(
    workspaceId: string,
    file: File
  ): Promise<{ id: string; fileName: string; fileSize: number; contentType: string }> {
    const token = this.getToken();
    const formData = new FormData();
    formData.append('file', file);

    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/attachments`,
      {
        method: 'POST',
        headers,
        body: formData,
      },
      { fallbackMsg: 'Upload failed' }
    );
    if (json.code !== 0) throw new Error(json.message || 'Upload error');
    return json.data;
  }

  // 檔案附件：取得下載 URL（直接拼接後端路由）
  public static getAttachmentDownloadUrl(workspaceId: string, attachmentId: string): string {
    return `${API_BASE}/workspaces/${workspaceId}/attachments/${attachmentId}`;
  }

  // 即時獲取可用 AI 模型清單（OpenRouter / OpenAI 相容端點）
  public static async fetchAIModels(
    workspaceId: string,
    payload: { provider?: string; apiKey?: string; baseUrl?: string }
  ): Promise<{ provider: string; baseUrl: string; count: number; models: AIModelOption[] }> {
    const wsTarget = workspaceId || 'ws-default';
    let res = await fetch(`${API_BASE}/workspaces/${wsTarget}/ai/models`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!res.ok && !res.headers.get('X-AI-Upstream-Error') && (res.status === 401 || res.status === 403 || res.status === 404)) {
      res = await fetch(`${API_BASE}/ai/models`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      });
    }

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error || `獲取可用模型失敗 (HTTP ${res.status})`);
    }
    return json.data || { provider: payload.provider || 'openrouter', baseUrl: payload.baseUrl || '', count: 0, models: [] };
  }

  // AI 對話紀錄管理（預設 14 天未開啟自動清理）
  public static async listAIConversations(workspaceId: string): Promise<AIConversation[]> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/ai/conversations`,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入對話紀錄失敗' }
    );
    return Array.isArray(json?.data) ? json.data : [];
  }

  public static async saveAIConversation(workspaceId: string, conv: AIConversation): Promise<AIConversation> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/ai/conversations/${encodeURIComponent(conv.id)}`,
      {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(conv),
      },
      { fallbackMsg: '儲存對話紀錄失敗' }
    );
    return json?.data || conv;
  }

  public static async markAIConversationOpened(workspaceId: string, convId: string): Promise<AIConversation | null> {
    const wsTarget = workspaceId || 'ws-default';
    const res = await fetch(`${API_BASE}/workspaces/${wsTarget}/ai/conversations/${encodeURIComponent(convId)}/open`, {
      method: 'POST',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) {
        return null;
      }
      await this.handleErrorResponse(res, '更新對話開啟時間失敗');
    }
    const json = await res.json().catch(() => ({}));
    return json.data || null;
  }

  public static async deleteAIConversation(workspaceId: string, convId: string): Promise<boolean> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/ai/conversations/${encodeURIComponent(convId)}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除對話紀錄失敗' }
    );
    return Boolean(json?.deleted ?? true);
  }

  // AI SSE 串流代理呼叫
  public static async streamAIChat(
    workspaceId: string,
    payload: {
      prompt: string;
      images?: string[];
      action: string;
      docText?: string;
      docTitle?: string;
      contextScope?: 'doc' | 'workspace';
      provider?: string;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
      temperature?: number;
      maxTokens?: number;
      topP?: number;
      reasoningEffort?: string;
      systemPrompt?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string; images?: string[] }>;
    },
    onChunk: (text: string) => void,
    onDone: () => void,
    onError: (err: any) => void,
    signal?: AbortSignal
  ) {
    try {
      const wsTarget = workspaceId || 'ws-default';
      let res = await fetch(`${API_BASE}/workspaces/${wsTarget}/ai/chat`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
        signal,
      });

      // 若舊工作區 Token 發生權限/路由不匹配，且非上游供應商錯誤時，降級全域無狀態 AI 端點
      if (!res.ok && !res.headers.get('X-AI-Upstream-Error') && (res.status === 401 || res.status === 403 || res.status === 404)) {
        res = await fetch(`${API_BASE}/ai/chat`, {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify(payload),
          signal,
        });
      }

      if (!res.ok) {
        const errorText = await res.text();
        let errMessage = errorText;
        try {
          const errJson = JSON.parse(errorText);
          if (errJson?.error) errMessage = errJson.error;
        } catch {
          // keep text fallback
        }
        throw new Error(errMessage || `AI 伺服器響應錯誤 (HTTP ${res.status})`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('ReadableStream 不支援');

      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        if (signal?.aborted) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          return;
        }
        const { done, value } = await reader.read();
        if (done || signal?.aborted) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === '[DONE]') {
              if (!signal?.aborted) onDone();
              return;
            }
            try {
              const parsed = JSON.parse(dataStr);
              const delta = parsed.choices?.[0]?.delta?.content || '';
              if (delta && !signal?.aborted) onChunk(delta);
            } catch {
              // 忽略非 JSON 行
            }
          }
        }
      }
      if (!signal?.aborted) onDone();
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return;
      }
      onError(err);
    }
  }

  // 工作區全域列表與建立/切換
  public static async listWorkspaces(): Promise<WorkspaceItem[]> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces`,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入工作區清單失敗' }
    );
    return json?.data || [];
  }

  public static async createWorkspace(
    name: string,
    type: 'personal' | 'team' = 'team'
  ): Promise<{ workspace: WorkspaceItem; token: string; workspaceId: string }> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ name, type }),
      },
      { fallbackMsg: '建立工作區失敗' }
    );
    return json.data;
  }

  public static async switchWorkspace(workspaceId: string): Promise<{ token: string; workspaceId: string; workspaceName?: string }> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/switch`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ workspaceId }),
      },
      { fallbackMsg: '切換空間失敗' }
    );
    if (json.code !== 0) {
      throw new Error(json.error || '切換空間失敗');
    }
    return json.data;
  }

  public static async deleteWorkspace(workspaceId: string): Promise<DeleteWorkspaceResponse> {
    const json = await this.requestJSON<{ code?: number; data?: DeleteWorkspaceResponse; error?: string }>(
      `${API_BASE}/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除工作區失敗' }
    );
    if (json?.code !== undefined && json.code !== 0) {
      throw new Error(json.error || '刪除工作區失敗');
    }
    if (!json?.data || !json.data.token || !json.data.fallbackWorkspaceId) {
      throw new Error(json?.error || '伺服器回傳無效的刪除工作區回應');
    }
    return json.data;
  }

  // 空間成員與邀請
  public static async getWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/members`,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入空間成員失敗' }
    );
    return json?.data || [];
  }

  public static async inviteWorkspaceMember(
    workspaceId: string,
    email: string,
    name?: string,
    role: 'editor' | 'viewer' = 'editor'
  ): Promise<{ members: WorkspaceMember[]; magicLink?: string; emailSent?: boolean; error?: string }> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/invite`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ email, name, role }),
      },
      { fallbackMsg: '邀請成員失敗' }
    );
    if (Array.isArray(json.data)) {
      return { members: json.data, emailSent: false };
    }
    return {
      members: json.data?.members || [],
      magicLink: json.data?.magicLink,
      emailSent: json.data?.emailSent,
      error: json.data?.error,
    };
  }

  public static async acceptInvite(token: string): Promise<any> {
    const res = await fetch(`${API_BASE}/workspaces/accept-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return await res.json();
  }

  public static async removeWorkspaceMember(workspaceId: string, email: string): Promise<WorkspaceMember[]> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/members/${encodeURIComponent(email)}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '移除成員失敗' }
    );
    return json?.data || [];
  }

  // 取得與我共享的所有文件列表 (可編輯 / 可閱讀)
  public static async getSharedWithMeDocs(): Promise<SharedDocItem[]> {
    const res = await fetch(`${API_BASE}/shared-docs`, {
      headers: this.getHeaders(),
    });
    if (res.status === 401) {
      this.notifyUnauthorized();
      return [];
    }
    if (!res.ok) {
      return [];
    }
    const json = await res.json();
    return json.data || [];
  }

  // 移動文件至指定資料夾或跨工作區移動
  public static async moveDoc(
    workspaceId: string,
    docId: string,
    targetWorkspaceId: string,
    targetFolderId: string
  ): Promise<{
    success: boolean;
    document: Document;
    targetWorkspaceId: string;
    targetFolderId: string;
    movedSubDocIds?: string[];
  }> {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}/move`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          targetWorkspaceId,
          targetFolderId,
        }),
      },
      { fallbackMsg: '移動文件失敗' }
    );
  }

  // 垃圾桶生命週期管理：取得已軟刪除文件與資料夾
  public static async getTrash(workspaceId: string): Promise<{ docs: DocSummary[]; folders: any[] }> {
    const res = await fetch(`${API_BASE}/workspaces/${workspaceId}/trash`, {
      headers: this.getHeaders(),
    });
    if (res.status === 401) {
      this.notifyUnauthorized();
      return { docs: [], folders: [] };
    }
    if (!res.ok) {
      return { docs: [], folders: [] };
    }
    const json = await res.json();
    return json.data || { docs: [], folders: [] };
  }

  // 垃圾桶：還原已刪除文件
  public static async restoreDoc(workspaceId: string, docId: string): Promise<Document | null> {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/${docId}/restore`,
      {
        method: 'POST',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '還原文件失敗' }
    );
    return this.attachCascadeMeta(json?.data || null, json);
  }

  // 垃圾桶：永久清除指定文件
  public static async purgeTrashDoc(
    workspaceId: string,
    docId: string
  ): Promise<{ purgedSubDocIds?: string[] } | void> {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/trash/${docId}`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '永久刪除文件失敗' }
    );
  }

  // 垃圾桶：一鍵清空整個工作區垃圾桶（含隱藏軟刪除子頁與軟刪除資料夾）
  public static async emptyTrash(
    workspaceId: string
  ): Promise<{ purgedDocIds?: string[]; purgedFolderIds?: string[] }> {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/trash`,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '清空垃圾桶失敗' }
    );
  }

  // 批次重新排序文件
  public static async reorderDocs(
    workspaceId: string,
    orderedDocIds: string[],
    parentFolderId = ''
  ): Promise<{ ok: boolean }> {
    return this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/docs/reorder`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ parentFolderId, orderedDocIds }),
      },
      { fallbackMsg: '重新排序失敗' }
    );
  }

  // 更新資料夾屬性（名稱、父資料夾、圖示、顏色、順序）
  public static async updateFolder(
    workspaceId: string,
    folderId: string,
    payload: { name?: string; parentId?: string; icon?: string; color?: string; order?: number }
  ) {
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${workspaceId}/folders/${folderId}`,
      {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '更新資料夾失敗' }
    );
    return json.data;
  }

  // 工作區全文檢索
  public static async searchDocs(
    workspaceId: string,
    query: string
  ): Promise<Array<{ docId: string; title: string; snippet: string; matchType: 'title' | 'content' | 'tag' }>> {
    const res = await fetch(
      `${API_BASE}/workspaces/${workspaceId}/search?q=${encodeURIComponent(query)}`,
      { headers: this.getHeaders() }
    );
    if (res.status === 401) {
      this.notifyUnauthorized();
      return [];
    }
    if (!res.ok) {
      return [];
    }
    const json = await res.json();
    return json.data?.results || [];
  }

  // 取得工作區標籤聚合統計
  public static async getTags(
    workspaceId: string
  ): Promise<Array<{ name: string; count: number; docIds: string[] }>> {
    const res = await fetch(`${API_BASE}/workspaces/${workspaceId}/tags`, {
      headers: this.getHeaders(),
    });
    if (res.status === 401) {
      this.notifyUnauthorized();
      return [];
    }
    if (!res.ok) {
      return [];
    }
    const json = await res.json();
    return json.data?.tags || [];
  }

  // 取得文件匯出 URL (Markdown / ZIP / TextBundle)
  public static getExportDocUrl(
    workspaceId: string,
    docId: string,
    format: 'markdown' | 'zip' | 'textbundle' = 'markdown'
  ): string {
    return `${API_BASE}/workspaces/${workspaceId}/docs/${docId}/export?format=${format}`;
  }

  // 帶 JWT 認證下載後端原生匯出檔案（修正直接使用 <a target="_blank"> 缺少 Authorization Header 導致 401 的問題）
  public static async downloadExportDoc(
    workspaceId: string,
    docId: string,
    format: 'markdown' | 'zip' | 'textbundle' = 'markdown'
  ): Promise<Blob> {
    const token = this.getToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const res = await fetch(this.getExportDocUrl(workspaceId, docId, format), {
      method: 'GET',
      headers,
    });
    if (res.status === 401 || !res.ok) {
      await this.handleErrorResponse(res, '匯出失敗');
    }
    return res.blob();
  }

  // 帶 JWT 認證下載整個資料夾之 ZIP 匯出包（含階層子資料夾與 Markdown / 圖片資產）
  public static async downloadExportFolder(
    workspaceId: string,
    folderId: string
  ): Promise<Blob> {
    const token = this.getToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const res = await fetch(
      `${API_BASE}/workspaces/${workspaceId}/folders/${folderId}/export?format=zip`,
      {
        method: 'GET',
        headers,
      }
    );
    if (res.status === 401 || !res.ok) {
      await this.handleErrorResponse(res, '匯出資料夾失敗');
    }
    return res.blob();
  }

  // 插件市場：取得工作區已安裝插件與自訂插件清單
  public static async getWorkspacePlugins(
    workspaceId: string
  ): Promise<{
    installedPlugins: Record<string, InstalledPluginState>;
    customPlugins: CustomPluginManifest[];
  }> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/plugins`,
      { headers: this.getHeaders() },
      { fallbackMsg: '取得插件狀態失敗' }
    );
    return {
      installedPlugins: json.data?.installedPlugins || {},
      customPlugins: Array.isArray(json.data?.customPlugins) ? json.data.customPlugins : [],
    };
  }

  // 插件市場：儲存工作區已安裝插件與自訂插件清單 (即時同步至 Cloudflare R2)
  public static async saveWorkspacePlugins(
    workspaceId: string,
    payload: {
      installedPlugins?: Record<string, InstalledPluginState>;
      customPlugins?: CustomPluginManifest[];
    }
  ): Promise<{
    installedPlugins: Record<string, InstalledPluginState>;
    customPlugins: CustomPluginManifest[];
  }> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/plugins`,
      {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '儲存插件設定失敗' }
    );
    return {
      installedPlugins: json.data?.installedPlugins || {},
      customPlugins: Array.isArray(json.data?.customPlugins) ? json.data.customPlugins : [],
    };
  }

  // 插件市場：透過後端安全代理觸發外部 Webhook (具 SSRF 防護與 CORS 免除)
  public static async triggerPluginWebhook(
    workspaceId: string,
    payload: {
      pluginId: string;
      webhookUrl: string;
      webhookSecret?: string;
      title: string;
      docId: string;
      workspaceId?: string;
      markdown: string;
      blocks?: Block[];
      triggeredAt?: number;
    }
  ): Promise<{ statusCode: number; status: string; durationMs: number }> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON(
      `${API_BASE}/workspaces/${wsTarget}/plugins/webhook`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({
          ...payload,
          workspaceId: payload.workspaceId || wsTarget,
          triggeredAt: payload.triggeredAt || Date.now(),
        }),
      },
      { fallbackMsg: 'Webhook 推送失敗' }
    );
    return json.data || { statusCode: 200, status: '200 OK', durationMs: 0 };
  }

  // 插件底座：查詢工作區內指定插件之授權方案、託管剩餘點數與 BYOK 資格
  public static async getPluginEntitlement(
    workspaceId: string,
    pluginId: string
  ): Promise<PluginEntitlementStatus> {
    const wsTarget = workspaceId || 'ws-default';
    const json = await this.requestJSON<{ code?: number; data?: PluginEntitlementStatus }>(
      `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/plugins/${encodeURIComponent(pluginId)}/entitlement`,
      { headers: this.getHeaders() },
      { fallbackMsg: '查詢插件授權狀態失敗' }
    );
    if (json?.data && typeof json.data === 'object') {
      return json.data;
    }
    return {
      pluginId,
      workspaceId: wsTarget,
      planTier: 'none',
      managedCreditsLeft: 0,
      creditsUsedTotal: 0,
      trialClaimedByUser: false,
      hasByok: false,
      canActivate: false,
    };
  }

  // 插件底座：啟用前資格守門驗證（保留 402 與 code/error/data 供 UI 呈現明確原因）
  public static async activatePlugin(
    workspaceId: string,
    pluginId: string
  ): Promise<{
    ok: boolean;
    status: number;
    data?: PluginEntitlementStatus;
    error?: string;
    code?: string;
  }> {
    const wsTarget = workspaceId || 'ws-default';
    try {
      const res = await fetch(
        `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/plugins/${encodeURIComponent(pluginId)}/activate`,
        {
          method: 'POST',
          headers: this.getHeaders(),
        }
      );
      const body =
        typeof res.json === 'function' ? await res.json().catch(() => ({})) : {};
      const parsedData: PluginEntitlementStatus | undefined =
        body?.data && typeof body.data === 'object' ? (body.data as PluginEntitlementStatus) : undefined;
      const parsedCode =
        typeof body?.code === 'string' && body.code.trim()
          ? body.code.trim()
          : typeof parsedData?.reasonCode === 'string' && parsedData.reasonCode.trim()
            ? parsedData.reasonCode.trim()
            : undefined;
      const parsedError =
        typeof body?.error === 'string' && body.error.trim()
          ? body.error.trim()
          : undefined;

      if (res.status === 401) {
        this.notifyUnauthorized(false);
        return {
          ok: false,
          status: 401,
          data: parsedData,
          code: parsedCode || 'UNAUTHORIZED',
          error: parsedError || '登入憑證已過期，請重新登入後再啟用插件',
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: parsedData,
          code: parsedCode,
          error: parsedError || `插件啟用資格驗證未通過 (HTTP ${res.status})`,
        };
      }

      return {
        ok: true,
        status: res.status,
        data: parsedData,
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 0,
        code: 'NETWORK_ERROR',
        error: err?.message || '無法連線至授權驗證服務，請稍後再試',
      };
    }
  }

  // 統一任務引擎：查詢全工作區獨立任務與筆記內嵌待辦
  public static async getWorkspaceTasks(
    workspaceId: string,
    params?: {
      view?: 'inbox' | 'today' | 'upcoming' | 'overdue' | 'all';
      from?: string;
      to?: string;
      status?: UnifiedTaskStatus;
      includeDone?: boolean;
      today?: string;
    }
  ): Promise<{ tasks: UnifiedTaskItem[]; counts: UnifiedTaskCounts }> {
    const wsTarget = workspaceId || 'ws-default';
    const qs = new URLSearchParams();
    if (params?.view) qs.set('view', params.view);
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.status) qs.set('status', params.status);
    if (params?.includeDone !== undefined) qs.set('includeDone', String(params.includeDone));
    if (params?.today) qs.set('today', params.today);
    const queryStr = qs.toString();
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/tasks${queryStr ? `?${queryStr}` : ''}`;
    const json = await this.requestJSON<{ code?: number; data?: { tasks?: UnifiedTaskItem[]; counts?: UnifiedTaskCounts } }>(
      url,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入統一任務清單失敗' }
    );
    const data = json?.data;
    return {
      tasks: Array.isArray(data?.tasks) ? data.tasks : [],
      counts: data?.counts || { inbox: 0, today: 0, upcoming: 0, overdue: 0, all: 0 },
    };
  }

  // 統一任務引擎：精準局部更新單一任務（獨立任務 blockId 傳 '__doc__'，筆記內嵌待辦傳實際 blockId）
  public static async patchWorkspaceTask(
    workspaceId: string,
    docId: string,
    blockId: string,
    patch: {
      status?: UnifiedTaskStatus;
      scheduledIso?: string;
      dueIso?: string;
      reminderAt?: number;
      flag?: boolean;
      category?: string;
      content?: string;
    }
  ): Promise<{ task: UnifiedTaskItem; doc?: Document }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/tasks/${encodeURIComponent(docId)}/${encodeURIComponent(blockId)}`;
    const json = await this.requestJSON<{ code?: number; data?: { task: UnifiedTaskItem; doc?: Document } }>(
      url,
      {
        method: 'PATCH',
        headers: this.getHeaders(),
        body: JSON.stringify(patch),
      },
      { fallbackMsg: '更新任務失敗' }
    );
    if (!json?.data) {
      throw new Error('伺服器未回傳更新後的任務資料');
    }
    return json.data;
  }

  // 統一任務引擎：批次建立任務（支援指定來源文件 sourceDocId）
  public static async batchCreateTasks(
    workspaceId: string,
    payload: {
      sourceDocId?: string;
      items: Array<{
        title: string;
        scheduledIso?: string;
        dueIso?: string;
        reminderAt?: number;
        flag?: boolean;
        category?: string;
      }>;
    }
  ): Promise<{ createdTasks: UnifiedTaskItem[] }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/tasks/batch-create`;
    const json = await this.requestJSON<{ code?: number; data?: { createdTasks?: UnifiedTaskItem[] } }>(
      url,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '批次建立任務失敗' }
    );
    return {
      createdTasks: Array.isArray(json?.data?.createdTasks) ? json.data.createdTasks : [],
    };
  }

  // 站內通知中心：拉取通知與未讀數量
  public static async getNotifications(
    workspaceId: string,
    params?: { unreadOnly?: boolean; limit?: number }
  ): Promise<{ notifications: NotificationItem[]; unreadCount: number }> {
    const wsTarget = workspaceId || 'ws-default';
    const qs = new URLSearchParams();
    if (params?.unreadOnly !== undefined) qs.set('unreadOnly', String(params.unreadOnly));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const queryStr = qs.toString();
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/notifications${queryStr ? `?${queryStr}` : ''}`;
    const json = await this.requestJSON<{ code?: number; data?: { notifications?: NotificationItem[]; unreadCount?: number } }>(
      url,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入通知中心失敗', skipUnauthorizedRedirect: true }
    );
    const data = json?.data;
    return {
      notifications: Array.isArray(data?.notifications) ? data.notifications : [],
      unreadCount: typeof data?.unreadCount === 'number' ? data.unreadCount : 0,
    };
  }

  // 站內通知中心：標記單筆或全部已讀
  public static async markNotificationsRead(
    workspaceId: string,
    payload: { ids?: string[]; all?: boolean }
  ): Promise<{ unreadCount: number }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/notifications/read`;
    const json = await this.requestJSON<{ code?: number; data?: { unreadCount?: number } }>(
      url,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '更新通知已讀狀態失敗', skipUnauthorizedRedirect: true }
    );
    return {
      unreadCount: typeof json?.data?.unreadCount === 'number' ? json.data.unreadCount : 0,
    };
  }

  // 站內通知中心：刪除通知（若為評論類型則同步刪除文件區塊內的評論）
  public static async deleteNotification(
    workspaceId: string,
    notificationId: string
  ): Promise<{
    deletedId: string;
    unreadCount: number;
    deletedComment?: { docId: string; blockId: string; commentId: string };
  }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/notifications/${encodeURIComponent(notificationId)}`;
    const json = await this.requestJSON<{
      code?: number;
      data?: {
        deletedId?: string;
        unreadCount?: number;
        deletedComment?: { docId: string; blockId: string; commentId: string };
      };
    }>(
      url,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除通知失敗', skipUnauthorizedRedirect: true }
    );
    return {
      deletedId: json?.data?.deletedId || notificationId,
      unreadCount: typeof json?.data?.unreadCount === 'number' ? json.data.unreadCount : 0,
      deletedComment: json?.data?.deletedComment,
    };
  }

  // 站內通知中心：於通知內直接回覆／新增指定文件區塊之評論
  public static async createBlockComment(
    workspaceId: string,
    payload: { docId: string; blockId: string; content: string; quote?: string }
  ): Promise<{ comment?: BlockCommentItem; notification?: NotificationItem }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/comments`;
    const json = await this.requestJSON<{
      code?: number;
      data?: { comment?: BlockCommentItem; notification?: NotificationItem };
    }>(
      url,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '送出評論失敗', skipUnauthorizedRedirect: true }
    );
    return {
      comment: json?.data?.comment,
      notification: json?.data?.notification,
    };
  }

  // 站內通知中心「提醒事項」：取得工作區所有提醒（含待辦與已解決）
  public static async getReminders(
    workspaceId: string,
    params?: { includeResolved?: boolean }
  ): Promise<{ reminders: ReminderItem[]; activeCount: number; resolvedCount: number }> {
    const wsTarget = workspaceId || 'ws-default';
    const qs = new URLSearchParams();
    if (params?.includeResolved !== undefined) {
      qs.set('includeResolved', String(params.includeResolved));
    }
    const queryStr = qs.toString();
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/reminders${queryStr ? `?${queryStr}` : ''}`;
    const json = await this.requestJSON<{
      code?: number;
      data?: { reminders?: ReminderItem[]; activeCount?: number; resolvedCount?: number };
    }>(
      url,
      { headers: this.getHeaders() },
      { fallbackMsg: '載入提醒事項失敗', skipUnauthorizedRedirect: true }
    );
    const data = json?.data;
    return {
      reminders: Array.isArray(data?.reminders) ? data.reminders : [],
      activeCount: typeof data?.activeCount === 'number' ? data.activeCount : 0,
      resolvedCount: typeof data?.resolvedCount === 'number' ? data.resolvedCount : 0,
    };
  }

  // 站內通知中心「建立提醒」：新增獨立提醒事項
  public static async createReminder(
    workspaceId: string,
    payload: {
      title: string;
      preset?: string;
      reminderAt: number;
      docId?: string;
      blockId?: string;
      docTitle?: string;
    }
  ): Promise<{ reminder: ReminderItem }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/reminders`;
    const json = await this.requestJSON<{ code?: number; data?: { reminder?: ReminderItem } }>(
      url,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(payload),
      },
      { fallbackMsg: '建立提醒失敗', skipUnauthorizedRedirect: true }
    );
    if (!json?.data?.reminder) {
      throw new Error('伺服器未回傳建立後的提醒資料');
    }
    return { reminder: json.data.reminder };
  }

  // 站內通知中心「提醒事項」：更新提醒（標記已解決／還原未解決、調整時間或標題）
  public static async patchReminder(
    workspaceId: string,
    reminderId: string,
    patch: { title?: string; preset?: string; reminderAt?: number; resolved?: boolean }
  ): Promise<{ reminder: ReminderItem }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/reminders/${encodeURIComponent(reminderId)}`;
    const json = await this.requestJSON<{ code?: number; data?: { reminder?: ReminderItem } }>(
      url,
      {
        method: 'PATCH',
        headers: this.getHeaders(),
        body: JSON.stringify(patch),
      },
      { fallbackMsg: '更新提醒失敗', skipUnauthorizedRedirect: true }
    );
    if (!json?.data?.reminder) {
      throw new Error('伺服器未回傳更新後的提醒資料');
    }
    return { reminder: json.data.reminder };
  }

  // 站內通知中心「提醒事項」：刪除獨立提醒
  public static async deleteReminder(
    workspaceId: string,
    reminderId: string
  ): Promise<{ deletedId: string }> {
    const wsTarget = workspaceId || 'ws-default';
    const url = `${API_BASE}/workspaces/${encodeURIComponent(wsTarget)}/reminders/${encodeURIComponent(reminderId)}`;
    const json = await this.requestJSON<{ code?: number; data?: { deletedId?: string } }>(
      url,
      {
        method: 'DELETE',
        headers: this.getHeaders(),
      },
      { fallbackMsg: '刪除提醒失敗', skipUnauthorizedRedirect: true }
    );
    return { deletedId: json?.data?.deletedId || reminderId };
  }

  // 網頁連結卡片：透過後端安全抓取目標網頁 Metadata（含 SSRF 防護）
  public static async fetchLinkPreview(url: string): Promise<LinkPreviewData> {
    const json = await this.requestJSON<{ code?: number; data?: LinkPreviewData }>(
      `${API_BASE}/link-preview`,
      {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify({ url }),
      },
      { fallbackMsg: '無法載入連結預覽資訊', skipUnauthorizedRedirect: true }
    );
    if (!json?.data) {
      throw new Error('伺服器未回傳連結預覽資料');
    }
    return json.data;
  }
}
