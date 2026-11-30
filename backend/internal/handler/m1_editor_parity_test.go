package handler

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// setupM1TestRouter 建立測試專用路由
func setupM1TestRouter(t *testing.T) (*chi.Mux, string, *DocHandler) {
	tempDir, err := os.MkdirTemp("", "nraft-m1-test-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}

	h := &DocHandler{DataDir: tempDir}
	r := chi.NewRouter()

	r.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
		ws.Get("/meta", h.GetMeta)
		ws.Post("/folders", h.CreateFolder)
		ws.Put("/folders/{id}", h.UpdateFolder)
		ws.Delete("/folders/{id}", h.DeleteFolder)

		ws.Get("/docs/{id}", h.GetDoc)
		ws.Put("/docs/{id}", h.SaveDoc)
		ws.Post("/docs/reorder", h.ReorderDocs)
		ws.Delete("/docs/{id}", h.DeleteDoc)
		ws.Get("/docs/{id}/export", h.ExportDoc)

		ws.Get("/trash", h.GetTrash)
		ws.Post("/docs/{id}/restore", h.RestoreDoc)
		ws.Delete("/trash/{id}", h.PurgeTrashDoc)

		ws.Get("/search", h.SearchDocs)
		ws.Get("/tags", h.GetTags)
	})

	return r, tempDir, h
}

// 測試 1: 資料夾更新 API (PUT /folders/{id}) 及其防禦邊界
func TestM1_UpdateFolder(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-folder"

	// 1. 先建立一個資料夾
	createBody, _ := json.Marshal(map[string]interface{}{
		"name":  "初始資料夾",
		"icon":  "📁",
		"order": 1.0,
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(createBody))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("建立資料夾失敗: %d %s", w.Code, w.Body.String())
	}

	var createRes struct {
		Code int          `json:"code"`
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &createRes)
	folderID := createRes.Data.ID

	// 1.5 建立目標父資料夾（確保符合防幽靈父層驗證規格）
	parentCreateBody, _ := json.Marshal(map[string]interface{}{
		"name": "父資料夾 99",
	})
	reqParent := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(parentCreateBody))
	reqParent.Header.Set("Content-Type", "application/json")
	wParent := httptest.NewRecorder()
	router.ServeHTTP(wParent, reqParent)
	var parentCreateRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wParent.Body.Bytes(), &parentCreateRes)
	parentFolderID := parentCreateRes.Data.ID

	// 2. 正常更新資料夾名稱、圖示、排序
	updateBody, _ := json.Marshal(map[string]interface{}{
		"name":     "更新後的資料夾名稱",
		"parentId": parentFolderID,
		"icon":     "🚀",
		"order":    5.5,
	})
	reqPut := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+folderID, bytes.NewReader(updateBody))
	reqPut.Header.Set("Content-Type", "application/json")
	wPut := httptest.NewRecorder()
	router.ServeHTTP(wPut, reqPut)
	if wPut.Code != http.StatusOK {
		t.Fatalf("更新資料夾預期 200, 實際: %d %s", wPut.Code, wPut.Body.String())
	}

	var updateRes struct {
		Code int          `json:"code"`
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wPut.Body.Bytes(), &updateRes)
	if updateRes.Data.Name != "更新後的資料夾名稱" || updateRes.Data.Icon != "🚀" || updateRes.Data.Order != 5.5 || updateRes.Data.ParentID != parentFolderID {
		t.Errorf("更新資料夾結果不符: %+v", updateRes.Data)
	}

	// 3. 邊界防禦：父層設為自己自身 (ParentID == folderID) 應回傳 400
	selfParentBody, _ := json.Marshal(map[string]interface{}{
		"parentId": folderID,
	})
	reqSelf := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+folderID, bytes.NewReader(selfParentBody))
	reqSelf.Header.Set("Content-Type", "application/json")
	wSelf := httptest.NewRecorder()
	router.ServeHTTP(wSelf, reqSelf)
	if wSelf.Code != http.StatusBadRequest {
		t.Errorf("資料夾自身設為父層應回傳 400, 實際為: %d", wSelf.Code)
	}

	// 3.5 邊界防禦：父層設為不存在的幽靈資料夾應回傳 400
	ghostParentBody, _ := json.Marshal(map[string]interface{}{
		"parentId": "folder-ghost-404",
	})
	reqGhost := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+folderID, bytes.NewReader(ghostParentBody))
	reqGhost.Header.Set("Content-Type", "application/json")
	wGhost := httptest.NewRecorder()
	router.ServeHTTP(wGhost, reqGhost)
	if wGhost.Code != http.StatusBadRequest {
		t.Errorf("幽靈父資料夾應回傳 400, 實際為: %d", wGhost.Code)
	}

	// 4. 邊界防禦：更新不存在的資料夾應回傳 404
	reqNonExist := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/folder-not-found", bytes.NewReader(updateBody))
	wNonExist := httptest.NewRecorder()
	router.ServeHTTP(wNonExist, reqNonExist)
	if wNonExist.Code != http.StatusNotFound {
		t.Errorf("更新不存在資料夾應回傳 404, 實際為: %d", wNonExist.Code)
	}

	// 5. 邊界防禦：修改 folder-root 應回傳 400
	reqRoot := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/folder-root", bytes.NewReader(updateBody))
	wRoot := httptest.NewRecorder()
	router.ServeHTTP(wRoot, reqRoot)
	if wRoot.Code != http.StatusBadRequest {
		t.Errorf("修改 root folder 應回傳 400, 實際為: %d", wRoot.Code)
	}
}

