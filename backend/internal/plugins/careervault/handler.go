package careervault

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

const (
	maxJSONBodyBytes   = 2 << 20 // 2MB
	concurrentRetrySec = "3"
)

// Handler 封裝職涯資產庫插件全部 HTTP 端點，並透過 chi.Router 掛載於 /api/v1/workspaces/{ws}/plugins/career-asset-vault
type Handler struct {
	Service *Service
	Bridge  HostBridge

	// 可選由宿主 main.go 注入：因 chi 靜態前綴 /plugins/career-asset-vault 優先於參數路由 /plugins/{pluginId}/...，
	// 注入後可確保 /plugins/career-asset-vault/entitlement 與 /activate 100% 命中宿主資格守門邏輯。
	EntitlementHandler http.HandlerFunc
	ActivateHandler    http.HandlerFunc
}

// NewHandler 建立職涯資產庫 HTTP Handler
func NewHandler(svc *Service, bridge HostBridge) *Handler {
	return &Handler{
		Service: svc,
		Bridge:  bridge,
	}
}

// Routes 回傳職涯資產庫獨立子路由器
func (h *Handler) Routes() chi.Router {
	r := chi.NewRouter()

	if h.EntitlementHandler != nil {
		r.Get("/entitlement", h.EntitlementHandler)
	} else {
		r.Get("/entitlement", h.handleGetEntitlementFallback)
	}
	if h.ActivateHandler != nil {
		r.Post("/activate", h.ActivateHandler)
	}

	r.Get("/marks", h.handleListMarks)

	r.Post("/candidates/extract", h.handleExtractCandidates)
	r.Get("/candidates", h.handleListCandidates)
	r.Post("/candidates/{id}/approve", h.handleApproveCandidate)
	r.Post("/candidates/{id}/ignore", h.handleIgnoreCandidate)

	r.Get("/assets", h.handleListAssets)
	r.Post("/assets", h.handleCreateAsset)
	r.Put("/assets/{id}", h.handleUpdateAsset)
	r.Delete("/assets/{id}", h.handleDeleteAsset)
	r.Get("/assets/{id}/revisions", h.handleListAssetRevisions)
	r.Post("/assets/{id}/rollback", h.handleRollbackAsset)

	r.Post("/jd/parse", h.handleParseJD)

	r.Post("/templates/compile", h.handleCompileTemplate)
	r.Get("/templates", h.handleListTemplates)
	r.Post("/templates", h.handleCreateTemplate)
	r.Put("/templates/{id}", h.handleUpdateTemplate)
	r.Delete("/templates/{id}", h.handleDeleteTemplate)

	return r
}

func (h *Handler) resolveWorkspaceAndRole(r *http.Request) (wsID, role string, ok bool) {
	if h.Bridge != nil {
		wsID = strings.TrimSpace(h.Bridge.ResolveWorkspaceID(r))
	}
	if wsID == "" {
		wsID = strings.TrimSpace(chi.URLParam(r, "ws"))
	}
	if !isSafeIdentifier(wsID) {
		return "", "", false
	}
	if h.Bridge != nil {
		role = strings.TrimSpace(h.Bridge.ResolveWorkspaceRole(r, wsID))
	}
	return wsID, role, true
}

func (h *Handler) requireReadRole(w http.ResponseWriter, r *http.Request) (wsID, role string, ok bool) {
	wsID, role, valid := h.resolveWorkspaceAndRole(r)
	if !valid {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的工作區識別碼")
		return "", "", false
	}
	if role != "owner" && role != "editor" && role != "viewer" {
		writeErrorJSON(w, http.StatusForbidden, "FORBIDDEN", "Forbidden: 您沒有此工作區職涯資產庫的檢視權限")
		return "", "", false
	}
	return wsID, role, true
}

func (h *Handler) requireWriteRole(w http.ResponseWriter, r *http.Request) (wsID, role string, ok bool) {
	wsID, role, valid := h.resolveWorkspaceAndRole(r)
	if !valid {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的工作區識別碼")
		return "", "", false
	}
	if role != "owner" && role != "editor" {
		writeErrorJSON(w, http.StatusForbidden, "FORBIDDEN", "Forbidden: 僅限工作區擁有者或編輯者執行此操作")
		return "", "", false
	}
	return wsID, role, true
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst interface{}) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	dec := json.NewDecoder(r.Body)
	return dec.Decode(dst)
}

func writeDataJSON(w http.ResponseWriter, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": data,
	})
}

func writeErrorJSON(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"error": msg,
		"code":  code,
	})
}

func writeServiceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrInvalidInput):
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", err.Error())
	case errors.Is(err, ErrInsufficientCredits):
		writeErrorJSON(w, http.StatusPaymentRequired, "INSUFFICIENT_CREDITS", "工作區託管 AI 點數餘額不足，請儲值或於設定填寫自有 BYOK 金鑰")
	case errors.Is(err, ErrForbidden):
		writeErrorJSON(w, http.StatusForbidden, "FORBIDDEN", err.Error())
	case errors.Is(err, ErrNotFound):
		writeErrorJSON(w, http.StatusNotFound, "NOT_FOUND", "找不到指定的職涯資產庫項目")
	case errors.Is(err, ErrAIUnavailableManualOnly):
		writeErrorJSON(w, http.StatusUnprocessableEntity, "AI_UNAVAILABLE_MANUAL_ONLY", "目前無可用 AI 金鑰，已降級為手動建立與靜態模板模式")
	case errors.Is(err, ErrFetchBlockedUsePaste):
		writeErrorJSON(w, http.StatusUnprocessableEntity, "FETCH_BLOCKED_USE_PASTE", err.Error())
	case errors.Is(err, ErrHallucinatedOutput):
		writeErrorJSON(w, http.StatusUnprocessableEntity, "HALLUCINATED_OUTPUT_REJECTED", err.Error())
	case errors.Is(err, ErrTooManyConcurrentOps):
		w.Header().Set("Retry-After", concurrentRetrySec)
		writeErrorJSON(w, http.StatusTooManyRequests, "TOO_MANY_CONCURRENT_OPS", "目前同時執行的 AI 提煉或職缺抓取任務已達上限，請稍後重試")
	case errors.Is(err, ErrAIStructuredInvalidJSON):
		writeErrorJSON(w, http.StatusBadGateway, "AI_STRUCTURED_INVALID_JSON", "AI 回傳結構化資料無效，已取消操作並退還預扣點數")
	default:
		writeErrorJSON(w, http.StatusInternalServerError, "INTERNAL_ERROR", err.Error())
	}
}

