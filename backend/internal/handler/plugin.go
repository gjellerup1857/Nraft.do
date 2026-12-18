package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

const defaultPluginTrialCredits = 20

// PluginHandler 負責工作區插件市場狀態持久化、資格守門、R2 雲端同步與安全 Webhook 代理
type PluginHandler struct {
	DataDir              string
	R2Publisher          *publish.R2Publisher
	R2Queue              *storage.WriteBehindQueue
	AIHandler            *AIHandler
	AllowLoopbackForTest bool
}

func (h *PluginHandler) resolveWorkspaceID(r *http.Request) (string, string) {
	wsID := chi.URLParam(r, "ws")
	userID := auth.GetUserID(r)
	if wsID == "default" || wsID == "ws-default" || wsID == "" {
		if userID != "" {
			if u, _ := ResolveUserByID(h.DataDir, userID); u != nil && len(u.Workspaces) > 0 {
				wsID = u.Workspaces[0]
			}
		}
	}
	return wsID, userID
}

// GetPlugins 取得工作區已安裝插件狀態與自訂插件清單 (GET /api/v1/workspaces/{ws}/plugins)
func (h *PluginHandler) GetPlugins(w http.ResponseWriter, r *http.Request) {
	wsID, userID := h.resolveWorkspaceID(r)
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	unlock := rLockWorkspace(h.DataDir, wsID)
	defer unlock()

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	var wsRole string
	if userID != "" {
		wsRole, _, _ = getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		if wsRole == "" {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的檢視權限"}`, http.StatusForbidden)
			return
		}
	}

	installed := meta.Settings.InstalledPlugins
	if installed == nil {
		installed = make(map[string]model.InstalledPluginState)
	}
	custom := make([]model.CustomPluginManifest, 0, len(meta.Settings.CustomPlugins))
	for _, p := range meta.Settings.CustomPlugins {
		if wsRole == "viewer" {
			// 對唯讀成員嚴格遮罩外部 Webhook Secret，防止憑證外洩
			p.WebhookSecret = ""
		}
		custom = append(custom, p)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"installedPlugins": installed,
			"customPlugins":    custom,
		},
	})
}

// UpdatePlugins 更新工作區已安裝插件與自訂插件清單並同步至 Cloudflare R2 (PUT /api/v1/workspaces/{ws}/plugins)
func (h *PluginHandler) UpdatePlugins(w http.ResponseWriter, r *http.Request) {
	wsID, userID := h.resolveWorkspaceID(r)
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	bodyBytes, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4<<20))
	if err != nil {
		http.Error(w, `{"error":"Invalid payload"}`, http.StatusBadRequest)
		return
	}

	var payload struct {
		InstalledPlugins map[string]model.InstalledPluginState `json:"installedPlugins"`
		CustomPlugins    []model.CustomPluginManifest          `json:"customPlugins"`
	}
	if err := json.Unmarshal(bodyBytes, &payload); err != nil {
		http.Error(w, `{"error":"Invalid JSON format"}`, http.StatusBadRequest)
		return
	}

	var rawMap map[string]json.RawMessage
	_ = json.Unmarshal(bodyBytes, &rawMap)

	unlock := lockWorkspace(h.DataDir, wsID)

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.WorkspaceID == "" {
		meta.WorkspaceID = wsID
	}
	if meta.DocMeta == nil {
		meta.DocMeta = make(map[string]model.DocSummary)
	}

	if userID != "" {
		wsRole, userEmail, _ := getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		if wsRole != "owner" && wsRole != "editor" {
			unlock()
			http.Error(w, `{"error":"Forbidden: 您沒有修改此工作區插件設定的權限"}`, http.StatusForbidden)
			return
		}
		if meta.OwnerEmail == "" && userEmail != "" {
			meta.OwnerEmail = userEmail
		}
	}

	if _, hasInstalled := rawMap["installedPlugins"]; hasInstalled {
		if payload.InstalledPlugins == nil {
			meta.Settings.InstalledPlugins = make(map[string]model.InstalledPluginState)
		} else {
			meta.Settings.InstalledPlugins = payload.InstalledPlugins
		}
	}
	if _, hasCustom := rawMap["customPlugins"]; hasCustom {
		if payload.CustomPlugins == nil {
			meta.Settings.CustomPlugins = make([]model.CustomPluginManifest, 0)
		} else {
			meta.Settings.CustomPlugins = payload.CustomPlugins
		}
	}

	if meta.Settings.InstalledPlugins == nil {
		meta.Settings.InstalledPlugins = make(map[string]model.InstalledPluginState)
	}
	if meta.Settings.CustomPlugins == nil {
		meta.Settings.CustomPlugins = make([]model.CustomPluginManifest, 0)
	}

	meta.UpdatedAt = time.Now().UnixMilli()
	_ = storage.WriteJSONAtomic(metaPath, meta)

	ownerEmail := meta.OwnerEmail
	if isOrphanLocalEmail(ownerEmail) {
		ownerEmail = ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
	}
	installedCopy := meta.Settings.InstalledPlugins
	customCopy := meta.Settings.CustomPlugins
	unlock()

	// 鎖外透過背景 Write-Behind 佇列同步最新工作區元資料至 Cloudflare R2
	if h.R2Publisher != nil && ownerEmail != "" {
		dispatchWorkspaceMetaR2Sync(h.R2Queue, h.R2Publisher, h.DataDir, wsID, ownerEmail)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"installedPlugins": installedCopy,
			"customPlugins":    customCopy,
		},
	})
}