// 測試 2: 文件批次排序 API (POST /docs/reorder)
func TestM1_ReorderDocs(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-reorder"

	// 建立 3 篇文檔
	for i := 1; i <= 3; i++ {
		docID := fmt.Sprintf("doc-%d", i)
		doc := model.Document{
			ID:    docID,
			Title: fmt.Sprintf("文件第 %d 篇", i),
			Blocks: []model.Block{
				{ID: "b1", Type: "paragraph", Content: fmt.Sprintf("內文 %d", i)},
			},
		}
		body, _ := json.Marshal(doc)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("建立文檔失敗: %d", w.Code)
		}
	}

	// 建立合法的目標分類資料夾（確保符合防幽靈父層驗證規格）
	targetFolderBody, _ := json.Marshal(map[string]interface{}{
		"name": "目標分類資料夾",
	})
	reqTargetFolder := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(targetFolderBody))
	reqTargetFolder.Header.Set("Content-Type", "application/json")
	wTargetFolder := httptest.NewRecorder()
	router.ServeHTTP(wTargetFolder, reqTargetFolder)
	var targetFolderRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wTargetFolder.Body.Bytes(), &targetFolderRes)
	targetFolderID := targetFolderRes.Data.ID

	// 執行批次重新排序：順序改為 [doc-3, doc-1, doc-2]
	reorderBody, _ := json.Marshal(map[string]interface{}{
		"parentFolderId": targetFolderID,
		"orderedDocIds":  []string{"doc-3", "doc-1", "doc-2"},
	})
	reqReorder := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/reorder", bytes.NewReader(reorderBody))
	reqReorder.Header.Set("Content-Type", "application/json")
	wReorder := httptest.NewRecorder()
	router.ServeHTTP(wReorder, reqReorder)
	if wReorder.Code != http.StatusOK {
		t.Fatalf("重新排序預期 200, 實際為: %d", wReorder.Code)
	}

	// 檢查 Meta 中的 Order 是否依序更新為 1.0, 2.0, 3.0
	reqMeta := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/meta", nil)
	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, reqMeta)

	var metaRes struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMeta.Body.Bytes(), &metaRes)

	if metaRes.Data.DocMeta["doc-3"].Order != 1.0 {
		t.Errorf("doc-3 Order 預期 1.0, 實際: %f", metaRes.Data.DocMeta["doc-3"].Order)
	}
	if metaRes.Data.DocMeta["doc-1"].Order != 2.0 {
		t.Errorf("doc-1 Order 預期 2.0, 實際: %f", metaRes.Data.DocMeta["doc-1"].Order)
	}
	if metaRes.Data.DocMeta["doc-2"].Order != 3.0 {
		t.Errorf("doc-2 Order 預期 3.0, 實際: %f", metaRes.Data.DocMeta["doc-2"].Order)
	}

	// 驗證磁碟上實體文檔 doc-3 的 Order 亦被正確更新
	var diskDoc3 model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-3.json"), &diskDoc3)
	if diskDoc3.Order != 1.0 {
		t.Errorf("磁碟上 doc-3.json 的 Order 預期 1.0, 實際: %f", diskDoc3.Order)
	}

	// 邊界防禦：ReorderDocs 傳入不存在的幽靈 parentFolderId 應回傳 400
	ghostReorderBody, _ := json.Marshal(map[string]interface{}{
		"parentFolderId": "folder-ghost-phantom-404",
		"orderedDocIds":  []string{"doc-1"},
	})
	reqGhostReorder := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/reorder", bytes.NewReader(ghostReorderBody))
	reqGhostReorder.Header.Set("Content-Type", "application/json")
	wGhostReorder := httptest.NewRecorder()
	router.ServeHTTP(wGhostReorder, reqGhostReorder)
	if wGhostReorder.Code != http.StatusBadRequest {
		t.Errorf("幽靈 parentFolderId 應回傳 400, 實際為: %d", wGhostReorder.Code)
	}
}