func (h *Handler) handleGetEntitlementFallback(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	hasBYOK := h.Bridge != nil && h.Bridge.HasWorkspaceBYOK(r, wsID)
	status, err := h.Service.GetEntitlement("", wsID, nil, hasBYOK)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, status)
}

func (h *Handler) handleListMarks(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	rescan := strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("rescan")), "true")
	marks, err := h.Service.ListMarks(wsID, rescan)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"marks": marks,
	})
}

func (h *Handler) handleExtractCandidates(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	var req ExtractCandidatesRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的請求格式")
		return
	}
	resp, err := h.Service.ExtractCandidates(r.Context(), r, wsID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, resp)
}

func (h *Handler) handleListCandidates(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	cands, err := h.Service.ListCandidates(wsID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"candidates": cands,
	})
}

func (h *Handler) handleApproveCandidate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	candID := strings.TrimSpace(chi.URLParam(r, "id"))
	var req ApproveCandidateRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的拍板請求格式")
		return
	}
	asset, err := h.Service.ApproveCandidate(wsID, candID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"asset": asset,
	})
}

func (h *Handler) handleIgnoreCandidate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	candID := strings.TrimSpace(chi.URLParam(r, "id"))
	if err := h.Service.IgnoreCandidate(wsID, candID); err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"ignored": true,
	})
}

func (h *Handler) handleListAssets(w http.ResponseWriter, r *http.Request) {
	wsID, role, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	filter := AssetQueryFilter{
		Query:       q.Get("q"),
		Category:    q.Get("category"),
		Skill:       q.Get("skill"),
		PrivacyTier: q.Get("privacyTier"),
		ExcludePriv: role == "viewer",
	}
	assets, err := h.Service.ListAssets(wsID, filter, role == "viewer")
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"assets": assets,
	})
}

func (h *Handler) handleCreateAsset(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	var draft CareerAssetDraft
	if err := decodeJSONBody(w, r, &draft); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的資產建立格式")
		return
	}
	asset, err := h.Service.CreateAsset(wsID, draft)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"asset": asset,
	})
}

func (h *Handler) handleUpdateAsset(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	assetID := strings.TrimSpace(chi.URLParam(r, "id"))
	var req UpdateAssetRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的資產更新格式")
		return
	}
	asset, err := h.Service.UpdateAsset(wsID, assetID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"asset": asset,
	})
}

func (h *Handler) handleDeleteAsset(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	assetID := strings.TrimSpace(chi.URLParam(r, "id"))
	if err := h.Service.DeleteAsset(wsID, assetID); err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"deleted": true,
	})
}

func (h *Handler) handleListAssetRevisions(w http.ResponseWriter, r *http.Request) {
	wsID, role, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	assetID := strings.TrimSpace(chi.URLParam(r, "id"))
	revs, err := h.Service.ListAssetRevisions(wsID, assetID, role == "viewer")
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"revisions": revs,
	})
}

func (h *Handler) handleRollbackAsset(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	assetID := strings.TrimSpace(chi.URLParam(r, "id"))
	var req RollbackRevisionRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的版本回滾格式")
		return
	}
	asset, err := h.Service.RollbackAssetRevision(wsID, assetID, req.RevisionID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"asset": asset,
	})
}

func (h *Handler) handleParseJD(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	var req ParseJDRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的職缺解析請求格式")
		return
	}
	resp, err := h.Service.ParseJobDescription(r.Context(), r, wsID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, resp)
}

func (h *Handler) handleCompileTemplate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	var req CompileTemplateRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的履歷編譯請求格式")
		return
	}
	resp, err := h.Service.CompileResumeTemplate(r.Context(), r, wsID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, resp)
}

func (h *Handler) handleListTemplates(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireReadRole(w, r)
	if !ok {
		return
	}
	tpls, err := h.Service.ListTemplates(wsID)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"templates": tpls,
	})
}

func (h *Handler) handleCreateTemplate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	var req ResumeTemplateRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的模板建立格式")
		return
	}
	tpl, err := h.Service.CreateTemplate(wsID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"template": tpl,
	})
}

func (h *Handler) handleUpdateTemplate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	tplID := strings.TrimSpace(chi.URLParam(r, "id"))
	var req ResumeTemplateRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		writeErrorJSON(w, http.StatusBadRequest, "INVALID_INPUT", "無效的模板更新格式")
		return
	}
	tpl, err := h.Service.UpdateTemplate(wsID, tplID, req)
	if err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"template": tpl,
	})
}

func (h *Handler) handleDeleteTemplate(w http.ResponseWriter, r *http.Request) {
	wsID, _, ok := h.requireWriteRole(w, r)
	if !ok {
		return
	}
	tplID := strings.TrimSpace(chi.URLParam(r, "id"))
	if err := h.Service.DeleteTemplate(wsID, tplID); err != nil {
		writeServiceError(w, err)
		return
	}
	writeDataJSON(w, map[string]interface{}{
		"deleted": true,
	})
}
