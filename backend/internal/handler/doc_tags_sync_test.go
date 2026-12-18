package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

func TestExtractInlineTagsFromBlocks_RulesAndExclusions(t *testing.T) {
	blocks := []model.Block{
		{
			ID:      "b1",
			Type:    "paragraph",
			Content: "#可愛 這是測試 #dev_ops #release-2026 #cafe #add",
		},
		{
			ID:      "b2",
			Type:    "paragraph",
			Content: "連結 https://example.com/page#anchor 不該被算作標籤，# 標題也不該算，色碼 #ffffff #fff #ef4444 #1d4ed8 與純數字 #123 也不該算",
		},
		{
			ID:      "b3",
			Type:    "paragraph",
			Content: "第二行再出現 #可愛 應去重",
		},
	}

	got := extractInlineTagsFromBlocks(blocks)
	want := map[string]bool{
		"可愛":           true,
		"dev_ops":      true,
		"release-2026": true,
		"cafe":         true,
		"add":          true,
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("extractInlineTagsFromBlocks 結果不符:\ngot:  %#v\nwant: %#v", got, want)
	}
}

func TestSaveDoc_DeletingLastInlineTagClearsDocMetaAndTagsIndex(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	wsID := "ws-tag-delete-sync"

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Get("/tags", docH.GetTags)
	})

	// 1. 建立含內文 #可愛 的文件
	initialDoc := model.Document{
		ID:     "doc-cute",
		Title:  "測試筆記",
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "今天很 #可愛"}},
	}
	body1, _ := json.Marshal(initialDoc)
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-cute", bytes.NewReader(body1)))
	if rec1.Code != http.StatusOK {
		t.Fatalf("建立初始文件失敗: %d %s", rec1.Code, rec1.Body.String())
	}

	// 確認初始狀態 doc 與 GET /tags 都含 可愛
	recTagsBefore := httptest.NewRecorder()
	r.ServeHTTP(recTagsBefore, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/tags", nil))
	if !bytes.Contains(recTagsBefore.Body.Bytes(), []byte(`"可愛"`)) {
		t.Fatalf("預期初始 GET /tags 包含 可愛，實際: %s", recTagsBefore.Body.String())
	}

	// 2. 從正文刪除最後一個 #可愛，即使請求仍帶著舊 Tags: ["可愛"]，後端也必須精準剔除
	stalePayload := model.Document{
		ID:     "doc-cute",
		Title:  "測試筆記",
		Tags:   []string{"可愛"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "今天很開心"}},
	}
	body2, _ := json.Marshal(stalePayload)
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-cute", bytes.NewReader(body2)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("更新刪除標籤文件失敗: %d %s", rec2.Code, rec2.Body.String())
	}

	var saveResp struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &saveResp); err != nil {
		t.Fatalf("解析回應失敗: %v", err)
	}
	if len(saveResp.Data.Tags) != 0 {
		t.Fatalf("刪除內文最後一個 #可愛 後回應 doc.Tags 應為空，實際: %#v", saveResp.Data.Tags)
	}

	// 檢查磁碟 doc.json 與 meta.json
	var persistedDoc model.Document
	if err := storage.ReadJSON(docH.getDocPath(wsID, "doc-cute"), &persistedDoc); err != nil {
		t.Fatalf("讀取持久化 doc.json 失敗: %v", err)
	}
	if len(persistedDoc.Tags) != 0 {
		t.Fatalf("持久化 doc.json Tags 應為空，實際: %#v", persistedDoc.Tags)
	}

	var persistedMeta model.WorkspaceMeta
	if err := storage.ReadJSON(docH.getMetaPath(wsID), &persistedMeta); err != nil {
		t.Fatalf("讀取持久化 meta.json 失敗: %v", err)
	}
	if len(persistedMeta.DocMeta["doc-cute"].Tags) != 0 {
		t.Fatalf("持久化 meta.DocMeta[doc-cute].Tags 應為空，實際: %#v", persistedMeta.DocMeta["doc-cute"].Tags)
	}

	// 檢查 GET /tags 徹底清空
	recTagsAfter := httptest.NewRecorder()
	r.ServeHTTP(recTagsAfter, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/tags", nil))
	var tagsResp struct {
		Code int `json:"code"`
		Data struct {
			Tags []TagItem `json:"tags"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recTagsAfter.Body.Bytes(), &tagsResp)
	if len(tagsResp.Data.Tags) != 0 {
		t.Fatalf("刪除最後一個 #可愛 後 GET /tags 應為空，實際: %#v", tagsResp.Data.Tags)
	}
}

func TestSaveDoc_HealsLegacyStaleTagsAndPreservesManualAPITags(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	wsID := "ws-tag-legacy-and-manual"

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Get("/tags", docH.GetTags)
	})

	// 場景 A：歷史殘留檔（磁碟上 Blocks 已無 #可愛，但 Tags 與 meta 殘留 ["可愛"]）
	legacyDoc := model.Document{
		ID:          "doc-legacy",
		WorkspaceID: wsID,
		Title:       "歷史殘留檔",
		Tags:        []string{"可愛"},
		Blocks:      []model.Block{{ID: "b1", Type: "paragraph", Content: "正文早就不含標籤"}},
	}
	if err := storage.WriteJSONAtomic(docH.getDocPath(wsID, legacyDoc.ID), legacyDoc); err != nil {
		t.Fatalf("寫入歷史測試檔失敗: %v", err)
	}
	docH.SyncMetaAndGraph(wsID, legacyDoc, "正文早就不含標籤")

	// 前端重新編輯並明確送出空 Tags: [] -> 必須自癒徹底清空，不得回補 existingDoc.Tags
	healPayload := model.Document{
		ID:     "doc-legacy",
		Title:  "歷史殘留檔",
		Tags:   []string{},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "正文微調一次"}},
	}
	healBytes, _ := json.Marshal(healPayload)
	recHeal := httptest.NewRecorder()
	r.ServeHTTP(recHeal, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-legacy", bytes.NewReader(healBytes)))
	if recHeal.Code != http.StatusOK {
		t.Fatalf("歷史殘留檔存檔失敗: %d %s", recHeal.Code, recHeal.Body.String())
	}
	var healedDoc model.Document
	_ = storage.ReadJSON(docH.getDocPath(wsID, "doc-legacy"), &healedDoc)
	if len(healedDoc.Tags) != 0 {
		t.Fatalf("歷史殘留檔重新儲存後應清空 Tags，實際: %#v", healedDoc.Tags)
	}
	var healedMeta model.WorkspaceMeta
	_ = storage.ReadJSON(docH.getMetaPath(wsID), &healedMeta)
	if len(healedMeta.DocMeta["doc-legacy"].Tags) != 0 {
		t.Fatalf("歷史殘留檔重新儲存後 meta Tags 應清空，實際: %#v", healedMeta.DocMeta["doc-legacy"].Tags)
	}

	// 場景 B：API 純手動 Tags: ["go"]（前後內文皆無 #go）-> 更新後必須保留 "go"
	manualDoc := model.Document{
		ID:     "doc-manual",
		Title:  "純 API 標籤筆記",
		Tags:   []string{"go"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "正文不含井字號，再加一個 #可愛"}},
	}
	bManual1, _ := json.Marshal(manualDoc)
	recM1 := httptest.NewRecorder()
	r.ServeHTTP(recM1, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-manual", bytes.NewReader(bManual1)))
	if recM1.Code != http.StatusOK {
		t.Fatalf("建立混合標籤檔失敗: %d", recM1.Code)
	}

	// 刪掉內文 #可愛，請求仍帶著 ["go", "可愛"] -> 應剔除 "可愛"，完整保留 "go"
	manualDocUpdate := model.Document{
		ID:     "doc-manual",
		Title:  "純 API 標籤筆記",
		Tags:   []string{"go", "可愛"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "正文不含井字號"}},
	}
	bManual2, _ := json.Marshal(manualDocUpdate)
	recM2 := httptest.NewRecorder()
	r.ServeHTTP(recM2, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-manual", bytes.NewReader(bManual2)))
	if recM2.Code != http.StatusOK {
		t.Fatalf("更新混合標籤檔失敗: %d", recM2.Code)
	}
	var persistedManual model.Document
	_ = storage.ReadJSON(docH.getDocPath(wsID, "doc-manual"), &persistedManual)
	if !reflect.DeepEqual(persistedManual.Tags, []string{"go"}) {
		t.Fatalf("預期剔除已刪內文標籤 #可愛 並保留 API 手動標籤 go，實際: %#v", persistedManual.Tags)
	}
}

func TestSavePublicSharedDoc_DeletingInlineTagClearsTagsAndIndex(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	wsID := "ws-public-tag-sync"

	r := chi.NewRouter()
	r.Put("/api/v1/public/docs/{id}", docH.SavePublicSharedDoc)
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Get("/tags", docH.GetTags)
	})

	doc := model.Document{
		ID:                "doc-pub-tag",
		Title:             "公開協作標籤測試",
		IsPublic:          true,
		CollaborationMode: "link_edit",
		Blocks:            []model.Block{{ID: "b1", Type: "paragraph", Content: "公開內容 #可愛"}},
	}
	b1, _ := json.Marshal(doc)
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-pub-tag", bytes.NewReader(b1)))
	if rec1.Code != http.StatusOK {
		t.Fatalf("建立公開文件失敗: %d", rec1.Code)
	}

	// 公開協作端點刪掉內文 #可愛（即使仍附帶舊 Tags: ["可愛"]）
	pubUpdate := model.Document{
		ID:     "doc-pub-tag",
		Title:  "公開協作標籤測試",
		Tags:   []string{"可愛"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "公開內容已移除標籤"}},
	}
	b2, _ := json.Marshal(pubUpdate)
	rec2 := httptest.NewRecorder()
	r.ServeHTTP(rec2, httptest.NewRequest("PUT", "/api/v1/public/docs/doc-pub-tag", bytes.NewReader(b2)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("SavePublicSharedDoc 失敗: %d %s", rec2.Code, rec2.Body.String())
	}

	var persisted model.Document
	_ = storage.ReadJSON(docH.getDocPath(wsID, "doc-pub-tag"), &persisted)
	if len(persisted.Tags) != 0 {
		t.Fatalf("SavePublicSharedDoc 刪除內文 #可愛 後 doc.Tags 應為空，實際: %#v", persisted.Tags)
	}

	recTags := httptest.NewRecorder()
	r.ServeHTTP(recTags, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/tags", nil))
	if bytes.Contains(recTags.Body.Bytes(), []byte(`"可愛"`)) {
		t.Fatalf("SavePublicSharedDoc 刪除 #可愛 後 GET /tags 不應殘留: %s", recTags.Body.String())
	}
}

func TestSyncDocWithConflictCheck_DeletingInlineTagSyncsAndPreservesManualTags(t *testing.T) {
	tempDir := t.TempDir()
	docH := &DocHandler{DataDir: tempDir}
	syncH := &SyncHandler{DataDir: tempDir, DocHandler: docH}
	wsID := "ws-offline-tag-sync"

	r := chi.NewRouter()
	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Put("/docs/{id}", docH.SaveDoc)
		ws.Post("/sync", syncH.SyncDocWithConflictCheck)
		ws.Get("/tags", docH.GetTags)
	})

	// 1. 建立含手動 tag "manual" 與內文 "#可愛" 的伺服器文件
	initDoc := model.Document{
		ID:     "doc-sync-tag",
		Title:  "離線同步測試",
		Tags:   []string{"manual"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "初版 #可愛"}},
	}
	b1, _ := json.Marshal(initDoc)
	rec1 := httptest.NewRecorder()
	r.ServeHTTP(rec1, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-sync-tag", bytes.NewReader(b1)))
	if rec1.Code != http.StatusOK {
		t.Fatalf("建立初始檔失敗: %d", rec1.Code)
	}
	var savedInit struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(rec1.Body.Bytes(), &savedInit)

	// 2. 離線無衝突同步：移除內文 #可愛，仍帶著舊 Tags: ["manual", "可愛"]
	syncReq := ResolveConflictRequest{
		ClientBaseVer: savedInit.Data.UpdatedAt,
		ClientDoc: model.Document{
			ID:        "doc-sync-tag",
			Title:     "離線同步測試",
			Tags:      []string{"manual", "可愛"},
			UpdatedAt: savedInit.Data.UpdatedAt + 1000,
			Blocks:    []model.Block{{ID: "b1", Type: "paragraph", Content: "已移除內文標籤"}},
		},
	}
	sb, _ := json.Marshal(syncReq)
	recSync := httptest.NewRecorder()
	r.ServeHTTP(recSync, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/sync", bytes.NewReader(sb)))
	if recSync.Code != http.StatusOK {
		t.Fatalf("SyncDocWithConflictCheck 失敗: %d %s", recSync.Code, recSync.Body.String())
	}

	var syncedDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-sync-tag.json"), &syncedDoc)
	if !reflect.DeepEqual(syncedDoc.Tags, []string{"manual"}) {
		t.Fatalf("離線無衝突同步應剔除 #可愛 並保留 manual，實際: %#v", syncedDoc.Tags)
	}

	// 3. 衝突分支測試：先讓伺服器文章再含 #衝突標籤，再送一個過期 ClientBaseVer 但刪掉 #衝突標籤 的客戶端版本
	withConflictTag := model.Document{
		ID:     "doc-sync-tag",
		Title:  "離線同步測試",
		Tags:   []string{"manual"},
		Blocks: []model.Block{{ID: "b1", Type: "paragraph", Content: "伺服器端 #衝突標籤"}},
	}
	b3, _ := json.Marshal(withConflictTag)
	rec3 := httptest.NewRecorder()
	r.ServeHTTP(rec3, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-sync-tag", bytes.NewReader(b3)))
	var latestServer struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(rec3.Body.Bytes(), &latestServer)

	conflictReq := ResolveConflictRequest{
		ClientBaseVer: latestServer.Data.UpdatedAt - 5000,
		ClientDoc: model.Document{
			ID:        "doc-sync-tag",
			Title:     "離線同步測試",
			Tags:      []string{"manual", "衝突標籤"},
			UpdatedAt: latestServer.Data.UpdatedAt - 1000,
			Blocks:    []model.Block{{ID: "b1", Type: "paragraph", Content: "客戶端刪除了衝突標籤"}},
		},
	}
	cb, _ := json.Marshal(conflictReq)
	recConflict := httptest.NewRecorder()
	r.ServeHTTP(recConflict, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/sync", bytes.NewReader(cb)))
	if recConflict.Code != http.StatusOK {
		t.Fatalf("衝突同步失敗: %d %s", recConflict.Code, recConflict.Body.String())
	}
	var conflictResp struct {
		Data struct {
			Conflict    bool           `json:"conflict"`
			ConflictDoc model.Document `json:"conflictDoc"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recConflict.Body.Bytes(), &conflictResp)
	if !conflictResp.Data.Conflict {
		t.Fatalf("預期觸發衝突副本分支")
	}
	if !reflect.DeepEqual(conflictResp.Data.ConflictDoc.Tags, []string{"manual"}) {
		t.Fatalf("衝突副本應剔除客戶端已刪之 #衝突標籤 並保留 manual，實際: %#v", conflictResp.Data.ConflictDoc.Tags)
	}
}