// 測試 3: 垃圾桶軟刪除完整生命週期 (DeleteDoc -> GetMeta -> GetTrash -> RestoreDoc -> PurgeTrashDoc)
func TestM1_TrashLifecycle(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-trash"
	docID := "doc-trash-lifecycle"

	// 1. 建立文檔
	doc := model.Document{
		ID:         docID,
		Title:      "即將被刪除的筆記",
		CoverImage: "https://images.unsplash.com/cover-1",
		Icon:       "📝",
		PageStyle: model.PageStyleConfig{
			FullWidth:  true,
			FontFamily: "serif",
			Theme:      "dark",
		},
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "這是一篇測試軟刪除的文件"},
		},
	}
	body, _ := json.Marshal(doc)
	reqSave := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	wSave := httptest.NewRecorder()
	router.ServeHTTP(wSave, reqSave)
	if wSave.Code != http.StatusOK {
		t.Fatalf("建立文檔失敗: %d", wSave.Code)
	}

	// 2. 執行軟刪除 (DELETE /docs/{id})
	reqDel := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil)
	wDel := httptest.NewRecorder()
	router.ServeHTTP(wDel, reqDel)
	if wDel.Code != http.StatusOK {
		t.Fatalf("軟刪除回傳非 200: %d", wDel.Code)
	}

	// 驗收 A：實體 JSON 檔案必須依舊保留於磁碟上（軟刪除不破壞本地原始資料）
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	if !storage.FileExists(docPath) {
		t.Fatalf("軟刪除缺陷：文檔實體檔案被過早刪除！路徑: %s", docPath)
	}

	var diskDoc model.Document
	_ = storage.ReadJSON(docPath, &diskDoc)
	if diskDoc.DeletedAt == 0 {
		t.Fatalf("軟刪除缺陷：文檔實體中的 DeletedAt 未設定時間戳記")
	}

	// 驗收 B：常規目錄樹 (GET /meta) 必須排除已軟刪除的文件
	reqMeta := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/meta", nil)
	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, reqMeta)
	var metaRes struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMeta.Body.Bytes(), &metaRes)
	if _, exists := metaRes.Data.DocMeta[docID]; exists {
		t.Errorf("常規目錄樹 GET /meta 洩漏了已被軟刪除的文件: %s", docID)
	}

	// 驗收 C：垃圾桶列表 (GET /trash) 必須包含此文件
	reqTrash := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/trash", nil)
	wTrash := httptest.NewRecorder()
	router.ServeHTTP(wTrash, reqTrash)
	if wTrash.Code != http.StatusOK {
		t.Fatalf("GET /trash 失敗: %d", wTrash.Code)
	}

	var trashRes struct {
		Code int `json:"code"`
		Data struct {
			Docs    []model.DocSummary `json:"docs"`
			Folders []model.Folder     `json:"folders"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wTrash.Body.Bytes(), &trashRes)
	foundInTrash := false
	for _, d := range trashRes.Data.Docs {
		if d.ID == docID {
			foundInTrash = true
			if d.DeletedAt == 0 {
				t.Errorf("垃圾桶中的文檔 DeletedAt 應大於 0")
			}
			break
		}
	}
	if !foundInTrash {
		t.Fatalf("GET /trash 未能列出已軟刪除的文檔: %s", docID)
	}

	// 3. 還原文檔 (POST /docs/{id}/restore)
	reqRestore := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/restore", nil)
	wRestore := httptest.NewRecorder()
	router.ServeHTTP(wRestore, reqRestore)
	if wRestore.Code != http.StatusOK {
		t.Fatalf("POST /restore 失敗: %d %s", wRestore.Code, wRestore.Body.String())
	}

	// 驗收 D：還原後常規目錄樹 (GET /meta) 必須重新出現此文檔
	wMetaAfterRestore := httptest.NewRecorder()
	router.ServeHTTP(wMetaAfterRestore, reqMeta)
	var metaAfterRestore struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMetaAfterRestore.Body.Bytes(), &metaAfterRestore)
	if summary, ok := metaAfterRestore.Data.DocMeta[docID]; !ok || summary.DeletedAt != 0 {
		t.Fatalf("文檔還原後未正確回到常規目錄樹中: %+v", summary)
	}

	// 驗收 E：還原後垃圾桶列表 (GET /trash) 不得再包含此文檔
	wTrashAfterRestore := httptest.NewRecorder()
	router.ServeHTTP(wTrashAfterRestore, reqTrash)
	var trashAfterRestore struct {
		Code int `json:"code"`
		Data struct {
			Docs []model.DocSummary `json:"docs"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wTrashAfterRestore.Body.Bytes(), &trashAfterRestore)
	for _, d := range trashAfterRestore.Data.Docs {
		if d.ID == docID {
			t.Errorf("還原後文檔仍然殘留在垃圾桶列表中: %s", docID)
		}
	}

	// 4. 再次刪除，並測試永久清除 (DELETE /trash/{id})
	wDel2 := httptest.NewRecorder()
	router.ServeHTTP(wDel2, reqDel)
	if wDel2.Code != http.StatusOK {
		t.Fatalf("再次軟刪除失敗: %d", wDel2.Code)
	}

	reqPurge := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/trash/"+docID, nil)
	wPurge := httptest.NewRecorder()
	router.ServeHTTP(wPurge, reqPurge)
	if wPurge.Code != http.StatusOK {
		t.Fatalf("永久清除 DELETE /trash/{id} 失敗: %d %s", wPurge.Code, wPurge.Body.String())
	}

	// 驗收 F：磁碟檔案與 meta 均被徹底刪除
	if storage.FileExists(docPath) {
		t.Errorf("永久清除後，磁碟檔案仍然存在: %s", docPath)
	}
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var diskMeta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &diskMeta)
	if _, exists := diskMeta.DocMeta[docID]; exists {
		t.Errorf("永久清除後，meta.json 中仍然殘留該文檔")
	}
}