// ValidateWebhookURL 執行嚴格的 SSRF 防護檢核，拒絕非 http/https、localhost、內網 IP 與雲端 Metadata 位址
func (h *PluginHandler) ValidateWebhookURL(rawURL string) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("Webhook URL 不得為空")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("無效的 Webhook URL 格式")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("SSRF 防護：僅允許 http 或 https 協定，拒絕 %s", parsed.Scheme)
	}
	host := strings.TrimSpace(parsed.Hostname())
	if host == "" {
		return nil, fmt.Errorf("Webhook URL 缺少有效的主機名稱")
	}
	lowerHost := strings.ToLower(host)
	if lowerHost == "metadata.google.internal" || lowerHost == "metadata" || strings.HasSuffix(lowerHost, ".internal") || strings.HasSuffix(lowerHost, ".local") {
		return nil, fmt.Errorf("SSRF 防護：禁止存取內部主機名稱 (%s)", host)
	}
	if !h.AllowLoopbackForTest && (lowerHost == "localhost" || strings.HasSuffix(lowerHost, ".localhost")) {
		return nil, fmt.Errorf("SSRF 防護：禁止存取 localhost 位址")
	}

	var ips []net.IP
	if parsedIP := net.ParseIP(host); parsedIP != nil {
		ips = []net.IP{parsedIP}
	} else {
		resolved, err := net.LookupIP(host)
		if err != nil || len(resolved) == 0 {
			return nil, fmt.Errorf("無法解析 Webhook 目標主機名稱 (%s)", host)
		}
		ips = resolved
	}

	for _, ip := range ips {
		if err := h.validateTargetIP(ip); err != nil {
			return nil, err
		}
	}

	return parsed, nil
}

func (h *PluginHandler) validateTargetIP(ip net.IP) error {
	if ip == nil {
		return fmt.Errorf("無效的 IP 位址")
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return fmt.Errorf("無效的 IP 位址 (%s)", ip.String())
	}
	addr = addr.Unmap()
	if h.AllowLoopbackForTest && addr.IsLoopback() {
		return nil
	}
	if addr.IsUnspecified() {
		return fmt.Errorf("SSRF 防護：禁止存取未指定位址 (%s)", addr.String())
	}
	if addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() {
		return fmt.Errorf("SSRF 防護：禁止存取 Link-Local / Cloud Metadata 位址 (%s)", addr.String())
	}
	if addr.IsPrivate() {
		return fmt.Errorf("SSRF 防護：禁止存取私有內網位址 (%s)", addr.String())
	}
	if addr.IsMulticast() || addr.IsInterfaceLocalMulticast() {
		return fmt.Errorf("SSRF 防護：禁止存取 Multicast 位址 (%s)", addr.String())
	}
	if addr.IsLoopback() {
		return fmt.Errorf("SSRF 防護：禁止存取 Loopback 本機位址 (%s)", addr.String())
	}
	if isNonPublicIP(ip) {
		return fmt.Errorf("SSRF 防護：禁止存取非公網保留位址 (%s)", addr.String())
	}
	return nil
}

