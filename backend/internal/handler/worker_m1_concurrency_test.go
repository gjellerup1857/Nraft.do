package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"unicode/utf8"

	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// TestWorkerM1_ConcurrentDeleteAndRestore 測試高並發軟刪除與還原下的元資料一致性 (防 Split-Brain)
func TestWorkerM1_ConcurrentDeleteAndRestore(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-concurrent-test"
	docID := "doc-race-target"

	// 建立初始文檔
	doc := model.Document{
		ID:    docID,
		Title: "Race Target Document",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "Concurrent Race Content"},
		},
	}
	body, _ := json.Marshal(doc)
	reqInit := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	wInit := httptest.NewRecorder()
	router.ServeHTTP(wInit, reqInit)
	if wInit.Code != http.StatusOK {
		t.Fatalf("建立初始文檔失敗: %d", wInit.Code)
	}

	concurrency := 40
	var wg sync.WaitGroup
	wg.Add(concurrency * 2)

	for i := 0; i < concurrency; i++ {
		// Goroutine A: 刪除文檔
		go func() {
			defer wg.Done()
			req := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
		}()

		// Goroutine B: 還原文檔
		go func() {
			defer wg.Done()
			req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/trash/docs/"+docID+"/restore", nil)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
		}()
	}

	wg.Wait()

	// 檢查最終狀態一致性：doc 實體檔案與 meta 中的 DeletedAt 必須一致
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")

	var diskDoc model.Document
	if err := storage.ReadJSON(docPath, &diskDoc); err != nil {
		t.Fatalf("讀取磁碟文檔失敗: %v", err)
	}

	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("讀取工作區元資料失敗: %v", err)
	}

	metaSummary, exists := meta.DocMeta[docID]
	if !exists {
		t.Fatalf("Meta 中未找到文檔: %s", docID)
	}

	// 驗證無 Split-Brain
	if (diskDoc.DeletedAt == 0 && metaSummary.DeletedAt != 0) || (diskDoc.DeletedAt > 0 && metaSummary.DeletedAt == 0) {
		t.Fatalf("SPLIT-BRAIN 檢測失敗: diskDoc.DeletedAt=%d 但 metaSummary.DeletedAt=%d", diskDoc.DeletedAt, metaSummary.DeletedAt)
	}
}

// TestWorkerM1_ConcurrentMultiDocDelete 測試同工作區多文檔並發刪除下的無更新遺失 (No Lost Update)
func TestWorkerM1_ConcurrentMultiDocDelete(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-multi-delete"
	numDocs := 10

	// 建立 10 篇文檔
	for i := 0; i < numDocs; i++ {
		docID := fmt.Sprintf("doc-multi-%d", i)
		d := model.Document{
			ID:    docID,
			Title: fmt.Sprintf("Multi Doc %d", i),
			Blocks: []model.Block{
				{ID: "b1", Type: "paragraph", Content: fmt.Sprintf("Content %d", i)},
			},
		}
		b, _ := json.Marshal(d)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(b))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("建立文檔失敗: %d", w.Code)
		}
	}

	// 同時並發刪除這 10 篇文檔
	var wg sync.WaitGroup
	wg.Add(numDocs)
	for i := 0; i < numDocs; i++ {
		id := fmt.Sprintf("doc-multi-%d", i)
		go func(targetID string) {
			defer wg.Done()
			req := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/"+targetID, nil)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
		}(id)
	}
	wg.Wait()

	// 驗證 meta.json 內所有 10 篇文檔均已被標記為軟刪除 (DeletedAt > 0)，無任何更新遺失
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}

	for i := 0; i < numDocs; i++ {
		id := fmt.Sprintf("doc-multi-%d", i)
		summary, ok := meta.DocMeta[id]
		if !ok {
			t.Errorf("文檔 %s 不在 meta.DocMeta 中", id)
		} else if summary.DeletedAt == 0 {
			t.Errorf("LOST UPDATE DETECTED: 文檔 %s 呼叫了 DeleteDoc 但 meta.DeletedAt 仍為 0", id)
		}
	}
}

