package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

// TestReviewerM1_Adversarial_MultiHopFolderCycle 測試多跳資料夾成環漏洞 (A -> B -> C -> A)
func TestReviewerM1_Adversarial_MultiHopFolderCycle(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-cycle-test"

	// 1. 建立資料夾 A
	bA, _ := json.Marshal(map[string]interface{}{"name": "Folder A", "parentId": ""})
	reqA := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(bA))
	wA := httptest.NewRecorder()
	router.ServeHTTP(wA, reqA)
	var resA struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wA.Body.Bytes(), &resA)
	idA := resA.Data.ID

	// 2. 建立資料夾 B，父層設為 A
	bB, _ := json.Marshal(map[string]interface{}{"name": "Folder B", "parentId": idA})
	reqB := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(bB))
	wB := httptest.NewRecorder()
	router.ServeHTTP(wB, reqB)
	var resB struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wB.Body.Bytes(), &resB)
	idB := resB.Data.ID

	// 3. 建立資料夾 C，父層設為 B
	bC, _ := json.Marshal(map[string]interface{}{"name": "Folder C", "parentId": idB})
	reqC := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(bC))
	wC := httptest.NewRecorder()
	router.ServeHTTP(wC, reqC)
	var resC struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wC.Body.Bytes(), &resC)
	idC := resC.Data.ID

	// 4. 將 A 的 parent 設為 C (形成 A -> B -> C -> A 循環)
	updateA, _ := json.Marshal(map[string]interface{}{
		"parentId": idC,
	})
	reqUpdateA := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+idA, bytes.NewReader(updateA))
	wUpdateA := httptest.NewRecorder()
	router.ServeHTTP(wUpdateA, reqUpdateA)

	t.Logf("PUT /folders/%s with parentId=%s returned status: %d, body: %s", idA, idC, wUpdateA.Code, wUpdateA.Body.String())

	// 檢查：若系統未防禦多跳成環，此處會回傳 200 OK 並寫入成環資料！
	if wUpdateA.Code == http.StatusOK {
		t.Errorf("SECURITY/DATA INTEGRITY DEFECT: Folder parenting allows indirect cyclic dependency (A -> B -> C -> A)! Status: %d", wUpdateA.Code)
	}
}

// TestReviewerM1_Adversarial_ReorderPathTraversal 測試 ReorderDocs 中的路徑遍歷
func TestReviewerM1_Adversarial_ReorderPathTraversal(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-reorder-traversal"

	// 0. 先建立 Workspace Meta
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	_ = storage.WriteJSONAtomic(metaPath, model.WorkspaceMeta{
		WorkspaceID: wsID,
		Name:        "Test Workspace",
		DocMeta:     make(map[string]model.DocSummary),
	})

	// 1. 故意在 docs 目錄同級（跳出 docs 目錄）建立一個誘餌檔案
	outsideTarget := filepath.Join(tempDir, "workspaces", wsID, "escaped_doc.json")
	dummyDoc := model.Document{
		ID:    "escaped_doc",
		Title: "Critical File Outside Docs Dir",
		Order: 999.0,
	}
	_ = storage.WriteJSONAtomic(outsideTarget, dummyDoc)

	// 2. 呼叫 ReorderDocs，利用路徑遍歷跳出 docs 目錄
	payload, _ := json.Marshal(map[string]interface{}{
		"orderedDocIds": []string{"../escaped_doc"},
	})
	req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/reorder", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	t.Logf("Reorder returned code: %d, body: %s", w.Code, w.Body.String())

	// 檢查 escaped_doc 是否被讀取並修改了 Order
	var modifiedDoc model.Document
	_ = storage.ReadJSON(outsideTarget, &modifiedDoc)
	t.Logf("Escaped doc order after reorder: %f", modifiedDoc.Order)
	if modifiedDoc.Order == 1.0 {
		t.Errorf("SECURITY DEFECT: ReorderDocs is vulnerable to path traversal! Arbitrary file outside docs dir was modified.")
	}
}

// TestReviewerM1_Adversarial_NonExistentParentID 測試將 ParentID 設為不存在的 ID
func TestReviewerM1_Adversarial_NonExistentParentID(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-ghost-parent"

	// 建立一個資料夾
	bA, _ := json.Marshal(map[string]interface{}{"name": "Folder Ghost Test"})
	reqA := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(bA))
	wA := httptest.NewRecorder()
	router.ServeHTTP(wA, reqA)
	var resA struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wA.Body.Bytes(), &resA)
	idA := resA.Data.ID

	// 設為幽靈父層
	updateA, _ := json.Marshal(map[string]interface{}{
		"parentId": "folder-does-not-exist-404",
	})
	reqUpdateA := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+idA, bytes.NewReader(updateA))
	wUpdateA := httptest.NewRecorder()
	router.ServeHTTP(wUpdateA, reqUpdateA)

	t.Logf("PUT with non-existent parentId returned: %d, body: %s", wUpdateA.Code, wUpdateA.Body.String())
	if wUpdateA.Code == http.StatusOK {
		t.Logf("Note: Non-existent parentId was accepted by UpdateFolder without validation")
	}
}

// TestReviewerM1_Adversarial_SoftDeletedFolderLeak 測試軟刪除資料夾在 GetMeta 中是否洩漏
func TestReviewerM1_Adversarial_SoftDeletedFolderLeak(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-deleted-folder-test"

	// 建立資料夾
	bA, _ := json.Marshal(map[string]interface{}{"name": "Folder To Delete"})
	reqA := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(bA))
	wA := httptest.NewRecorder()
	router.ServeHTTP(wA, reqA)
	var resA struct {
		Data model.Folder `json:"data"`
	}
	_ = json.Unmarshal(wA.Body.Bytes(), &resA)
	idA := resA.Data.ID

	// 手動模擬資料夾具有 DeletedAt > 0 (符合 types.go 中的 Folder.DeletedAt 模型)
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)
	for i, f := range meta.Folders {
		if f.ID == idA {
			meta.Folders[i].DeletedAt = 123456789
		}
	}
	_ = storage.WriteJSONAtomic(metaPath, meta)

	// 請求 GetMeta
	reqMeta := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/meta", nil)
	wMeta := httptest.NewRecorder()
	router.ServeHTTP(wMeta, reqMeta)

	var metaRes struct {
		Data model.WorkspaceMeta `json:"data"`
	}
	_ = json.Unmarshal(wMeta.Body.Bytes(), &metaRes)

	foundDeletedFolder := false
	for _, f := range metaRes.Data.Folders {
		if f.ID == idA {
			foundDeletedFolder = true
			break
		}
	}

	if foundDeletedFolder {
		t.Errorf("DATA LEAK: Soft-deleted folder (DeletedAt > 0) leaked in GET /meta!")
	}
}