// 測試 4: 全文搜尋 API (GET /search?q={query}) 涵蓋 Title, Tags, Content 與垃圾桶排除
func TestM1_SearchAPI(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-search"

	// 1. 建立標題命中的文檔
	doc1 := model.Document{
		ID:    "doc-search-title",
		Title: "極速架構設計指南",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "介紹一般架構"},
		},
	}
	b1, _ := json.Marshal(doc1)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-search-title", bytes.NewReader(b1)))

	// 2. 建立標籤命中的文檔
	doc2 := model.Document{
		ID:    "doc-search-tag",
		Title: "日誌分析手冊",
		Tags:  []string{"#devops", "#monitoring"},
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "日常日誌採集"},
		},
	}
	b2, _ := json.Marshal(doc2)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-search-tag", bytes.NewReader(b2)))

	// 3. 建立區塊內容全文命中的文檔
	doc3 := model.Document{
		ID:    "doc-search-content",
		Title: "量子物理筆記",
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "量子纏結簡介"},
			{ID: "b2", Type: "paragraph", Content: "愛因斯坦稱量子糾纏為鬼魅般的超距作用（spooky action at a distance）。"},
		},
	}
	b3, _ := json.Marshal(doc3)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-search-content", bytes.NewReader(b3)))

	// 4. 建立一篇軟刪除文檔（含有相同關鍵字），驗收搜尋時是否正確排除垃圾桶文檔
	docTrash := model.Document{
		ID:    "doc-search-trashed",
		Title: "已被刪除的極速報告",
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "垃圾桶內容"},
		},
	}
	bTrash, _ := json.Marshal(docTrash)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-search-trashed", bytes.NewReader(bTrash)))
	// 執行軟刪除
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/doc-search-trashed", nil))

	// 測試 A：搜尋標題「極速」
	reqSearchA := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=極速", nil)
	wA := httptest.NewRecorder()
	router.ServeHTTP(wA, reqSearchA)
	if wA.Code != http.StatusOK {
		t.Fatalf("搜尋 A 失敗: %d", wA.Code)
	}
	var resA struct {
		Code int `json:"code"`
		Data struct {
			Results []SearchResultItem `json:"results"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wA.Body.Bytes(), &resA)

	if len(resA.Data.Results) != 1 || resA.Data.Results[0].DocID != "doc-search-title" {
		t.Errorf("搜尋標題「極速」預期只有 1 筆活躍文檔，實際結果: %+v", resA.Data.Results)
	}
	if resA.Data.Results[0].MatchType != "title" {
		t.Errorf("預期 matchType 為 title，實際: %s", resA.Data.Results[0].MatchType)
	}

	// 測試 B：搜尋標籤「devops」
	reqSearchB := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=devops", nil)
	wB := httptest.NewRecorder()
	router.ServeHTTP(wB, reqSearchB)
	var resB struct {
		Code int `json:"code"`
		Data struct {
			Results []SearchResultItem `json:"results"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wB.Body.Bytes(), &resB)
	if len(resB.Data.Results) != 1 || resB.Data.Results[0].DocID != "doc-search-tag" || resB.Data.Results[0].MatchType != "tag" {
		t.Errorf("搜尋標籤「devops」不符預期: %+v", resB.Data.Results)
	}

	// 測試 C：搜尋內文「超距作用」
	reqSearchC := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=超距作用", nil)
	wC := httptest.NewRecorder()
	router.ServeHTTP(wC, reqSearchC)
	var resC struct {
		Code int `json:"code"`
		Data struct {
			Results []SearchResultItem `json:"results"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wC.Body.Bytes(), &resC)
	if len(resC.Data.Results) != 1 || resC.Data.Results[0].DocID != "doc-search-content" || resC.Data.Results[0].MatchType != "content" {
		t.Errorf("搜尋內文「超距作用」不符預期: %+v", resC.Data.Results)
	}

	// 測試 D：空搜尋關鍵字應回傳空陣列
	reqSearchEmpty := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/search?q=", nil)
	wEmpty := httptest.NewRecorder()
	router.ServeHTTP(wEmpty, reqSearchEmpty)
	var resEmpty struct {
		Code int `json:"code"`
		Data struct {
			Results []SearchResultItem `json:"results"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wEmpty.Body.Bytes(), &resEmpty)
	if len(resEmpty.Data.Results) != 0 {
		t.Errorf("空關鍵字搜尋應回傳空列表，實際長度: %d", len(resEmpty.Data.Results))
	}
}

// 測試 5: 標籤聚合 API (GET /tags) 頻率統計與排序
func TestM1_TagsAggregation(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-tags"

	// 建立 3 篇帶有不同標籤的文檔
	// 文檔 1: #design, #react
	d1 := model.Document{
		ID:    "doc-1",
		Title: "設計系統",
		Tags:  []string{"#design", "#react"},
	}
	b1, _ := json.Marshal(d1)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-1", bytes.NewReader(b1)))

	// 文檔 2: #design, #architecture
	d2 := model.Document{
		ID:    "doc-2",
		Title: "架構藍圖",
		Tags:  []string{"#design", "#architecture"},
	}
	b2, _ := json.Marshal(d2)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-2", bytes.NewReader(b2)))

	// 文檔 3: #design (軟刪除) -> 不應計入統計
	d3 := model.Document{
		ID:    "doc-3",
		Title: "作廢設計",
		Tags:  []string{"#design", "#draft"},
	}
	b3, _ := json.Marshal(d3)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/doc-3", bytes.NewReader(b3)))
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/doc-3", nil))

	// 請求 GET /tags
	reqTags := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/tags", nil)
	wTags := httptest.NewRecorder()
	router.ServeHTTP(wTags, reqTags)

	if wTags.Code != http.StatusOK {
		t.Fatalf("GET /tags 失敗: %d", wTags.Code)
	}

	var tagsRes struct {
		Code int `json:"code"`
		Data struct {
			Tags []TagItem `json:"tags"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wTags.Body.Bytes(), &tagsRes)

	// #design 出現 2 次（排除 doc-3），排在首位
	if len(tagsRes.Data.Tags) == 0 {
		t.Fatalf("標籤聚合清單為空")
	}
	if tagsRes.Data.Tags[0].Name != "design" || tagsRes.Data.Tags[0].Count != 2 {
		t.Errorf("第一名標籤應為 design (出現 2 次), 實際為: %+v", tagsRes.Data.Tags[0])
	}
	if len(tagsRes.Data.Tags[0].DocIDs) != 2 {
		t.Errorf("design 關聯文檔數應為 2，實際: %d", len(tagsRes.Data.Tags[0].DocIDs))
	}
}

// 測試 6: 文件匯出 API (GET /docs/{id}/export?format=markdown|zip)
func TestM1_ExportDoc(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-export"
	docID := "doc-export-demo"

	doc := model.Document{
		ID:         docID,
		Title:      "Nraft 完整區塊展示",
		CoverImage: "https://example.com/banner.jpg",
		Icon:       "✨",
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "第一章：緒論", Meta: map[string]interface{}{"level": 2.0}},
			{ID: "b2", Type: "paragraph", Content: "這是一段說明文字。"},
			{ID: "b3", Type: "todo", Content: "完成單元測試", Meta: map[string]interface{}{"checked": true}},
			{ID: "b4", Type: "todo", Content: "發布正式版", Meta: map[string]interface{}{"checked": false}},
			{ID: "b5", Type: "code", Content: "fmt.Println(\"Hello World\")", Meta: map[string]interface{}{"language": "go"}},
			{ID: "b6", Type: "quote", Content: "簡約是極致的細膩。"},
			{ID: "b7", Type: "divider"},
			{ID: "b8", Type: "callout", Content: "這是一個重要提示！"},
			{ID: "b9", Type: "card", Content: "子頁面卡片", Meta: map[string]interface{}{"subDocId": "sub-123"}},
		},
	}
	b, _ := json.Marshal(doc)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(b)))

	// 1. 測試匯出 Markdown (format=markdown)
	reqMD := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/export?format=markdown", nil)
	wMD := httptest.NewRecorder()
	router.ServeHTTP(wMD, reqMD)

	if wMD.Code != http.StatusOK {
		t.Fatalf("匯出 Markdown 失敗: %d", wMD.Code)
	}
	if ct := wMD.Header().Get("Content-Type"); ct != "text/markdown; charset=utf-8" {
		t.Errorf("Markdown Content-Type 不符: %s", ct)
	}
	mdBody := wMD.Body.String()
	if !bytes.Contains([]byte(mdBody), []byte("## 第一章：緒論")) {
		t.Errorf("Markdown 未包含預期標題: %s", mdBody)
	}
	if !bytes.Contains([]byte(mdBody), []byte("- [x] 完成單元測試")) {
		t.Errorf("Markdown 未正確轉換已勾選 Todo: %s", mdBody)
	}
	if !bytes.Contains([]byte(mdBody), []byte("- [ ] 發布正式版")) {
		t.Errorf("Markdown 未正確轉換未勾選 Todo: %s", mdBody)
	}
	if !bytes.Contains([]byte(mdBody), []byte("```go")) {
		t.Errorf("Markdown 未正確轉換程式碼區塊: %s", mdBody)
	}
	if !bytes.Contains([]byte(mdBody), []byte("> 💡 這是一個重要提示！")) {
		t.Errorf("Markdown 未正確轉換 Callout: %s", mdBody)
	}

	// 2. 測試匯出 ZIP 封裝包 (format=zip)
	reqZIP := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/export?format=zip", nil)
	wZIP := httptest.NewRecorder()
	router.ServeHTTP(wZIP, reqZIP)

	if wZIP.Code != http.StatusOK {
		t.Fatalf("匯出 ZIP 失敗: %d", wZIP.Code)
	}
	if ct := wZIP.Header().Get("Content-Type"); ct != "application/zip" {
		t.Errorf("ZIP Content-Type 不符: %s", ct)
	}

	// 驗證 ZIP 檔案結構
	zipBytes := wZIP.Body.Bytes()
	zipReader, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatalf("ZIP 格式解析失敗: %v", err)
	}

	foundMDFile := false
	foundMetaFile := false
	for _, file := range zipReader.File {
		if strings.HasSuffix(file.Name, ".md") {
			foundMDFile = true
			rc, _ := file.Open()
			buf, _ := io.ReadAll(rc)
			rc.Close()
			if !bytes.Contains(buf, []byte("Nraft 完整區塊展示")) {
				t.Errorf("ZIP 中的 Markdown 內容不符")
			}
		}
		if file.Name == "meta.json" {
			foundMetaFile = true
		}
	}

	if !foundMDFile {
		t.Errorf("ZIP 封裝包中未找到 .md 檔案")
	}
	if !foundMetaFile {
		t.Errorf("ZIP 封裝包中未找到 meta.json 元資料檔")
	}

	// 3. 邊界測試：文檔不存在應回傳 404
	reqNonExist := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/non-exist-doc/export", nil)
	wNonExist := httptest.NewRecorder()
	router.ServeHTTP(wNonExist, reqNonExist)
	if wNonExist.Code != http.StatusNotFound {
		t.Errorf("匯出不存在文檔應回傳 404, 實際為: %d", wNonExist.Code)
	}
}

// 測試 7: CoverImage, Icon 與 PageStyle 頂層元資料存取與 DocSummary 同步
func TestM1_CoverIconAndPageStyle(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-style"
	docID := "doc-styled-nraft"

	doc := model.Document{
		ID:         docID,
		Title:      "Nraft 旗艦視覺文檔",
		CoverImage: "https://images.nraft.do/covers/minimal-mountains.jpg",
		Icon:       "🏔️",
		PageStyle: model.PageStyleConfig{
			FullWidth:  true,
			FontFamily: "sans",
			Theme:      "light",
		},
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "段落內文"},
		},
	}

	body, _ := json.Marshal(doc)
	reqSave := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	wSave := httptest.NewRecorder()
	router.ServeHTTP(wSave, reqSave)
	if wSave.Code != http.StatusOK {
		t.Fatalf("儲存文檔失敗: %d", wSave.Code)
	}

	// 1. 檢查 GET /docs/{id} 完整獲取 CoverImage, Icon, PageStyle
	reqGet := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil)
	wGet := httptest.NewRecorder()
	router.ServeHTTP(wGet, reqGet)
	if wGet.Code != http.StatusOK {
		t.Fatalf("讀取文檔失敗: %d", wGet.Code)
	}

	var getRes struct {
		Code int `json:"code"`
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wGet.Body.Bytes(), &getRes)
	gotDoc := getRes.Data.Document

	if gotDoc.CoverImage != "https://images.nraft.do/covers/minimal-mountains.jpg" {
		t.Errorf("CoverImage 不符: %s", gotDoc.CoverImage)
	}
	if gotDoc.Icon != "🏔️" {
		t.Errorf("Icon 不符: %s", gotDoc.Icon)
	}
	if !gotDoc.PageStyle.FullWidth || gotDoc.PageStyle.FontFamily != "sans" {
		t.Errorf("PageStyle 不符: %+v", gotDoc.PageStyle)
	}

	// 2. 檢查 GET /meta 摘要 (DocSummary) 亦完整同步 CoverImage, Icon, PageStyle
	reqMeta := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/meta", nil)
	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, reqMeta)

	var metaRes struct {
		Code int                `json:"code"`
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMeta.Body.Bytes(), &metaRes)
	summary := metaRes.Data.DocMeta[docID]

	if summary.CoverImage != gotDoc.CoverImage || summary.Icon != gotDoc.Icon || summary.PageStyle.FullWidth != gotDoc.PageStyle.FullWidth {
		t.Errorf("DocSummary 未正確同步頂層樣式屬性: %+v", summary)
	}
}

