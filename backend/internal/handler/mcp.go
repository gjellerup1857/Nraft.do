package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

// MCPHandler 實現 Anthropic Model Context Protocol (JSON-RPC 2.0)
// 強制 JWT 認證、工作區成員授權、路徑穿越校驗與持鎖原子讀寫
type MCPHandler struct {
	DataDir     string
	R2Publisher *publish.R2Publisher
	R2Queue     *storage.WriteBehindQueue
}

type JSONRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      interface{}     `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type JSONRPCResponse struct {
	JSONRPC string      `json:"jsonrpc"`
	ID      interface{} `json:"id"`
	Result  interface{} `json:"result,omitempty"`
	Error   interface{} `json:"error,omitempty"`
}

type ToolDefinition struct {
	Name        string      `json:"name"`
	Description string      `json:"description"`
	InputSchema interface{} `json:"inputSchema"`
}

func resolveMCPAuth(dataDir string, r *http.Request) (userID, tokenWsID string, ok bool) {
	if uid := strings.TrimSpace(auth.GetUserID(r)); uid != "" {
		return uid, strings.TrimSpace(auth.GetWorkspaceID(r)), true
	}
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if authHeader == "" {
		return "", "", false
	}
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", "", false
	}
	claims, err := ValidateActiveToken(dataDir, strings.TrimSpace(parts[1]))
	if err != nil || claims == nil || strings.TrimSpace(claims.UserID) == "" {
		return "", "", false
	}
	return strings.TrimSpace(claims.UserID), strings.TrimSpace(claims.WorkspaceID), true
}

func writeMCPRPCError(w http.ResponseWriter, status int, id interface{}, code int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(JSONRPCResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: map[string]interface{}{
			"code":    code,
			"message": message,
		},
	})
}

func (h *MCPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	userID, tokenWsID, authed := resolveMCPAuth(h.DataDir, r)
	if !authed {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}

	var req JSONRPCRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*1024*1024)).Decode(&req); err != nil {
		writeMCPRPCError(w, http.StatusBadRequest, nil, -32700, "Parse error")
		return
	}

	w.Header().Set("Content-Type", "application/json")

	switch req.Method {
	case "initialize":
		res := JSONRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]interface{}{
				"protocolVersion": "2024-11-05",
				"capabilities": map[string]interface{}{
					"tools": map[string]interface{}{},
				},
				"serverInfo": map[string]interface{}{
					"name":    "nraft-mcp-server",
					"version": "1.0.0",
				},
			},
		}
		_ = json.NewEncoder(w).Encode(res)

	case "tools/list":
		tools := []ToolDefinition{
			{
				Name:        "list_documents",
				Description: "列出 Nraft.do 知識庫中的所有筆記與標題",
				InputSchema: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"workspace_id": map[string]interface{}{
							"type":        "string",
							"description": "工作區 ID (選填，預設為登入憑證綁定之工作區)",
						},
					},
				},
			},
			{
				Name:        "read_document",
				Description: "讀取指定筆記 ID 的完整區塊內容與標題",
				InputSchema: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"workspace_id": map[string]interface{}{
							"type": "string",
						},
						"doc_id": map[string]interface{}{
							"type":        "string",
							"description": "筆記 ID",
						},
					},
					"required": []string{"doc_id"},
				},
			},
			{
				Name:        "create_document",
				Description: "在 Nraft.do 知識庫中建立一篇新筆記",
				InputSchema: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"workspace_id": map[string]interface{}{
							"type": "string",
						},
						"title": map[string]interface{}{
							"type":        "string",
							"description": "筆記標題",
						},
						"content": map[string]interface{}{
							"type":        "string",
							"description": "筆記正文文字",
						},
					},
					"required": []string{"title"},
				},
			},
			{
				Name:        "search_notes",
				Description: "在知識庫中根據關鍵字搜尋相關筆記與內容",
				InputSchema: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"workspace_id": map[string]interface{}{
							"type": "string",
						},
						"query": map[string]interface{}{
							"type":        "string",
							"description": "搜尋關鍵字",
						},
					},
					"required": []string{"query"},
				},
			},
		}

		res := JSONRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]interface{}{
				"tools": tools,
			},
		}
		_ = json.NewEncoder(w).Encode(res)

	case "tools/call":
		var callParams struct {
			Name      string                 `json:"name"`
			Arguments map[string]interface{} `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &callParams); err != nil {
			writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32602, "Invalid params")
			return
		}

		wsID := ""
		if callParams.Arguments != nil {
			if rawWS, exists := callParams.Arguments["workspace_id"]; exists {
				wsStr, ok := rawWS.(string)
				if !ok {
					writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32602, "Invalid workspace_id")
					return
				}
				wsID = strings.TrimSpace(wsStr)
			}
		}
		if wsID == "" {
			wsID = tokenWsID
		}
		if wsID == "" {
			if u, _ := ResolveUserByID(h.DataDir, userID); u != nil && len(u.Workspaces) > 0 {
				wsID = strings.TrimSpace(u.Workspaces[0])
			}
		}
		if !isSafeDocID(wsID) {
			writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32602, "Invalid workspace_id")
			return
		}

		wsRole, userEmail, _ := GetWorkspaceUserRole(h.DataDir, userID, wsID)
		if wsRole != "owner" && wsRole != "editor" && wsRole != "viewer" {
			writeMCPRPCError(w, http.StatusForbidden, req.ID, -32003, "Forbidden: no access to target workspace")
			return
		}

		wsDir := filepath.Join(h.DataDir, "workspaces", wsID)
		docsDir := filepath.Join(wsDir, "docs")
		metaPath := filepath.Join(wsDir, "meta.json")

		switch callParams.Name {
		case "list_documents":
			rUnlock := rLockWorkspace(h.DataDir, wsID)
			files, _ := os.ReadDir(docsDir)
			var list []map[string]interface{}
			for _, f := range files {
				if f.IsDir() || !strings.HasSuffix(f.Name(), ".json") {
					continue
				}
				dID := strings.TrimSuffix(f.Name(), ".json")
				if !isSafeDocID(dID) {
					continue
				}
				var doc model.Document
				if err := storage.ReadJSON(filepath.Join(docsDir, f.Name()), &doc); err == nil {
					if doc.DeletedAt > 0 {
						continue
					}
					list = append(list, map[string]interface{}{
						"id":        doc.ID,
						"title":     doc.Title,
						"updatedAt": doc.UpdatedAt,
						"isPublic":  doc.IsPublic,
					})
				}
			}
			rUnlock()

			sort.Slice(list, func(i, j int) bool {
				idI, _ := list[i]["id"].(string)
				idJ, _ := list[j]["id"].(string)
				return idI < idJ
			})
			_ = json.NewEncoder(w).Encode(JSONRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]interface{}{
					"content": []map[string]interface{}{
						{"type": "text", "text": fmt.Sprintf("知識庫共找到 %d 篇筆記:\n%s", len(list), toJSONString(list))},
					},
				},
			})

		case "read_document":
			docID, _ := callParams.Arguments["doc_id"].(string)
			docID = strings.TrimSpace(docID)
			if !isSafeDocID(docID) {
				writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32602, "Invalid doc_id")
				return
			}

			rUnlock := rLockWorkspace(h.DataDir, wsID)
			var doc model.Document
			readErr := storage.ReadJSON(filepath.Join(docsDir, docID+".json"), &doc)
			rUnlock()

			if readErr != nil || doc.DeletedAt > 0 {
				_ = json.NewEncoder(w).Encode(JSONRPCResponse{
					JSONRPC: "2.0",
					ID:      req.ID,
					Result: map[string]interface{}{
						"isError": true,
						"content": []map[string]interface{}{
							{"type": "text", "text": fmt.Sprintf("找不到筆記 ID: %s", docID)},
						},
					},
				})
				return
			}
			docBytes, _ := json.MarshalIndent(doc, "", "  ")
			_ = json.NewEncoder(w).Encode(JSONRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]interface{}{
					"content": []map[string]interface{}{
						{"type": "text", "text": string(docBytes)},
					},
				},
			})

		case "create_document":
			if wsRole != "owner" && wsRole != "editor" {
				writeMCPRPCError(w, http.StatusForbidden, req.ID, -32003, "Forbidden: viewer cannot create document")
				return
			}

			title, _ := callParams.Arguments["title"].(string)
			title = strings.TrimSpace(title)
			if title == "" {
				title = "未命名筆記"
			}
			content, _ := callParams.Arguments["content"].(string)
			nowMs := time.Now().UnixMilli()
			docID := "doc-" + uuid.New().String()
			blkID := "blk-" + uuid.New().String()

			wUnlock := lockWorkspace(h.DataDir, wsID)
			ownerEmail := ResolveWorkspaceOwnerEmail(h.DataDir, wsID)
			if ownerEmail == "" {
				ownerEmail = userEmail
			}
			newDoc := model.Document{
				ID:                docID,
				WorkspaceID:       wsID,
				FolderID:          "",
				Title:             title,
				OwnerEmail:        ownerEmail,
				CollaborationMode: "collaborators_edit",
				CreatedAt:         nowMs,
				UpdatedAt:         nowMs,
				Blocks: []model.Block{
					{
						ID:      blkID,
						Type:    "paragraph",
						Content: content,
					},
				},
				OutgoingLinks: []string{},
			}

			if err := storage.WriteJSONAtomic(filepath.Join(docsDir, docID+".json"), newDoc); err != nil {
				wUnlock()
				writeMCPRPCError(w, http.StatusInternalServerError, req.ID, -32603, "Failed to persist document")
				return
			}

			var meta model.WorkspaceMeta
			_ = storage.ReadJSON(metaPath, &meta)
			if meta.WorkspaceID == "" {
				meta.WorkspaceID = wsID
			}
			if meta.OwnerEmail == "" && ownerEmail != "" {
				meta.OwnerEmail = ownerEmail
			}
			if meta.DocMeta == nil {
				meta.DocMeta = make(map[string]model.DocSummary)
			}
			meta.DocMeta[docID] = model.DocSummary{
				ID:                docID,
				FolderID:          "",
				Title:             title,
				OwnerEmail:        ownerEmail,
				CollaborationMode: newDoc.CollaborationMode,
				CreatedAt:         nowMs,
				UpdatedAt:         nowMs,
				Excerpt:           extractDocPlainExcerpt(newDoc.Blocks),
			}
			meta.UpdatedAt = nowMs
			_ = storage.WriteJSONAtomic(metaPath, meta)
			syncDocToIndex(h.DataDir, wsID, newDoc, ownerEmail)
			wUnlock()

			if h.R2Publisher != nil && ownerEmail != "" {
				r2Pub := h.R2Publisher
				docSnap := newDoc
				dispatchR2Job(h.R2Queue, "doc:"+wsID+":"+docID, func(ctx context.Context) error {
					err := r2Pub.SyncWorkspaceDoc(ctx, ownerEmail, wsID, "", docID, docSnap)
					logR2SyncErr("SyncWorkspaceDoc", wsID, docID, err)
					return err
				})
				dispatchWorkspaceMetaR2Sync(h.R2Queue, r2Pub, h.DataDir, wsID, ownerEmail)
			}

			_ = json.NewEncoder(w).Encode(JSONRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]interface{}{
					"content": []map[string]interface{}{
						{"type": "text", "text": fmt.Sprintf("已成功建立筆記「%s」(ID: %s)", title, docID)},
					},
				},
			})

		case "search_notes":
			query, _ := callParams.Arguments["query"].(string)
			queryLower := strings.ToLower(query)

			rUnlock := rLockWorkspace(h.DataDir, wsID)
			files, _ := os.ReadDir(docsDir)
			var matched []map[string]interface{}
			for _, f := range files {
				if f.IsDir() || !strings.HasSuffix(f.Name(), ".json") {
					continue
				}
				dID := strings.TrimSuffix(f.Name(), ".json")
				if !isSafeDocID(dID) {
					continue
				}
				var doc model.Document
				if err := storage.ReadJSON(filepath.Join(docsDir, f.Name()), &doc); err == nil {
					if doc.DeletedAt > 0 {
						continue
					}
					hit := strings.Contains(strings.ToLower(doc.Title), queryLower)
					if !hit {
						for _, blk := range doc.Blocks {
							if strings.Contains(strings.ToLower(blk.Content), queryLower) {
								hit = true
								break
							}
						}
					}
					if hit {
						matched = append(matched, map[string]interface{}{
							"id":    doc.ID,
							"title": doc.Title,
						})
					}
				}
			}
			rUnlock()

			sort.Slice(matched, func(i, j int) bool {
				idI, _ := matched[i]["id"].(string)
				idJ, _ := matched[j]["id"].(string)
				return idI < idJ
			})

			_ = json.NewEncoder(w).Encode(JSONRPCResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]interface{}{
					"content": []map[string]interface{}{
						{"type": "text", "text": fmt.Sprintf("搜尋「%s」共找到 %d 篇相關筆記:\n%s", query, len(matched), toJSONString(matched))},
					},
				},
			})

		default:
			writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32601, fmt.Sprintf("Method '%s' not found", callParams.Name))
		}

	default:
		writeMCPRPCError(w, http.StatusBadRequest, req.ID, -32601, "Method not found")
	}
}

func toJSONString(v interface{}) string {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return "[]"
	}
	return string(b)
}
