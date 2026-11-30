package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

func setupFolderPersistenceTestEnv(t *testing.T) (*chi.Mux, string, *MockS3ClientExtended, *publish.R2Publisher, string, string) {
	t.Helper()
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)

	authHandler := &AuthHandler{DataDir: tempDir, R2Publisher: publisher}
	docHandler := &DocHandler{DataDir: tempDir, R2Publisher: publisher}
	wsHandler := &WorkspaceHandler{DataDir: tempDir, R2Publisher: publisher}
	syncHandler := &SyncHandler{DataDir: tempDir, DocHandler: docHandler, R2Publisher: publisher}
	publishHandler := &PublishHandler{DataDir: tempDir, R2Publisher: publisher}
	graphHandler := &GraphHandler{DataDir: tempDir}

	r := chi.NewRouter()
	r.Post("/api/v1/auth/sso", authHandler.SSOLogin)
	r.Group(func(protected chi.Router) {
		protected.Use(auth.AuthMiddleware)
		protected.Route("/api/v1/workspaces/{ws}", func(ws chi.Router) {
			ws.Use(WorkspaceAccessMiddleware(tempDir))
			ws.Get("/meta", docHandler.GetMeta)
			ws.Put("/settings", syncHandler.UpdateSettings)
			ws.Post("/invite", wsHandler.InviteMember)
			ws.Post("/folders", docHandler.CreateFolder)
			ws.Delete("/folders/{id}", docHandler.DeleteFolder)
			ws.Get("/docs/{id}", docHandler.GetDoc)
			ws.Put("/docs/{id}", docHandler.SaveDoc)
			ws.Post("/docs/{id}/move", docHandler.MoveDoc)
			ws.Post("/docs/reorder", docHandler.ReorderDocs)
			ws.Post("/docs/{id}/publish", publishHandler.PublishDoc)
			ws.Post("/docs/{id}/unpublish", publishHandler.Unpublish)
			ws.Post("/sync/conflict-check", syncHandler.SyncDocWithConflictCheck)
			ws.Get("/graph", graphHandler.GetGraph)
		})
	})

	// 建立測試用戶 Rebecca
	ssoBody, _ := json.Marshal(map[string]string{
		"provider":    "google",
		"email":       "rebecca@example.com",
		"displayName": "Rebecca",
	})
	recAuth := httptest.NewRecorder()
	r.ServeHTTP(recAuth, httptest.NewRequest("POST", "/api/v1/auth/sso", bytes.NewReader(ssoBody)))
	if recAuth.Code != http.StatusOK {
		t.Fatalf("SSO 登入失敗: %d (%s)", recAuth.Code, recAuth.Body.String())
	}
	var authRes struct {
		Data struct {
			Token       string `json:"token"`
			WorkspaceID string `json:"workspaceId"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recAuth.Body.Bytes(), &authRes)

	return r, tempDir, mockS3, publisher, authRes.Data.Token, authRes.Data.WorkspaceID
}

func TestFolderPersistence_MoveThenSaveWithStaleEmptyFolderID(t *testing.T) {
	r, tempDir, mockS3, _, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	// 1. 建立資料夾「NativePay」
	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	if recFolder.Code != http.StatusOK {
		t.Fatalf("建立資料夾失敗: %d", recFolder.Code)
	}
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	// 2. 在未分類建立文件 doc-da30639b
	docID := "doc-da30639b"
	initDoc := model.Document{
		ID:       docID,
		Title:    "後台導入AI",
		FolderID: "",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "初版內容"}},
	}
	initBytes, _ := json.Marshal(initDoc)
	reqCreate := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(initBytes))
	reqCreate.Header.Set("Authorization", "Bearer "+tok)
	recCreate := httptest.NewRecorder()
	r.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusOK {
		t.Fatalf("建立文件失敗: %d", recCreate.Code)
	}

	// 同時模擬歷史 R2 /folders/root/docs/ 殘留
	oldRootKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/root/docs/%s.json", wsID, docID)
	oldFolderRootKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, docID)
	newFolderKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, docID)

	mockS3.Lock()
	mockS3.Uploaded[oldRootKey] = initBytes
	_, hasFolderRootBefore := mockS3.Uploaded[oldFolderRootKey]
	mockS3.Unlock()
	if !hasFolderRootBefore {
		t.Fatalf("預期建立未分類文件後 R2 存在 %s", oldFolderRootKey)
	}

	// 3. 透過 MoveDoc 移入 NativePay
	moveBody, _ := json.Marshal(map[string]string{
		"targetWorkspaceId": wsID,
		"targetFolderId":    nativePayID,
	})
	reqMove := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s/move", wsID, docID), bytes.NewReader(moveBody))
	reqMove.Header.Set("Authorization", "Bearer "+tok)
	recMove := httptest.NewRecorder()
	r.ServeHTTP(recMove, reqMove)
	if recMove.Code != http.StatusOK {
		t.Fatalf("MoveDoc 失敗: %d (%s)", recMove.Code, recMove.Body.String())
	}

	// 驗證 R2 新路徑已寫入，且 folder-root 與 root 舊副本均已刪除
	mockS3.Lock()
	_, hasNewKey := mockS3.Uploaded[newFolderKey]
	_, stillHasFolderRoot := mockS3.Uploaded[oldFolderRootKey]
	_, stillHasRoot := mockS3.Uploaded[oldRootKey]
	mockS3.Unlock()
	if !hasNewKey {
		t.Fatalf("MoveDoc 後預期 R2 存在新路徑 %s", newFolderKey)
	}
	if stillHasFolderRoot || stillHasRoot {
		t.Fatalf("MoveDoc 搬離未分類後仍殘留 R2 舊物件: folder-root=%v root=%v", stillHasFolderRoot, stillHasRoot)
	}

	// 驗證 graph.json 節點 FolderID 已同步更新
	var graph model.GraphData
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "graph.json"), &graph); err != nil {
		t.Fatalf("讀取 graph.json 失敗: %v", err)
	}
	foundNode := false
	for _, n := range graph.Nodes {
		if n.ID == docID {
			foundNode = true
			if n.FolderID != nativePayID {
				t.Fatalf("MoveDoc 後 graph.json 節點 FolderID 預期 %s，實際 %s", nativePayID, n.FolderID)
			}
		}
	}
	if !foundNode {
		t.Fatalf("graph.json 中未找到移動後的節點 %s", docID)
	}

	// 4. 模擬過期分頁／舊快取帶著空 folderId: "" 呼叫 SaveDoc 編輯內文 -> 必須保留 NativePay 資料夾歸屬！
	staleEdit := model.Document{
		ID:       docID,
		Title:    "後台導入AI（已編輯）",
		FolderID: "",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "過期分頁編輯的新內容"}},
	}
	staleBytes, _ := json.Marshal(staleEdit)
	reqSave := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(staleBytes))
	reqSave.Header.Set("Authorization", "Bearer "+tok)
	recSave := httptest.NewRecorder()
	r.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d (%s)", recSave.Code, recSave.Body.String())
	}

	var saveRes struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(recSave.Body.Bytes(), &saveRes)
	if saveRes.Data.FolderID != nativePayID {
		t.Fatalf("SaveDoc 不得讓過期請求清空既有 FolderID！預期 %s，實際 %q", nativePayID, saveRes.Data.FolderID)
	}
	if saveRes.Data.Title != "後台導入AI（已編輯）" {
		t.Fatalf("SaveDoc 內文與標題仍應正常更新，實際標題: %s", saveRes.Data.Title)
	}

	// 確認磁碟、meta.json 與 R2 全都在 NativePay，未出現 folder-root 副本
	var diskDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json"), &diskDoc)
	if diskDoc.FolderID != nativePayID {
		t.Fatalf("磁碟 doc.FolderID 被改寫: %q", diskDoc.FolderID)
	}
	var diskMeta model.WorkspaceMeta
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), &diskMeta)
	if diskMeta.DocMeta[docID].FolderID != nativePayID {
		t.Fatalf("meta.DocMeta[%s].FolderID 被改寫: %q", docID, diskMeta.DocMeta[docID].FolderID)
	}
	mockS3.Lock()
	_, resurrectedFolderRoot := mockS3.Uploaded[oldFolderRootKey]
	_, existsInNativePay := mockS3.Uploaded[newFolderKey]
	mockS3.Unlock()
	if resurrectedFolderRoot || !existsInNativePay {
		t.Fatalf("SaveDoc 後 R2 狀態異常: resurrectedFolderRoot=%v existsInNativePay=%v", resurrectedFolderRoot, existsInNativePay)
	}

	// 5. 驗證 MoveDoc 傳入不存在的 targetFolderId 必須回傳 400
	badMoveBody, _ := json.Marshal(map[string]string{
		"targetWorkspaceId": wsID,
		"targetFolderId":    "folder-nonexistent-999",
	})
	reqBadMove := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s/move", wsID, docID), bytes.NewReader(badMoveBody))
	reqBadMove.Header.Set("Authorization", "Bearer "+tok)
	recBadMove := httptest.NewRecorder()
	r.ServeHTTP(recBadMove, reqBadMove)
	if recBadMove.Code != http.StatusBadRequest {
		t.Fatalf("MoveDoc 傳入不存在資料夾預期 400，實際 %d", recBadMove.Code)
	}
}

func TestFolderPersistence_GetDocAndSaveDocRepairSplitBrainAndCleanR2Root(t *testing.T) {
	r, tempDir, mockS3, _, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	// 建立目標資料夾
	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	// 手動構造 Split-Brain：磁碟 doc.json 的 folderId=""，但 meta.json 的 folderId=nativePayID
	docID := "doc-split-brain"
	splitDoc := model.Document{
		ID:          docID,
		WorkspaceID: wsID,
		FolderID:    "",
		Title:       "分裂腦測試文檔",
		OwnerEmail:  "rebecca@example.com",
		Blocks:      []model.Block{{ID: "b1", Type: "paragraph", Content: "內容"}},
		UpdatedAt:   time.Now().UnixMilli(),
	}
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json"), splitDoc)

	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	meta.DocMeta[docID] = model.DocSummary{
		ID:         docID,
		FolderID:   nativePayID,
		Title:      splitDoc.Title,
		OwnerEmail: "rebecca@example.com",
		UpdatedAt:  splitDoc.UpdatedAt,
	}
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// R2 殘留 folder-root 舊副本
	staleKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, docID)
	goodKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, docID)
	rawDoc, _ := json.Marshal(splitDoc)
	mockS3.Lock()
	mockS3.Uploaded[staleKey] = rawDoc
	mockS3.Unlock()

	// 1. GetDoc 必須防禦性對齊回傳 nativePayID
	reqGet := httptest.NewRequest("GET", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), nil)
	reqGet.Header.Set("Authorization", "Bearer "+tok)
	recGet := httptest.NewRecorder()
	r.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("GetDoc 失敗: %d", recGet.Code)
	}
	var getRes struct {
		Data struct {
			Document model.Document `json:"document"`
		} `json:"data"`
	}
	_ = json.Unmarshal(recGet.Body.Bytes(), &getRes)
	if getRes.Data.Document.FolderID != nativePayID {
		t.Fatalf("GetDoc 應防禦性對齊 FolderID 為 %s，實際 %q", nativePayID, getRes.Data.Document.FolderID)
	}

	// 2. SaveDoc 應修復 doc.json、寫入新 R2 路徑，且因移除 oldFolderID != "" 限制，清除 folder-root 舊物件
	reqSave := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(rawDoc))
	reqSave.Header.Set("Authorization", "Bearer "+tok)
	recSave := httptest.NewRecorder()
	r.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d", recSave.Code)
	}

	mockS3.Lock()
	_, hasGood := mockS3.Uploaded[goodKey]
	_, hasStale := mockS3.Uploaded[staleKey]
	mockS3.Unlock()
	if !hasGood {
		t.Fatalf("SaveDoc 後 R2 應存在正確路徑 %s", goodKey)
	}
	if hasStale {
		t.Fatalf("SaveDoc 應清除搬離未分類的 R2 舊物件 %s", staleKey)
	}
}

func TestFolderPersistence_ReorderDocsUncategorizedAndCascadeSubDocs(t *testing.T) {
	r, tempDir, mockS3, _, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	// 建立資料夾
	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	// 在 NativePay 內建立子頁與父文檔
	subID := "doc-sub-1"
	parentID := "doc-parent-1"

	subDoc := model.Document{
		ID:          subID,
		Title:       "子卡片文檔",
		FolderID:    nativePayID,
		ParentDocID: parentID,
		IsSubDoc:    true,
		Blocks:      []model.Block{{ID: "sb1", Type: "paragraph", Content: "子頁內容"}},
	}
	subBytes, _ := json.Marshal(subDoc)
	reqSub := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, subID), bytes.NewReader(subBytes))
	reqSub.Header.Set("Authorization", "Bearer "+tok)
	r.ServeHTTP(httptest.NewRecorder(), reqSub)

	parentDoc := model.Document{
		ID:       parentID,
		Title:    "父文檔",
		FolderID: nativePayID,
		Blocks: []model.Block{
			{ID: "pb1", Type: "card", Content: "子卡片文檔", Meta: map[string]interface{}{"subDocId": subID}},
		},
	}
	parentBytes, _ := json.Marshal(parentDoc)
	reqParent := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, parentID), bytes.NewReader(parentBytes))
	reqParent.Header.Set("Authorization", "Bearer "+tok)
	r.ServeHTTP(httptest.NewRecorder(), reqParent)

	// 1. 不傳 parentFolderId 僅重新排序 -> 不可清空既有 FolderID
	reorderOnlyBody, _ := json.Marshal(map[string]interface{}{
		"orderedDocIds": []string{parentID},
	})
	reqRO := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/reorder", wsID), bytes.NewReader(reorderOnlyBody))
	reqRO.Header.Set("Authorization", "Bearer "+tok)
	recRO := httptest.NewRecorder()
	r.ServeHTTP(recRO, reqRO)
	if recRO.Code != http.StatusOK {
		t.Fatalf("僅排序 ReorderDocs 失敗: %d", recRO.Code)
	}
	var pAfterRO model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", parentID+".json"), &pAfterRO)
	if pAfterRO.FolderID != nativePayID {
		t.Fatalf("未傳 parentFolderId 時不應改動 FolderID，預期 %s，實際 %q", nativePayID, pAfterRO.FolderID)
	}

	// 2. 明確傳入 parentFolderId: "" 移回未分類 -> 級聯更新子頁與同步 R2（刪舊路徑、寫新路徑）
	reorderUncatBody, _ := json.Marshal(map[string]interface{}{
		"parentFolderId": "",
		"orderedDocIds":  []string{parentID},
	})
	reqUncat := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/reorder", wsID), bytes.NewReader(reorderUncatBody))
	reqUncat.Header.Set("Authorization", "Bearer "+tok)
	recUncat := httptest.NewRecorder()
	r.ServeHTTP(recUncat, reqUncat)
	if recUncat.Code != http.StatusOK {
		t.Fatalf("移回未分類 ReorderDocs 失敗: %d (%s)", recUncat.Code, recUncat.Body.String())
	}

	var pAfterUncat, subAfterUncat model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", parentID+".json"), &pAfterUncat)
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", subID+".json"), &subAfterUncat)
	if pAfterUncat.FolderID != "" || subAfterUncat.FolderID != "" {
		t.Fatalf("ReorderDocs 明確傳 \"\" 應將父與子頁皆移回未分類，實際 parent=%q sub=%q", pAfterUncat.FolderID, subAfterUncat.FolderID)
	}

	oldParentKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, parentID)
	newParentKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, parentID)
	oldSubKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, subID)
	newSubKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, subID)

	mockS3.Lock()
	_, oldPExists := mockS3.Uploaded[oldParentKey]
	_, newPExists := mockS3.Uploaded[newParentKey]
	_, oldSExists := mockS3.Uploaded[oldSubKey]
	_, newSExists := mockS3.Uploaded[newSubKey]
	mockS3.Unlock()

	if oldPExists || !newPExists {
		t.Fatalf("父文檔 R2 同步異常: oldExists=%v newExists=%v", oldPExists, newPExists)
	}
	if oldSExists || !newSExists {
		t.Fatalf("子頁 SubDoc R2 級聯同步異常: oldExists=%v newExists=%v", oldSExists, newSExists)
	}
}

func TestFolderPersistence_GlobalLocksAndR2SyncAcrossHandlers(t *testing.T) {
	r, tempDir, mockS3, publisher, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	// 建立目標資料夾與文件
	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	docID := "doc-concurrent-1"
	initDoc := model.Document{
		ID:       docID,
		Title:    "併發測試文件",
		FolderID: nativePayID,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "初版"}},
	}
	initBytes, _ := json.Marshal(initDoc)
	reqInit := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(initBytes))
	reqInit.Header.Set("Authorization", "Bearer "+tok)
	r.ServeHTTP(httptest.NewRecorder(), reqInit)

	// 1. 驗證已取消的 HTTP Request Context 不會中斷 R2 同步寫入
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	editPayload, _ := json.Marshal(model.Document{
		ID:       docID,
		Title:    "取消連線後的存檔",
		FolderID: "", // 嘗試帶空 folderId，也同時測試保留 nativePayID
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "連線中斷仍應同步至 R2"}},
	})
	reqCanceled := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(editPayload)).WithContext(canceledCtx)
	reqCanceled.Header.Set("Authorization", "Bearer "+tok)
	recCanceled := httptest.NewRecorder()
	r.ServeHTTP(recCanceled, reqCanceled)
	if recCanceled.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d", recCanceled.Code)
	}

	r2DocKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, docID)
	mockS3.Lock()
	r2Raw := mockS3.Uploaded[r2DocKey]
	mockS3.Unlock()
	if !bytes.Contains(r2Raw, []byte("連線中斷仍應同步至 R2")) {
		t.Fatalf("請求 Context 已取消時 R2 應改用獨立背景 Context 正常完成同步，但 R2 內容未更新")
	}

	// 2. 驗證 PublishDoc / Unpublish / SyncDocWithConflictCheck 均同步 R2 且保留 FolderID
	pubBody, _ := json.Marshal(map[string]string{"slug": "concurrent-pub-slug"})
	reqPub := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s/publish", wsID, docID), bytes.NewReader(pubBody))
	reqPub.Header.Set("Authorization", "Bearer "+tok)
	recPub := httptest.NewRecorder()
	r.ServeHTTP(recPub, reqPub)
	if recPub.Code != http.StatusOK {
		t.Fatalf("PublishDoc 失敗: %d", recPub.Code)
	}
	mockS3.Lock()
	r2AfterPub := mockS3.Uploaded[r2DocKey]
	mockS3.Unlock()
	if !bytes.Contains(r2AfterPub, []byte("concurrent-pub-slug")) {
		t.Fatalf("PublishDoc 後應同步最新 doc 至 R2")
	}

	// 無衝突同步（帶舊空 folderId）應保留 nativePayID 並同步 R2
	var curDoc model.Document
	_ = storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json"), &curDoc)
	syncReq, _ := json.Marshal(ResolveConflictRequest{
		ClientDoc: model.Document{
			ID:        docID,
			Title:     "離線同步新標題",
			FolderID:  "", // 過期離線快取帶空 folderId
			Blocks:    []model.Block{{ID: "b1", Type: "paragraph", Content: "離線同步新正文"}},
			UpdatedAt: curDoc.UpdatedAt,
		},
		ClientBaseVer: curDoc.UpdatedAt,
	})
	reqSync := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/sync/conflict-check", wsID), bytes.NewReader(syncReq))
	reqSync.Header.Set("Authorization", "Bearer "+tok)
	recSync := httptest.NewRecorder()
	r.ServeHTTP(recSync, reqSync)
	if recSync.Code != http.StatusOK {
		t.Fatalf("SyncDocWithConflictCheck 失敗: %d", recSync.Code)
	}
	mockS3.Lock()
	r2AfterSync := mockS3.Uploaded[r2DocKey]
	mockS3.Unlock()
	if !bytes.Contains(r2AfterSync, []byte("離線同步新正文")) {
		t.Fatalf("SyncDocWithConflictCheck 後應同步最新 doc 至正確 R2 路徑 %s", r2DocKey)
	}

	// 3. 高併發跨 Handler 寫入 meta.json 與 EnsureDataAndR2Isolation（驗證共用全域鎖防死鎖與防覆寫）
	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		for i := 0; i < 8; i++ {
			body, _ := json.Marshal(map[string]string{"name": fmt.Sprintf("併發名稱-%d", i)})
			req := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/settings", wsID), bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+tok)
			r.ServeHTTP(httptest.NewRecorder(), req)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 8; i++ {
			req := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s/unpublish", wsID, docID), nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			r.ServeHTTP(httptest.NewRecorder(), req)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 4; i++ {
			body, _ := json.Marshal(map[string]string{"email": fmt.Sprintf("member%d@example.com", i), "role": "editor"})
			req := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/invite", wsID), bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+tok)
			r.ServeHTTP(httptest.NewRecorder(), req)
		}
	}()
	go func() {
		defer wg.Done()
		EnsureDataAndR2Isolation(tempDir, publisher)
	}()
	wg.Wait()

	var finalMeta model.WorkspaceMeta
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), &finalMeta); err != nil {
		t.Fatalf("併發寫入後 meta.json 損毀: %v", err)
	}
	if finalMeta.DocMeta[docID].FolderID != nativePayID {
		t.Fatalf("併發寫入後文件 FolderID 應仍為 %s，實際 %q", nativePayID, finalMeta.DocMeta[docID].FolderID)
	}
	if len(finalMeta.Members) < 5 {
		t.Fatalf("併發寫入發生 Lost Update：預期至少 5 位成員 (owner + 4 invited)，實際 %d", len(finalMeta.Members))
	}
}

func TestEnsureDataAndR2Isolation_AlignsSplitBrainAndSkipsUnchangedDocs(t *testing.T) {
	r, tempDir, mockS3, publisher, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	// 建立資料夾與文章
	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	docID := "doc-iso-align"
	docPayload, _ := json.Marshal(model.Document{
		ID:       docID,
		Title:    "隔離對齊文檔",
		FolderID: nativePayID,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "正文"}},
	})
	reqCreate := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(docPayload))
	reqCreate.Header.Set("Authorization", "Bearer "+tok)
	r.ServeHTTP(httptest.NewRecorder(), reqCreate)

	// 破壞磁碟 doc.json 的 FolderID 製造 Split-Brain，並在 R2 留下 folder-root 重複副本
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	var brokenDoc model.Document
	_ = storage.ReadJSON(docPath, &brokenDoc)
	brokenDoc.FolderID = ""
	_ = storage.WriteJSONAtomic(docPath, brokenDoc)

	staleKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, docID)
	goodKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, docID)
	brokenBytes, _ := json.Marshal(brokenDoc)
	mockS3.Lock()
	mockS3.Uploaded[staleKey] = brokenBytes
	mockS3.Unlock()

	// 執行 EnsureDataAndR2Isolation：應對齊本地 doc.FolderID、同步正確路徑並清掉 folder-root 舊副本
	EnsureDataAndR2Isolation(tempDir, publisher)

	var fixedDoc model.Document
	_ = storage.ReadJSON(docPath, &fixedDoc)
	if fixedDoc.FolderID != nativePayID {
		t.Fatalf("EnsureDataAndR2Isolation 應將本地 Split-Brain doc.FolderID 修正為 %s，實際 %q", nativePayID, fixedDoc.FolderID)
	}

	mockS3.Lock()
	_, hasGood := mockS3.Uploaded[goodKey]
	_, hasStale := mockS3.Uploaded[staleKey]
	mockS3.Unlock()
	if !hasGood || hasStale {
		t.Fatalf("EnsureDataAndR2Isolation 後 R2 狀態不符預期: hasGood=%v hasStale=%v", hasGood, hasStale)
	}
}

func TestFolderPersistence_SaveDocAndSyncRepairDeletedFolderAndCrossFolderSplitBrain(t *testing.T) {
	r, tempDir, mockS3, _, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	createFolder := func(name string) string {
		body, _ := json.Marshal(map[string]string{"name": name})
		req := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+tok)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		var res struct {
			Data model.Folder `json:"data"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &res)
		return res.Data.ID
	}

	folderA := createFolder("FolderA")
	folderB := createFolder("FolderB")

	// 場景 A：磁碟 doc.json 殘留已刪除資料夾 folder-deleted，但 meta.json 已歸回 ""
	docDeletedFolder := "doc-stale-deleted-folder"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", docDeletedFolder+".json"), model.Document{
		ID:          docDeletedFolder,
		WorkspaceID: wsID,
		FolderID:    "folder-deleted-gone",
		Title:       "舊已刪資料夾文件",
		OwnerEmail:  "rebecca@example.com",
		Blocks:      []model.Block{{ID: "b1", Type: "paragraph", Content: "初版"}},
		UpdatedAt:   1000,
	})
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	meta.DocMeta[docDeletedFolder] = model.DocSummary{
		ID:         docDeletedFolder,
		FolderID:   "",
		Title:      "舊已刪資料夾文件",
		OwnerEmail: "rebecca@example.com",
		UpdatedAt:  1000,
	}

	// 場景 B：跨資料夾 Split-Brain：磁碟 doc.json 指向 folderA，但權威 meta.json 已是 folderB
	docCrossSplit := "doc-cross-folder-split"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", docCrossSplit+".json"), model.Document{
		ID:          docCrossSplit,
		WorkspaceID: wsID,
		FolderID:    folderA,
		Title:       "跨資料夾分裂腦",
		OwnerEmail:  "rebecca@example.com",
		Blocks:      []model.Block{{ID: "b1", Type: "paragraph", Content: "初版"}},
		UpdatedAt:   1000,
	})
	meta.DocMeta[docCrossSplit] = model.DocSummary{
		ID:         docCrossSplit,
		FolderID:   folderB,
		Title:      "跨資料夾分裂腦",
		OwnerEmail: "rebecca@example.com",
		UpdatedAt:  2000,
	}
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// 在 R2 放入舊 folderA 副本
	staleFolderAKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, folderA, docCrossSplit)
	goodFolderBKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, folderB, docCrossSplit)
	mockS3.Lock()
	mockS3.Uploaded[staleFolderAKey] = []byte(`{"id":"doc-cross-folder-split","folderId":"` + folderA + `"}`)
	mockS3.Unlock()

	// 1. 編輯場景 A -> 必須歸回 ""，不可把 meta.json 倒蓋成已刪除的 folder-deleted-gone
	editA, _ := json.Marshal(model.Document{
		ID:       docDeletedFolder,
		Title:    "更新後標題A",
		FolderID: "folder-deleted-gone",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "新內容A"}},
	})
	reqA := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docDeletedFolder), bytes.NewReader(editA))
	reqA.Header.Set("Authorization", "Bearer "+tok)
	recA := httptest.NewRecorder()
	r.ServeHTTP(recA, reqA)
	if recA.Code != http.StatusOK {
		t.Fatalf("SaveDoc 場景 A 失敗: %d", recA.Code)
	}
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta[docDeletedFolder].FolderID != "" {
		t.Fatalf("SaveDoc 不得保留已刪除資料夾 ID，預期 \"\"，實際 %q", meta.DocMeta[docDeletedFolder].FolderID)
	}

	// 2. 編輯場景 B -> 必須以權威 meta.json 的 folderB 為準，且清除 R2 folderA 舊副本
	editB, _ := json.Marshal(model.Document{
		ID:       docCrossSplit,
		Title:    "更新後標題B",
		FolderID: folderA,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "新內容B"}},
	})
	reqB := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docCrossSplit), bytes.NewReader(editB))
	reqB.Header.Set("Authorization", "Bearer "+tok)
	recB := httptest.NewRecorder()
	r.ServeHTTP(recB, reqB)
	if recB.Code != http.StatusOK {
		t.Fatalf("SaveDoc 場景 B 失敗: %d", recB.Code)
	}
	_ = storage.ReadJSON(metaPath, &meta)
	if meta.DocMeta[docCrossSplit].FolderID != folderB {
		t.Fatalf("SaveDoc 應對齊權威 meta.json 的 folderB(%s)，實際 %q", folderB, meta.DocMeta[docCrossSplit].FolderID)
	}
	mockS3.Lock()
	_, hasGoodB := mockS3.Uploaded[goodFolderBKey]
	_, hasStaleA := mockS3.Uploaded[staleFolderAKey]
	mockS3.Unlock()
	if !hasGoodB || hasStaleA {
		t.Fatalf("SaveDoc 修復跨資料夾 Split-Brain 後 R2 狀態異常: hasGoodB=%v hasStaleA=%v", hasGoodB, hasStaleA)
	}

	// 3. 新建文檔傳入非法/虛擬資料夾 ID ("trash") -> 必須降級為 ""，避免隱形孤兒文件
	badNewDoc, _ := json.Marshal(model.Document{
		ID:       "doc-invalid-folder-new",
		Title:    "虛擬資料夾新建測試",
		FolderID: "trash",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "正文"}},
	})
	reqNew := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/doc-invalid-folder-new", wsID), bytes.NewReader(badNewDoc))
	reqNew.Header.Set("Authorization", "Bearer "+tok)
	recNew := httptest.NewRecorder()
	r.ServeHTTP(recNew, reqNew)
	if recNew.Code != http.StatusOK {
		t.Fatalf("新建文檔失敗: %d", recNew.Code)
	}
	var newRes struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(recNew.Body.Bytes(), &newRes)
	if newRes.Data.FolderID != "" {
		t.Fatalf("新建文檔傳入無效資料夾 ID 應自動歸回未分類 \"\"，實際 %q", newRes.Data.FolderID)
	}
}