// TriggerWebhook 代理觸發外部 Webhook 並防止 CORS 與 SSRF (POST /api/v1/workspaces/{ws}/plugins/webhook)
func (h *PluginHandler) TriggerWebhook(w http.ResponseWriter, r *http.Request) {
	wsID, userID := h.resolveWorkspaceID(r)
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	if userID != "" {
		rUnlock := rLockWorkspace(h.DataDir, wsID)
		metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
		var meta model.WorkspaceMeta
		_ = storage.ReadJSON(metaPath, &meta)
		wsRole, _, _ := getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
		rUnlock()
		if wsRole != "owner" && wsRole != "editor" {
			http.Error(w, `{"error":"Forbidden: 僅限工作區編輯者或擁有者可觸發外部 Webhook"}`, http.StatusForbidden)
			return
		}
	}

	var req struct {
		PluginID      string        `json:"pluginId"`
		WebhookURL    string        `json:"webhookUrl"`
		WebhookSecret string        `json:"webhookSecret,omitempty"`
		Title         string        `json:"title"`
		DocID         string        `json:"docId"`
		WorkspaceID   string        `json:"workspaceId"`
		Markdown      string        `json:"markdown"`
		Blocks        []model.Block `json:"blocks,omitempty"`
		TriggeredAt   int64         `json:"triggeredAt,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		http.Error(w, `{"error":"Invalid webhook request payload"}`, http.StatusBadRequest)
		return
	}

	validatedURL, err := h.ValidateWebhookURL(req.WebhookURL)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"error": err.Error(),
		})
		return
	}

	if req.WorkspaceID == "" {
		req.WorkspaceID = wsID
	}
	if req.TriggeredAt == 0 {
		req.TriggeredAt = time.Now().UnixMilli()
	}

	outboundPayload := map[string]interface{}{
		"source":      "Nraft.do",
		"pluginId":    req.PluginID,
		"workspaceId": req.WorkspaceID,
		"docId":       req.DocID,
		"title":       req.Title,
		"markdown":    req.Markdown,
		"blocks":      req.Blocks,
		"triggeredAt": req.TriggeredAt,
	}
	payloadBytes, _ := json.Marshal(outboundPayload)

	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	safeTransport := &http.Transport{
		IdleConnTimeout: 15 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, splitErr := net.SplitHostPort(addr)
			if splitErr != nil {
				return nil, fmt.Errorf("無效的連線目標位址: %v", splitErr)
			}
			var ips []net.IP
			if parsedIP := net.ParseIP(host); parsedIP != nil {
				ips = []net.IP{parsedIP}
			} else {
				resolved, lookupErr := net.DefaultResolver.LookupIP(ctx, "ip", host)
				if lookupErr != nil || len(resolved) == 0 {
					return nil, fmt.Errorf("無法解析目標主機 IP (%s)", host)
				}
				ips = resolved
			}
			for _, ip := range ips {
				if ipErr := h.validateTargetIP(ip); ipErr != nil {
					return nil, ipErr
				}
			}
			var lastErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
			}
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, fmt.Errorf("無法連線至目標主機 (%s)", host)
		},
	}
	defer safeTransport.CloseIdleConnections()

	client := &http.Client{
		Timeout:   8 * time.Second,
		Transport: safeTransport,
		CheckRedirect: func(redirectReq *http.Request, via []*http.Request) error {
			// 嚴格停用 POST Webhook 自動跟隨 3xx 重導向並移除敏感標頭，防止 X-Nraft-Webhook-Secret 與文件內容外洩
			redirectReq.Header.Del("X-Nraft-Webhook-Secret")
			redirectReq.Header.Del("Authorization")
			return fmt.Errorf("安全防護：Webhook 請求禁止自動跟隨重導向 (%s)", redirectReq.URL.Host)
		},
	}

	httpReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, validatedURL.String(), bytes.NewReader(payloadBytes))
	if err != nil {
		http.Error(w, `{"error":"無法建立 Webhook 請求"}`, http.StatusBadRequest)
		return
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("User-Agent", "Nraft.do-Plugin-Webhook/1.0")
	if secret := strings.TrimSpace(req.WebhookSecret); secret != "" {
		httpReq.Header.Set("X-Nraft-Webhook-Secret", secret)
	}

	start := time.Now()
	resp, err := client.Do(httpReq)
	durationMs := time.Since(start).Milliseconds()
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"error": fmt.Sprintf("Webhook 請求失敗: %v", err),
		})
		return
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"statusCode": resp.StatusCode,
			"status":     resp.Status,
			"durationMs": durationMs,
		},
	})
}

func (h *PluginHandler) hasWorkspaceBYOK(r *http.Request, wsID string, meta *model.WorkspaceMeta) bool {
	if h.AIHandler != nil {
		return h.AIHandler.HasWorkspaceBYOK(r, wsID)
	}
	if meta == nil {
		return false
	}
	return strings.TrimSpace(meta.Settings.AIKey) != ""
}

func isEntitlementActiveForWorkspace(status *model.PluginEntitlementStatus) bool {
	if status == nil {
		return false
	}
	switch status.PlanTier {
	case "pro_managed", "byok_license":
		return true
	case "trial":
		return status.ManagedCreditsLeft > 0
	default:
		return false
	}
}

func normalizeEntitlementStatus(status *model.PluginEntitlementStatus, pluginID, wsID string, trialClaimed, hasBYOK bool) *model.PluginEntitlementStatus {
	var out model.PluginEntitlementStatus
	if status != nil {
		out = *status
	}
	if out.PluginID == "" {
		out.PluginID = pluginID
	}
	if out.WorkspaceID == "" {
		out.WorkspaceID = wsID
	}
	if out.PlanTier == "" {
		out.PlanTier = "none"
	}
	out.TrialClaimedByUser = out.TrialClaimedByUser || trialClaimed
	out.HasBYOK = hasBYOK
	return &out
}

// GetPluginEntitlement 查詢指定插件在工作區的授權狀態、剩餘託管點數與 BYOK 資格
// (GET /api/v1/workspaces/{ws}/plugins/{pluginId}/entitlement)
func (h *PluginHandler) GetPluginEntitlement(w http.ResponseWriter, r *http.Request) {
	wsID, userID := h.resolveWorkspaceID(r)
	pluginID := strings.TrimSpace(chi.URLParam(r, "pluginId"))
	if !isSafeDocID(wsID) || !isSafeDocID(pluginID) {
		http.Error(w, `{"error":"Invalid workspace or plugin ID"}`, http.StatusBadRequest)
		return
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	var wsRole string
	if userID != "" {
		wsRole, _, _ = getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
	}
	rUnlock()

	if userID != "" {
		if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的檢視權限"}`, http.StatusForbidden)
			return
		}
	} else if strings.TrimSpace(meta.OwnerEmail) != "" && !isOrphanLocalEmail(meta.OwnerEmail) {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	var currentUser *model.User
	if userID != "" {
		currentUser, _ = ResolveUserByID(h.DataDir, userID)
	}
	trialClaimed := currentUser != nil && currentUser.ClaimedPluginTrials[pluginID] > 0
	hasBYOK := h.hasWorkspaceBYOK(r, wsID, &meta)

	provider := GetPluginEntitlementProvider(pluginID)
	var status *model.PluginEntitlementStatus
	if provider == nil {
		status = &model.PluginEntitlementStatus{
			PluginID:           pluginID,
			WorkspaceID:        wsID,
			PlanTier:           "none",
			ManagedCreditsLeft: 0,
			CreditsUsedTotal:   0,
			TrialClaimedByUser: trialClaimed,
			HasBYOK:            hasBYOK,
			CanActivate:        true,
		}
	} else {
		rawStatus, err := provider.GetEntitlement(h.DataDir, wsID, currentUser, hasBYOK)
		if err != nil {
			log.Printf("[PluginEntitlement Error] GetEntitlement ws=%s plugin=%s err=%v", wsID, pluginID, err)
			http.Error(w, `{"error":"查詢插件授權狀態失敗"}`, http.StatusInternalServerError)
			return
		}
		status = normalizeEntitlementStatus(rawStatus, pluginID, wsID, trialClaimed, hasBYOK)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": status,
	})
}

