package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// SearchResultItem 單筆搜尋結果
type SearchResultItem struct {
	DocID     string `json:"docId"`
	Title     string `json:"title"`
	Snippet   string `json:"snippet"`
	MatchType string `json:"matchType"` // "title" | "content" | "tag"
}

// SearchDocs 在工作區所有活躍文檔中跨標題、區塊內容與標籤執行全文搜尋
func (h *DocHandler) SearchDocs(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" {
		query = strings.TrimSpace(r.URL.Query().Get("query"))
	}

	w.Header().Set("Content-Type", "application/json")

	if query == "" {
		json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 0,
			"data": map[string]interface{}{
				"results": []SearchResultItem{},
			},
		})
		return
	}

	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	unlock := h.rLockWorkspace(wsID)
	defer unlock()

	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的搜尋權限"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	lowerQ := strings.ToLower(query)
	var results []SearchResultItem
	matchedDocIDs := make(map[string]bool)

	// 1. 優先搜尋 Title（標題命中）
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 {
			continue
		}
		if strings.Contains(strings.ToLower(summary.Title), lowerQ) {
			matchedDocIDs[docID] = true
			snippet := summary.Excerpt
			if snippet == "" {
				snippet = summary.Title
			}
			results = append(results, SearchResultItem{
				DocID:     docID,
				Title:     summary.Title,
				Snippet:   snippet,
				MatchType: "title",
			})
		}
	}

	// 2. 次之搜尋 Tags（標籤命中）
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 || matchedDocIDs[docID] {
			continue
		}
		for _, tag := range summary.Tags {
			cleanTag := strings.TrimPrefix(tag, "#")
			if strings.Contains(strings.ToLower(cleanTag), lowerQ) {
				matchedDocIDs[docID] = true
				results = append(results, SearchResultItem{
					DocID:     docID,
					Title:     summary.Title,
					Snippet:   fmt.Sprintf("標籤命中: #%s", cleanTag),
					MatchType: "tag",
				})
				break
			}
		}
	}

	// 3. 搜尋 Blocks 內容（內文全文命中）
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 || matchedDocIDs[docID] {
			continue
		}

		docPath := h.getDocPath(wsID, docID)
		var doc model.Document
		if err := storage.ReadJSON(docPath, &doc); err != nil || doc.DeletedAt > 0 {
			continue
		}

		for _, blk := range doc.Blocks {
			content := blk.Content
			if blk.Type == "kanban" {
				if kbLines := extractKanbanTextLines(blk); len(kbLines) > 0 {
					content = strings.Join(kbLines, " ")
				}
			} else if blk.Type == "link" && blk.Meta != nil {
				parts := make([]string, 0, 3)
				if t, ok := blk.Meta["linkTitle"].(string); ok && strings.TrimSpace(t) != "" {
					parts = append(parts, strings.TrimSpace(t))
				}
				if d, ok := blk.Meta["linkDescription"].(string); ok && strings.TrimSpace(d) != "" {
					parts = append(parts, strings.TrimSpace(d))
				}
				if u, ok := blk.Meta["url"].(string); ok && strings.TrimSpace(u) != "" {
					parts = append(parts, strings.TrimSpace(u))
				} else if strings.TrimSpace(blk.Content) != "" {
					parts = append(parts, strings.TrimSpace(blk.Content))
				}
				if len(parts) > 0 {
					content = strings.Join(parts, " ")
				}
			}
			runes := []rune(content)
			lowerRunes := []rune(strings.ToLower(content))
			queryRunes := []rune(lowerQ)
			if len(queryRunes) == 0 {
				continue
			}

			// 在 lowerRunes 中尋找 queryRunes 的起始位置
			matchPos := -1
			for i := 0; i <= len(lowerRunes)-len(queryRunes); i++ {
				match := true
				for j := 0; j < len(queryRunes); j++ {
					if lowerRunes[i+j] != queryRunes[j] {
						match = false
						break
					}
				}
				if match {
					matchPos = i
					break
				}
			}

			if matchPos != -1 {
				matchedDocIDs[docID] = true

				// 擷取關鍵字前後上下文片段 (若大小寫轉換改變 rune 長度如土耳其文 İ，改以 lowerRunes 截取並嚴格夾制邊界防 Panic)
				snippetRunes := runes
				if len(lowerRunes) != len(runes) {
					snippetRunes = lowerRunes
				}
				start := matchPos - 30
				if start < 0 {
					start = 0
				}
				if start > len(snippetRunes) {
					start = len(snippetRunes)
				}
				end := matchPos + len(queryRunes) + 50
				if end > len(snippetRunes) {
					end = len(snippetRunes)
				}
				if end < start {
					end = start
				}
				snippet := string(snippetRunes[start:end])
				if start > 0 {
					snippet = "..." + snippet
				}
				if end < len(snippetRunes) {
					snippet = snippet + "..."
				}

				results = append(results, SearchResultItem{
					DocID:     docID,
					Title:     summary.Title,
					Snippet:   snippet,
					MatchType: "content",
				})
				break
			}
		}
	}

	if results == nil {
		results = []SearchResultItem{}
	}

	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"results": results,
		},
	})
}

// TagItem 標籤統計項目
type TagItem struct {
	Name   string   `json:"name"`
	Count  int      `json:"count"`
	DocIDs []string `json:"docIds"`
}

// GetTags 聚合工作區內所有活躍文檔的標籤、出現頻率與文檔關聯清單
func (h *DocHandler) GetTags(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	if !isSafeDocID(wsID) {
		http.Error(w, `{"error":"Invalid workspace ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	unlock := h.rLockWorkspace(wsID)
	defer unlock()

	metaPath := h.getMetaPath(wsID)

	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			http.Error(w, `{"error":"Forbidden: 您沒有此工作區的標籤檢視權限"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	tagMap := make(map[string][]string) // tag -> []docID

	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 {
			continue
		}
		for _, tag := range summary.Tags {
			cleanTag := strings.TrimPrefix(strings.TrimSpace(tag), "#")
			if cleanTag == "" {
				continue
			}
			tagMap[cleanTag] = append(tagMap[cleanTag], docID)
		}
	}

	var tags []TagItem
	for name, docIDs := range tagMap {
		// 確保 docIDs 去重
		uniqueDocIDs := make([]string, 0, len(docIDs))
		seen := make(map[string]bool)
		for _, id := range docIDs {
			if !seen[id] {
				seen[id] = true
				uniqueDocIDs = append(uniqueDocIDs, id)
			}
		}

		tags = append(tags, TagItem{
			Name:   name,
			Count:  len(uniqueDocIDs),
			DocIDs: uniqueDocIDs,
		})
	}

	// 依出現次數降序，次數相同依標籤名稱升序
	sort.Slice(tags, func(i, j int) bool {
		if tags[i].Count != tags[j].Count {
			return tags[i].Count > tags[j].Count
		}
		return tags[i].Name < tags[j].Name
	})

	if tags == nil {
		tags = []TagItem{}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": map[string]interface{}{
			"tags": tags,
		},
	})
}