func TestFolderPersistence_ReorderDocsSkipsUnchangedAndDeduplicates(t *testing.T) {
	r, tempDir, mockS3, _, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	folderID := fRes.Data.ID

	// 建立 4 篇文件，先設定初始順序 1, 2, 3, 4
	docIDs := []string{"doc-ord-1", "doc-ord-2", "doc-ord-3", "doc-ord-4"}
	for idx, id := range docIDs {
		payload, _ := json.Marshal(model.Document{
			ID:       id,
			Title:    fmt.Sprintf("文件 %d", idx+1),
			FolderID: folderID,
			Order:    float64(idx + 1),
			Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "內容"}},
		})
		req := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, id), bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer "+tok)
		r.ServeHTTP(httptest.NewRecorder(), req)
	}

	// 記錄目前 doc-ord-1 與 doc-ord-2 的磁碟 mtime/updatedAt，並清除它們在 mockS3 的紀錄以確認不會被無謂重傳
	key1 := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/doc-ord-1.json", wsID, folderID)
	key2 := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/doc-ord-2.json", wsID, folderID)
	key3 := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/doc-ord-3.json", wsID, folderID)
	key4 := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/doc-ord-4.json", wsID, folderID)
	mockS3.Lock()
	delete(mockS3.Uploaded, key1)
	delete(mockS3.Uploaded, key2)
	delete(mockS3.Uploaded, key3)
	delete(mockS3.Uploaded, key4)
	mockS3.Unlock()

	// 僅對調最後兩篇 (3, 4)，且故意塞入重複 ID doc-ord-1
	reorderBody, _ := json.Marshal(map[string]interface{}{
		"parentFolderId": folderID,
		"orderedDocIds":  []string{"doc-ord-1", "doc-ord-1", "doc-ord-2", "doc-ord-4", "doc-ord-3"},
	})
	reqReorder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/reorder", wsID), bytes.NewReader(reorderBody))
	reqReorder.Header.Set("Authorization", "Bearer "+tok)
	recReorder := httptest.NewRecorder()
	r.ServeHTTP(recReorder, reqReorder)
	if recReorder.Code != http.StatusOK {
		t.Fatalf("ReorderDocs 失敗: %d", recReorder.Code)
	}

	mockS3.Lock()
	_, uploaded1 := mockS3.Uploaded[key1]
	_, uploaded2 := mockS3.Uploaded[key2]
	_, uploaded3 := mockS3.Uploaded[key3]
	_, uploaded4 := mockS3.Uploaded[key4]
	mockS3.Unlock()

	if uploaded1 || uploaded2 {
		t.Fatalf("未變動 Order 與 FolderID 的文件不應被無謂重傳 R2: uploaded1=%v uploaded2=%v", uploaded1, uploaded2)
	}
	if !uploaded3 || !uploaded4 {
		t.Fatalf("Order 實際改變的文件應同步至 R2: uploaded3=%v uploaded4=%v", uploaded3, uploaded4)
	}
}