// ActivatePlugin 執行插件啟用前資格守門與帳號一次性試用發放（嚴格僅限工作區 owner）
// (POST /api/v1/workspaces/{ws}/plugins/{pluginId}/activate)
func (h *PluginHandler) ActivatePlugin(w http.ResponseWriter, r *http.Request) {
	wsID, userID := h.resolveWorkspaceID(r)
	pluginID := strings.TrimSpace(chi.URLParam(r, "pluginId"))
	if !isSafeDocID(wsID) || !isSafeDocID(pluginID) {
		http.Error(w, `{"error":"Invalid workspace or plugin ID"}`, http.StatusBadRequest)
		return
	}
	if userID == "" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	wsRole, _, _ := getWorkspaceUserRoleLocked(h.DataDir, userID, wsID, &meta)
	rUnlock()

	if wsRole != "owner" {
		http.Error(w, `{"error":"Forbidden: 僅限工作區擁有者可啟用插件授權"}`, http.StatusForbidden)
		return
	}

	hasBYOK := h.hasWorkspaceBYOK(r, wsID, &meta)
	provider := GetPluginEntitlementProvider(pluginID)
	if provider == nil {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": &model.PluginEntitlementStatus{
				PluginID:    pluginID,
				WorkspaceID: wsID,
				PlanTier:    "none",
				HasBYOK:     hasBYOK,
				CanActivate: true,
			},
		})
		return
	}

	currentUser, _ := ResolveUserByID(h.DataDir, userID)
	if currentUser == nil {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}

	initialStatus, err := provider.GetEntitlement(h.DataDir, wsID, currentUser, hasBYOK)
	if err != nil {
		log.Printf("[PluginActivate Error] GetEntitlement ws=%s plugin=%s err=%v", wsID, pluginID, err)
		http.Error(w, `{"error":"查詢插件授權狀態失敗"}`, http.StatusInternalServerError)
		return
	}

	trialClaimed := currentUser.ClaimedPluginTrials[pluginID] > 0
	if isEntitlementActiveForWorkspace(initialStatus) {
		respStatus := normalizeEntitlementStatus(initialStatus, pluginID, wsID, trialClaimed, hasBYOK)
		respStatus.CanActivate = true
		respStatus.ReasonCode = ""
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": respStatus,
		})
		return
	}

	// 透過 updateUsersLocked 原子檢查並搶佔該帳號對此插件的一次性試用資格（防跨工作區與併發重刷）
	nowMs := time.Now().UnixMilli()
	claimedNow := false
	alreadyClaimed := false
	err = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
		for emailKey, u := range users {
			if u.ID != userID {
				continue
			}
			if u.ClaimedPluginTrials != nil && u.ClaimedPluginTrials[pluginID] > 0 {
				alreadyClaimed = true
				return false, nil
			}
			if u.ClaimedPluginTrials == nil {
				u.ClaimedPluginTrials = make(map[string]int64)
			}
			u.ClaimedPluginTrials[pluginID] = nowMs
			users[emailKey] = u
			claimedNow = true
			return true, nil
		}
		return false, errWorkspaceUserNotFound
	})
	if errors.Is(err, errWorkspaceUserNotFound) {
		http.Error(w, `{"error":"User not found"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		log.Printf("[PluginActivate Error] updateUsersLocked ws=%s plugin=%s err=%v", wsID, pluginID, err)
		http.Error(w, `{"error":"更新帳號試用領取紀錄失敗"}`, http.StatusInternalServerError)
		return
	}

	if claimedNow {
		provisioned, provErr := provider.ProvisionWorkspaceTrial(h.DataDir, wsID, defaultPluginTrialCredits)
		if provErr != nil {
			log.Printf("[PluginActivate Error] ProvisionWorkspaceTrial ws=%s plugin=%s err=%v，執行試用旗標補償回滾", wsID, pluginID, provErr)
			_ = updateUsersLocked(h.DataDir, h.R2Publisher, func(users map[string]model.User) (bool, error) {
				for emailKey, u := range users {
					if u.ID != userID {
						continue
					}
					if u.ClaimedPluginTrials != nil && u.ClaimedPluginTrials[pluginID] == nowMs {
						delete(u.ClaimedPluginTrials, pluginID)
						users[emailKey] = u
						return true, nil
					}
					return false, nil
				}
				return false, nil
			})
			http.Error(w, `{"error":"初始化工作區試用額度失敗，請稍後再試"}`, http.StatusInternalServerError)
			return
		}

		respStatus := normalizeEntitlementStatus(provisioned, pluginID, wsID, true, hasBYOK)
		respStatus.CanActivate = true
		respStatus.ReasonCode = ""
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": respStatus,
		})
		return
	}

	// 帳號已於他處領過試用：先重查一次當前工作區狀態以容錯同工作區併發雙擊
	if alreadyClaimed {
		refreshedUser, _ := ResolveUserByID(h.DataDir, userID)
		if latestStatus, latestErr := provider.GetEntitlement(h.DataDir, wsID, refreshedUser, hasBYOK); latestErr == nil && isEntitlementActiveForWorkspace(latestStatus) {
			respStatus := normalizeEntitlementStatus(latestStatus, pluginID, wsID, true, hasBYOK)
			respStatus.CanActivate = true
			respStatus.ReasonCode = ""
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"code": 0,
				"data": respStatus,
			})
			return
		}
	}

	// 已領過試用且當前工作區無剩餘試用／付費方案：若有 BYOK 則放行啟用，否則回 402
	if hasBYOK {
		respStatus := normalizeEntitlementStatus(initialStatus, pluginID, wsID, true, true)
		respStatus.CanActivate = true
		respStatus.ReasonCode = ""
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": respStatus,
		})
		return
	}

	blockedStatus := normalizeEntitlementStatus(initialStatus, pluginID, wsID, true, false)
	blockedStatus.CanActivate = false
	blockedStatus.ReasonCode = "TRIAL_ALREADY_CLAIMED"

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusPaymentRequired)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"error": "此帳號已領取過免費試用額度，請升級工作區授權或於設定中填寫自有 AI 金鑰 (BYOK)",
		"code":  "TRIAL_ALREADY_CLAIMED",
		"data":  blockedStatus,
	})
}
