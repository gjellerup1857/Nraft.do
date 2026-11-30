package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func setupMCPTestWorkspace(t *testing.T, tempDir string) (ownerToken, ownerWs, viewerToken, outsiderToken string) {
	t.Helper()
	ownerWs = "ws-mcp-owner"
	outsiderWs := "ws-mcp-outsider"

	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "users.json"), map[string]model.User{
		"owner@mcp.test": {
			ID:           "usr-mcp-owner",
			Email:        "owner@mcp.test",
			PasswordHash: "SUPER_SECRET_BCRYPT_HASH",
			Workspaces:   []string{ownerWs},
		},
		"viewer@mcp.test": {
			ID:           "usr-mcp-viewer",
			Email:        "viewer@mcp.test",
			PasswordHash: "VIEWER_HASH",
			Workspaces:   []string{ownerWs},
		},
		"outsider@mcp.test": {
			ID:           "usr-mcp-outsider",
			Email:        "outsider@mcp.test",
			PasswordHash: "OUTSIDER_HASH",
			Workspaces:   []string{outsiderWs},
		},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: ownerWs,
		Name:        "MCP 測試空間",
		Type:        "team",
		OwnerEmail:  "owner@mcp.test",
		Members: []model.WorkspaceMember{
			{Email: "owner@mcp.test", Role: "owner"},
			{Email: "viewer@mcp.test", Role: "viewer"},
		},
		DocMeta: make(map[string]model.DocSummary),
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", outsiderWs, "meta.json"), model.WorkspaceMeta{
		WorkspaceID: outsiderWs,
		Name:        "外人空間",
		OwnerEmail:  "outsider@mcp.test",
		Members:     []model.WorkspaceMember{{Email: "outsider@mcp.test", Role: "owner"}},
		DocMeta:     make(map[string]model.DocSummary),
	})

	var err error
	ownerToken, err = auth.GenerateToken("usr-mcp-owner", ownerWs)
	if err != nil {
		t.Fatal(err)
	}
	viewerToken, err = auth.GenerateToken("usr-mcp-viewer", ownerWs)
	if err != nil {
		t.Fatal(err)
	}
	outsiderToken, err = auth.GenerateToken("usr-mcp-outsider", outsiderWs)
	if err != nil {
		t.Fatal(err)
	}
	return ownerToken, ownerWs, viewerToken, outsiderToken
}