// TestWorkerM1_CrossWorkspaceReorderTamperDefense 測試跨工作區重排序竄改防禦
func TestWorkerM1_CrossWorkspaceReorderTamperDefense(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsVictim := "ws-victim"
	wsAttacker := "ws-attacker"
	victimDocID := "doc-victim"

	// 在 Victim 工作區建立文檔
	victimDoc := model.Document{
		ID:    victimDocID,
		Title: "Victim Critical Document",
		Order: 100.0,
	}
	b, _ := json.Marshal(victimDoc)
	reqVictim := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsVictim+"/docs/"+victimDocID, bytes.NewReader(b))
	wVictim := httptest.NewRecorder()
	router.ServeHTTP(wVictim, reqVictim)
	if wVictim.Code != http.StatusOK {
		t.Fatalf("建立受害文檔失敗: %d", wVictim.Code)
	}

	// Attacker 嘗試在自己的工作區 ReorderDocs 呼叫中傳入 Victim 的文檔 ID
	attackPayload, _ := json.Marshal(map[string]interface{}{
		"orderedDocIds": []string{victimDocID},
	})
	reqAttack := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsAttacker+"/docs/reorder", bytes.NewReader(attackPayload))
	reqAttack.Header.Set("Content-Type", "application/json")
	wAttack := httptest.NewRecorder()
	router.ServeHTTP(wAttack, reqAttack)

	// 檢查 Victim 磁碟上的檔案是否被竄改
	victimPath := filepath.Join(tempDir, "workspaces", wsVictim, "docs", victimDocID+".json")
	var checkedDoc model.Document
	if err := storage.ReadJSON(victimPath, &checkedDoc); err != nil {
		t.Fatalf("讀取受害者文檔失敗: %v", err)
	}

	if checkedDoc.Order != 100.0 {
		t.Errorf("SECURITY VULNERABILITY: 受害文檔 Order 被竄改為 %f", checkedDoc.Order)
	}
}

// TestWorkerM1_SearchUnicodeRuneSafety 測試搜尋 CJK 多位元組字元時片段切片的 UTF-8 有效性
func TestWorkerM1_SearchUnicodeRuneSafety(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-unicode-search"
	docID := "doc-cjk"

	cjkContent := "這是一段專門用來測試中文字元切片安全性的長文本。繁體中文在 UTF-8 編碼中每個字元佔用三個位元組，如果直接以 byte index 切片很容易造成截斷亂碼。我們需要驗證上下文摘要是否能完整保留繁體中文與 Emoji 標記 🚀✨。"
	doc := model.Document{
		ID:    docID,
		Title: "繁體中文測試筆記",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: cjkContent},
		},
	}
	b, _ := json.Marshal(doc)
	reqDoc := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(b))
	wDoc := httptest.NewRecorder()
	router.ServeHTTP(wDoc, reqDoc)
	if wDoc.Code != http.StatusOK {
		t.Fatalf("建立文檔失敗: %d", wDoc.Code)
	}

	// 搜尋特定中文字
	reqSearch := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=截斷亂碼", nil)
	wSearch := httptest.NewRecorder()
	router.ServeHTTP(wSearch, reqSearch)
	if wSearch.Code != http.StatusOK {
		t.Fatalf("搜尋請求失敗: %d", wSearch.Code)
	}

	var res struct {
		Code int `json:"code"`
		Data struct {
			Results []SearchResultItem `json:"results"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wSearch.Body.Bytes(), &res)
	if len(res.Data.Results) == 0 {
		t.Fatalf("未找到搜尋結果")
	}

	snippet := res.Data.Results[0].Snippet
	if !utf8.ValidString(snippet) {
		t.Errorf("搜尋摘要包含無效 UTF-8 位元組截斷: %s", snippet)
	}
}

// TestWorkerM1_ExportFilenameControlCharSanitization 測試匯出檔名控制字元過濾
func TestWorkerM1_ExportFilenameControlCharSanitization(t *testing.T) {
	dirtyName := "測試筆記\r\n\x00\x1f/\\:*?\"<>|檔名"
	clean := sanitizeFilename(dirtyName, "fallback")
	expected := "測試筆記_檔名"
	if clean != expected {
		t.Errorf("檔名清洗結果不符: 預期 %s, 實際 %s", expected, clean)
	}

	// 檢查是否含有任何控制字元
	for _, r := range clean {
		if r < 32 || r == 127 {
			t.Errorf("清洗後的檔名依然包含控制字元: %c (%d)", r, r)
		}
	}
}