// 測試 8: 還原原所屬資料夾已被刪除的垃圾桶文檔時，自動歸位至未分類 ("")，且完整保留前端文檔樣式屬性 (docCardBg, docBg, docFont, fullWidth 等)
func TestM1_RestoreOrphanedFolderDocAndExtendedDocStyles(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-test-orphan-restore"

	// 1. 建立資料夾 folder-temp
	folderBody, _ := json.Marshal(map[string]interface{}{
		"name": "臨時專案資料夾",
	})
	reqFolder := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(folderBody))
	wFolder := httptest.NewRecorder()
	router.ServeHTTP(wFolder, reqFolder)
	var folderRes struct {
		Code int          `json:"code"`
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wFolder.Body.Bytes(), &folderRes)
	folderID := folderRes.Data.ID
	if folderID == "" {
		t.Fatalf("建立資料夾失敗")
	}

	// 2. 在該資料夾下建立帶有前端樣式欄位 (docCardBg, docBg, docFont, fullWidth, coverUrl) 的文檔
	docID := "doc-in-temp-folder"
	docPayload := map[string]interface{}{
		"id":           docID,
		"folderId":     folderID,
		"title":        "含自訂樣式與待還原測試筆記",
		"coverUrl":     "https://images.unsplash.com/photo-1",
		"docBg":        "#faf8f5",
		"docCardBg":    "#f0fdf4",
		"docTextColor": "#1e293b",
		"docFont":      "Serif",
		"dividerStyle": "wave",
		"themePreset":  "Editorial",
		"fullWidth":    true,
		"blocks": []map[string]interface{}{
			{"id": "b1", "type": "paragraph", "content": "測試樣式持久化"},
		},
	}
	docBytes, _ := json.Marshal(docPayload)
	wSave := httptest.NewRecorder()
	router.ServeHTTP(wSave, httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(docBytes)))
	if wSave.Code != http.StatusOK {
		t.Fatalf("儲存文檔失敗: %d", wSave.Code)
	}

	// 3. 軟刪除該文檔，接著刪除原所屬資料夾 folder-temp
	wDelDoc := httptest.NewRecorder()
	router.ServeHTTP(wDelDoc, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil))
	if wDelDoc.Code != http.StatusOK {
		t.Fatalf("軟刪除文檔失敗: %d", wDelDoc.Code)
	}

	wDelFolder := httptest.NewRecorder()
	router.ServeHTTP(wDelFolder, httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/folders/"+folderID, nil))
	if wDelFolder.Code != http.StatusOK {
		t.Fatalf("刪除資料夾失敗: %d", wDelFolder.Code)
	}

	// 4. 還原該文檔 (POST /docs/{id}/restore)，驗證其 folderId 已自動歸位為 ""
	wRestore := httptest.NewRecorder()
	router.ServeHTTP(wRestore, httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/restore", nil))
	if wRestore.Code != http.StatusOK {
		t.Fatalf("還原文檔失敗: %d", wRestore.Code)
	}

	// 5. 讀取 GET /docs/{id} 與 GET /meta 驗證 folderId == "" 且所有樣式欄位完整保留
	wGet := httptest.NewRecorder()
	router.ServeHTTP(wGet, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil))
	var getRes struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wGet.Body.Bytes(), &getRes)
	gotDoc := getRes.Data.Document

	if gotDoc.FolderID != "" {
		t.Errorf("原資料夾已刪除，還原後文檔 FolderID 應重設為空字串，實際為: %q", gotDoc.FolderID)
	}
	if gotDoc.DocCardBg != "#f0fdf4" || gotDoc.DocBg != "#faf8f5" || gotDoc.DocFont != "Serif" || !gotDoc.FullWidth {
		t.Errorf("文檔樣式欄位未正確持久化: %+v", gotDoc)
	}
	if gotDoc.CoverImage != "https://images.unsplash.com/photo-1" || !gotDoc.PageStyle.FullWidth || gotDoc.PageStyle.FontFamily != "Serif" {
		t.Errorf("CoverImage / PageStyle 未自動雙向同步: %+v", gotDoc)
	}

	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/meta", nil))
	var metaRes struct {
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMeta.Body.Bytes(), &metaRes)
	sum := metaRes.Data.DocMeta[docID]
	if sum.FolderID != "" || sum.DocCardBg != "#f0fdf4" {
		t.Errorf("meta.DocMeta[docID] 未正確同步 FolderID 或 DocCardBg: %+v", sum)
	}
}