func TestMCPHandler_InitializeAndListTools(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-mcp-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	ownerToken, _, _, _ := setupMCPTestWorkspace(t, tempDir)
	mcpHandler := &MCPHandler{DataDir: tempDir}

	// 0. 未認證請求必須回傳 401 Unauthorized
	unauthBody, _ := json.Marshal(JSONRPCRequest{JSONRPC: "2.0", ID: 0, Method: "initialize"})
	unauthReq := httptest.NewRequest(http.MethodPost, "/api/v1/mcp", bytes.NewReader(unauthBody))
	unauthRec := httptest.NewRecorder()
	mcpHandler.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("未認證請求預期 401，實際: %d (%s)", unauthRec.Code, unauthRec.Body.String())
	}

	// 1. 測試已認證 initialize
	initReq := JSONRPCRequest{
		JSONRPC: "2.0",
		ID:      1,
		Method:  "initialize",
	}
	body, _ := json.Marshal(initReq)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/mcp", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+ownerToken)
	rec := httptest.NewRecorder()

	mcpHandler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("Expected 200 OK, got: %d (%s)", rec.Code, rec.Body.String())
	}

	var initRes JSONRPCResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &initRes); err != nil {
		t.Fatalf("Failed to parse JSON-RPC response: %v", err)
	}
	if initRes.Error != nil {
		t.Fatalf("Unexpected error: %v", initRes.Error)
	}

	// 2. 測試已認證 tools/list
	listReq := JSONRPCRequest{
		JSONRPC: "2.0",
		ID:      2,
		Method:  "tools/list",
	}
	body, _ = json.Marshal(listReq)
	req = httptest.NewRequest(http.MethodPost, "/api/v1/mcp", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+ownerToken)
	rec = httptest.NewRecorder()

	mcpHandler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("Expected 200 OK, got: %d", rec.Code)
	}

	var listRes struct {
		JSONRPC string `json:"jsonrpc"`
		ID      int    `json:"id"`
		Result  struct {
			Tools []ToolDefinition `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listRes); err != nil {
		t.Fatalf("Failed to parse tools/list response: %v", err)
	}

	if len(listRes.Result.Tools) < 4 {
		t.Fatalf("Expected at least 4 tools, got: %d", len(listRes.Result.Tools))
	}
}

func TestMCPHandler_PathTraversalAuthorizationAndAtomicCRUD(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-mcp-sec-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	ownerToken, ownerWs, viewerToken, outsiderToken := setupMCPTestWorkspace(t, tempDir)
	mcpHandler := &MCPHandler{DataDir: tempDir}

	callMCP := func(token string, name string, args map[string]interface{}) *httptest.ResponseRecorder {
		paramsBytes, _ := json.Marshal(map[string]interface{}{
			"name":      name,
			"arguments": args,
		})
		body, _ := json.Marshal(JSONRPCRequest{
			JSONRPC: "2.0",
			ID:      10,
			Method:  "tools/call",
			Params:  paramsBytes,
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/mcp", bytes.NewReader(body))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		mcpHandler.ServeHTTP(rec, req)
		return rec
	}

	// 1. 路徑穿越攻擊：workspace_id="." 或含斜線/..，以及 doc_id="../users" 均必須被拒絕 (400)，絕不洩漏 users.json
	for _, tc := range []struct {
		tool string
		args map[string]interface{}
	}{
		{"read_document", map[string]interface{}{"workspace_id": ".", "doc_id": "../users"}},
		{"read_document", map[string]interface{}{"workspace_id": "workspaces/" + ownerWs, "doc_id": "doc-1"}},
		{"read_document", map[string]interface{}{"workspace_id": ownerWs, "doc_id": "../../../users"}},
		{"list_documents", map[string]interface{}{"workspace_id": ".."}},
		{"create_document", map[string]interface{}{"workspace_id": "../evil", "title": "hack", "content": "x"}},
	} {
		rec := callMCP(ownerToken, tc.tool, tc.args)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("Path Traversal (%s %+v) 預期 400，實際 %d: %s", tc.tool, tc.args, rec.Code, rec.Body.String())
		}
		if strings.Contains(rec.Body.String(), "SUPER_SECRET_BCRYPT_HASH") {
			t.Fatalf("嚴重漏洞：MCP 回應洩漏了 users.json 內容！")
		}
	}

	// 2. 跨工作區越權：外人無法存取 ownerWs；viewer 無法 create_document
	if rec := callMCP(outsiderToken, "list_documents", map[string]interface{}{"workspace_id": ownerWs}); rec.Code != http.StatusForbidden {
		t.Errorf("外人呼叫 list_documents 預期 403，實際 %d: %s", rec.Code, rec.Body.String())
	}
	if rec := callMCP(viewerToken, "create_document", map[string]interface{}{"workspace_id": ownerWs, "title": "Viewer Hack", "content": "nope"}); rec.Code != http.StatusForbidden {
		t.Errorf("viewer 呼叫 create_document 預期 403，實際 %d: %s", rec.Code, rec.Body.String())
	}

	// 3. 合法授權：owner 建立文件應寫在 workspaces/<wsId>/docs/ 並更新 meta.json
	createRec := callMCP(ownerToken, "create_document", map[string]interface{}{
		"workspace_id": ownerWs,
		"title":        "MCP 原子筆記",
		"content":      "包含關鍵字 QuantumLock",
	})
	if createRec.Code != http.StatusOK {
		t.Fatalf("合法 create_document 預期 200，實際 %d: %s", createRec.Code, createRec.Body.String())
	}

	// 確認寫入路徑在 workspaces/<ownerWs>/docs/ 且 meta.json 已登記，絕不建立根目錄 <tempDir>/<ownerWs>
	if _, err := os.Stat(filepath.Join(tempDir, ownerWs)); !os.IsNotExist(err) {
		t.Fatalf("MCP 不應寫入 DataDir 根目錄 %s", filepath.Join(tempDir, ownerWs))
	}
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", ownerWs, "meta.json"), &meta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}
	if len(meta.DocMeta) != 1 {
		t.Fatalf("預期 meta.DocMeta 新增 1 筆記錄，實際 %d", len(meta.DocMeta))
	}
	var createdID string
	for id := range meta.DocMeta {
		createdID = id
	}

	// 4. viewer 具備該工作區唯讀權限，可正常 list / read / search
	if rec := callMCP(viewerToken, "list_documents", map[string]interface{}{"workspace_id": ownerWs}); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "MCP 原子筆記") {
		t.Errorf("viewer list_documents 失敗: %d %s", rec.Code, rec.Body.String())
	}
	if rec := callMCP(viewerToken, "read_document", map[string]interface{}{"workspace_id": ownerWs, "doc_id": createdID}); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "QuantumLock") {
		t.Errorf("viewer read_document 失敗: %d %s", rec.Code, rec.Body.String())
	}
	if rec := callMCP(viewerToken, "search_notes", map[string]interface{}{"workspace_id": ownerWs, "query": "QuantumLock"}); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), createdID) {
		t.Errorf("viewer search_notes 失敗: %d %s", rec.Code, rec.Body.String())
	}
}