func TestCleanupUnauthorizedR2ObjectsWithLock_ConcurrentMoveDocSafety(t *testing.T) {
	r, tempDir, mockS3, publisher, tok, wsID := setupFolderPersistenceTestEnv(t)
	defer os.RemoveAll(tempDir)

	folderBody, _ := json.Marshal(map[string]string{"name": "NativePay"})
	reqFolder := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/folders", wsID), bytes.NewReader(folderBody))
	reqFolder.Header.Set("Authorization", "Bearer "+tok)
	recFolder := httptest.NewRecorder()
	r.ServeHTTP(recFolder, reqFolder)
	var fRes struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(recFolder.Body.Bytes(), &fRes)
	nativePayID := fRes.Data.ID

	// 在未分類建立文件，並同時進行高頻 MoveDoc 與 CleanupUnauthorizedR2ObjectsWithLock 併發對撞
	docID := "doc-cleanup-race"
	initPayload, _ := json.Marshal(model.Document{
		ID:       docID,
		Title:    "併發清理安全測試",
		FolderID: "",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "不可遺失的正文"}},
	})
	reqInit := httptest.NewRequest("PUT", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s", wsID, docID), bytes.NewReader(initPayload))
	reqInit.Header.Set("Authorization", "Bearer "+tok)
	r.ServeHTTP(httptest.NewRecorder(), reqInit)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 6; i++ {
			target := nativePayID
			if i%2 == 1 {
				target = ""
			}
			// 最後一次保證停在 nativePayID
			if i == 5 {
				target = nativePayID
			}
			mvBody, _ := json.Marshal(map[string]string{
				"targetWorkspaceId": wsID,
				"targetFolderId":    target,
			})
			reqMv := httptest.NewRequest("POST", fmt.Sprintf("/api/v1/workspaces/%s/docs/%s/move", wsID, docID), bytes.NewReader(mvBody))
			reqMv.Header.Set("Authorization", "Bearer "+tok)
			r.ServeHTTP(httptest.NewRecorder(), reqMv)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 6; i++ {
			_ = publisher.CleanupUnauthorizedR2ObjectsWithLock(context.Background(), tempDir, func(id string) func() {
				return lockWorkspace(tempDir, id)
			})
		}
	}()
	wg.Wait()

	// 最後再跑一次帶鎖清理確保無殘留
	if err := publisher.CleanupUnauthorizedR2ObjectsWithLock(context.Background(), tempDir, func(id string) func() {
		return lockWorkspace(tempDir, id)
	}); err != nil {
		t.Fatalf("CleanupUnauthorizedR2ObjectsWithLock 失敗: %v", err)
	}

	goodKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/%s/docs/%s.json", wsID, nativePayID, docID)
	staleKey := fmt.Sprintf("users/rebecca@example.com/workspaces/%s/folders/folder-root/docs/%s.json", wsID, docID)

	mockS3.Lock()
	goodRaw, hasGood := mockS3.Uploaded[goodKey]
	_, hasStale := mockS3.Uploaded[staleKey]
	mockS3.Unlock()

	if !hasGood || !bytes.Contains(goodRaw, []byte("不可遺失的正文")) {
		t.Fatalf("併發 MoveDoc 與 Cleanup 後正確路徑物件不應遺失！hasGood=%v", hasGood)
	}
	if hasStale {
		t.Fatalf("併發清理完成後不應殘留舊路徑 %s", staleKey)
	}
}

