package handler

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/model"
)

func setupFolderCtxTestRouter(t *testing.T) (*chi.Mux, string, *DocHandler) {
	router, tempDir, h := setupM1TestRouter(t)
	pubHandler := &PublishHandler{DataDir: tempDir}
	router.Route("/api/v1/workspaces/{ws}/ext", func(ws chi.Router) {
		ws.Get("/folders/{id}/export", h.ExportFolder)
		ws.Post("/folders/{folderId}/publish", pubHandler.PublishFolder)
	})
	return router, tempDir, h
}

func TestFolderContextMenu_PartialUpdateClearAndViewerGuard(t *testing.T) {
	router, tempDir, h := setupFolderCtxTestRouter(t)
	defer os.RemoveAll(tempDir)
	wsID := "ws-folder-partial"

	// 1. 建立父資料夾與子資料夾（含完整 icon / color / order）
	parentBody, _ := json.Marshal(map[string]interface{}{"name": "父層專案"})
	reqP := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(parentBody))
	wP := httptest.NewRecorder()
	router.ServeHTTP(wP, reqP)
	var resP struct{ Data model.Folder `json:"data"` }
	_ = json.Unmarshal(wP.Body.Bytes(), &resP)
	parentID := resP.Data.ID

	childBody, _ := json.Marshal(map[string]interface{}{
		"name":     "舊資料夾名稱",
		"parentId": parentID,
		"icon":     "🚀",
		"color":    "#10b981",
		"order":    3.5,
	})
	reqC := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(childBody))
	wC := httptest.NewRecorder()
	router.ServeHTTP(wC, reqC)
	var resC struct{ Data model.Folder `json:"data"` }
	_ = json.Unmarshal(wC.Body.Bytes(), &resC)
	childID := resC.Data.ID

	// 2. 僅傳送 name 重新命名：不得覆寫 parentId / icon / color / order
	renameBody, _ := json.Marshal(map[string]interface{}{"name": "新資料夾名稱"})
	reqRename := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+childID, bytes.NewReader(renameBody))
	wRename := httptest.NewRecorder()
	router.ServeHTTP(wRename, reqRename)
	if wRename.Code != http.StatusOK {
		t.Fatalf("局部改名失敗: %d %s", wRename.Code, wRename.Body.String())
	}
	var resRename struct{ Data model.Folder `json:"data"` }
	_ = json.Unmarshal(wRename.Body.Bytes(), &resRename)
	if resRename.Data.Name != "新資料夾名稱" ||
		resRename.Data.ParentID != parentID ||
		resRename.Data.Icon != "🚀" ||
		resRename.Data.Color != "#10b981" ||
		resRename.Data.Order != 3.5 {
		t.Fatalf("局部改名意外覆寫了既有屬性: %+v", resRename.Data)
	}

	// 3. 明確傳入空字串清空 icon 與 color，仍保留 name / parentId / order
	clearBody, _ := json.Marshal(map[string]interface{}{"icon": "", "color": ""})
	reqClear := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+childID, bytes.NewReader(clearBody))
	wClear := httptest.NewRecorder()
	router.ServeHTTP(wClear, reqClear)
	if wClear.Code != http.StatusOK {
		t.Fatalf("清空圖示顏色失敗: %d %s", wClear.Code, wClear.Body.String())
	}
	var resClear struct{ Data model.Folder `json:"data"` }
	_ = json.Unmarshal(wClear.Body.Bytes(), &resClear)
	if resClear.Data.Icon != "" || resClear.Data.Color != "" || resClear.Data.Name != "新資料夾名稱" || resClear.Data.ParentID != parentID {
		t.Fatalf("清空 icon/color 結果異常: %+v", resClear.Data)
	}

	// 4. 傳入純空白名稱應回傳 400
	emptyNameBody, _ := json.Marshal(map[string]interface{}{"name": "   "})
	reqEmpty := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+childID, bytes.NewReader(emptyNameBody))
	wEmpty := httptest.NewRecorder()
	router.ServeHTTP(wEmpty, reqEmpty)
	if wEmpty.Code != http.StatusBadRequest {
		t.Errorf("空白名稱應回傳 400, 實際: %d", wEmpty.Code)
	}

	// 5. viewer 角色應被阻擋修改資料夾 (403)
	reqViewer := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/folders/"+childID, bytes.NewReader(renameBody))
	reqViewer = reqViewer.WithContext(context.WithValue(reqViewer.Context(), WorkspaceRoleKey, "viewer"))
	wViewer := httptest.NewRecorder()
	h.UpdateFolder(wViewer, reqViewer)
	if wViewer.Code != http.StatusForbidden {
		t.Errorf("viewer 修改資料夾應回傳 403, 實際: %d", wViewer.Code)
	}
}

func TestFolderContextMenu_DeleteFolder_CascadeTrashAndRestore(t *testing.T) {
	router, tempDir, _ := setupFolderCtxTestRouter(t)
	defer os.RemoveAll(tempDir)
	wsID := "ws-folder-cascade-trash"

	// 建立兩層資料夾 A -> B
	createFolder := func(name, parentID string) string {
		b, _ := json.Marshal(map[string]interface{}{"name": name, "parentId": parentID})
		req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(b))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var res struct{ Data model.Folder `json:"data"` }
		_ = json.Unmarshal(w.Body.Bytes(), &res)
		return res.Data.ID
	}
	folderA := createFolder("資料夾A", "")
	folderB := createFolder("子資料夾B", folderA)

	// 在 A 建立父文件 doc-a1（引用 SubDoc doc-sub-1），在 B 建立文件 doc-b1，在外面建立 doc-out
	saveDoc := func(doc model.Document) {
		b, _ := json.Marshal(doc)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+doc.ID, bytes.NewReader(b))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("儲存文件 %s 失敗: %d %s", doc.ID, w.Code, w.Body.String())
		}
	}

	saveDoc(model.Document{
		ID:          "doc-sub-1",
		Title:       "A的附屬卡片",
		FolderID:    folderA,
		ParentDocID: "doc-a1",
		IsSubDoc:    true,
	})
	saveDoc(model.Document{
		ID:       "doc-a1",
		Title:    "A內文件",
		FolderID: folderA,
		Blocks: []model.Block{
			{ID: "blk-1", Type: "card", Content: "A的附屬卡片", Meta: map[string]interface{}{"subDocId": "doc-sub-1"}},
		},
	})
	saveDoc(model.Document{
		ID:       "doc-b1",
		Title:    "B內子文件",
		FolderID: folderB,
	})
	saveDoc(model.Document{
		ID:       "doc-out",
		Title:    "外部文件",
		FolderID: "",
	})

	// 執行連同內部文件移至垃圾桶
	reqDel := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/folders/"+folderA+"?mode=trash_docs", nil)
	wDel := httptest.NewRecorder()
	router.ServeHTTP(wDel, reqDel)
	if wDel.Code != http.StatusOK {
		t.Fatalf("級聯刪除資料夾失敗: %d %s", wDel.Code, wDel.Body.String())
	}
	var delRes struct {
		Code             int      `json:"code"`
		Mode             string   `json:"mode"`
		DeletedFolderIDs []string `json:"deletedFolderIds"`
		TrashedDocIDs    []string `json:"trashedDocIds"`
	}
	_ = json.Unmarshal(wDel.Body.Bytes(), &delRes)
	if delRes.Mode != "trash_docs" || len(delRes.DeletedFolderIDs) != 2 {
		t.Fatalf("預期刪除 2 個資料夾, 實際: %+v", delRes)
	}
	if len(delRes.TrashedDocIDs) != 3 {
		t.Fatalf("預期移至垃圾桶 3 份文件（含子頁）, 實際: %+v", delRes.TrashedDocIDs)
	}

	// 驗證 Trash API 可見 doc-a1 與 doc-b1，且不包含 doc-out 與隱藏 SubDoc
	reqTrash := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/trash", nil)
	wTrash := httptest.NewRecorder()
	router.ServeHTTP(wTrash, reqTrash)
	var trashRes struct {
		Data struct {
			Docs []model.DocSummary `json:"docs"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wTrash.Body.Bytes(), &trashRes)
	if len(trashRes.Data.Docs) != 2 {
		t.Fatalf("預期垃圾桶頂層文件 2 篇, 實際: %d", len(trashRes.Data.Docs))
	}

	// 驗證從垃圾桶還原 doc-a1 時，因原資料夾已刪除應自動歸位至未分類 ""
	reqRestore := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/doc-a1/restore", nil)
	wRestore := httptest.NewRecorder()
	router.ServeHTTP(wRestore, reqRestore)
	if wRestore.Code != http.StatusOK {
		t.Fatalf("還原文件失敗: %d %s", wRestore.Code, wRestore.Body.String())
	}
	var restoreRes struct {
		Data model.Document `json:"data"`
	}
	_ = json.Unmarshal(wRestore.Body.Bytes(), &restoreRes)
	if restoreRes.Data.FolderID != "" {
		t.Errorf("原資料夾已刪，還原後 FolderID 應歸位為未分類空字串, 實際: %q", restoreRes.Data.FolderID)
	}
}

func TestFolderContextMenu_ExportFolderZIP_And_PublishGuards(t *testing.T) {
	router, tempDir, _ := setupFolderCtxTestRouter(t)
	defer os.RemoveAll(tempDir)
	wsID := "ws-folder-export-pub"

	createFolder := func(name, parentID string) string {
		b, _ := json.Marshal(map[string]interface{}{"name": name, "parentId": parentID})
		req := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/folders", bytes.NewReader(b))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var res struct{ Data model.Folder `json:"data"` }
		_ = json.Unmarshal(w.Body.Bytes(), &res)
		return res.Data.ID
	}
	folderRoot := createFolder("知識庫", "")
	folderSub := createFolder("研發手冊", folderRoot)
	folderEmpty := createFolder("空資料夾", "")

	// 空資料夾發佈應回 400
	reqPubEmpty := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/ext/folders/"+folderEmpty+"/publish", nil)
	wPubEmpty := httptest.NewRecorder()
	router.ServeHTTP(wPubEmpty, reqPubEmpty)
	if wPubEmpty.Code != http.StatusBadRequest {
		t.Errorf("空資料夾發佈應回傳 400, 實際: %d", wPubEmpty.Code)
	}

	saveDoc := func(doc model.Document) {
		b, _ := json.Marshal(doc)
		req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+doc.ID, bytes.NewReader(b))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
	}

	tinyPNG := "data:image/png;base64," + base64.StdEncoding.EncodeToString([]byte("fakepngbytes"))
	saveDoc(model.Document{
		ID:       "doc-1",
		Title:    "筆記",
		FolderID: folderRoot,
		Blocks: []model.Block{
			{ID: "b1", Type: "paragraph", Content: "第一篇內容"},
			{ID: "b2", Type: "image", Content: tinyPNG},
		},
	})
	saveDoc(model.Document{
		ID:       "doc-2",
		Title:    "筆記", // 故意同標題測試去重
		FolderID: folderRoot,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "第二篇同名內容"}},
	})
	saveDoc(model.Document{
		ID:       "doc-sub-folder",
		Title:    "架構指南",
		FolderID: folderSub,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "子資料夾內文"}},
	})
	saveDoc(model.Document{
		ID:       "doc-trashed",
		Title:    "已刪除筆記",
		FolderID: folderRoot,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "不應出現"}},
	})
	reqDelDoc := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/doc-trashed", nil)
	wDelDoc := httptest.NewRecorder()
	router.ServeHTTP(wDelDoc, reqDelDoc)

	// 1. 匯出 ZIP
	reqExport := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/ext/folders/"+folderRoot+"/export?format=zip", nil)
	wExport := httptest.NewRecorder()
	router.ServeHTTP(wExport, reqExport)
	if wExport.Code != http.StatusOK {
		t.Fatalf("匯出資料夾失敗: %d %s", wExport.Code, wExport.Body.String())
	}
	zr, err := zip.NewReader(bytes.NewReader(wExport.Body.Bytes()), int64(wExport.Body.Len()))
	if err != nil {
		t.Fatalf("回傳不是有效 ZIP: %v", err)
	}
	files := make(map[string]string)
	for _, f := range zr.File {
		rc, _ := f.Open()
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		files[f.Name] = string(raw)
	}

	if _, ok := files["知識庫/筆記.md"]; !ok {
		t.Errorf("缺少 知識庫/筆記.md, 實際清單: %v", keysOf(files))
	}
	if _, ok := files["知識庫/筆記 (2).md"]; !ok {
		t.Errorf("同名文件未去重為 知識庫/筆記 (2).md, 實際清單: %v", keysOf(files))
	}
	if _, ok := files["知識庫/研發手冊/架構指南.md"]; !ok {
		t.Errorf("缺少子資料夾文件 知識庫/研發手冊/架構指南.md, 實際清單: %v", keysOf(files))
	}
	if _, ok := files["知識庫/已刪除筆記.md"]; ok {
		t.Errorf("已軟刪除文件不應匯出進 ZIP")
	}
	if _, ok := files["知識庫/assets/doc-1-image-1.png"]; !ok {
		t.Errorf("內嵌圖片未正確匯出至 assets 目錄: %v", keysOf(files))
	}
	if !strings.Contains(files["知識庫/筆記.md"], "assets/doc-1-image-1.png") {
		t.Errorf("Markdown 圖片連結未改寫為相對路徑: %s", files["知識庫/筆記.md"])
	}
	if _, ok := files["知識庫/manifest.json"]; !ok {
		t.Errorf("缺少 manifest.json")
	}

	// 2. 發佈資料夾應排除已刪除文件
	reqPub := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/ext/folders/"+folderRoot+"/publish", nil)
	wPub := httptest.NewRecorder()
	router.ServeHTTP(wPub, reqPub)
	if wPub.Code != http.StatusOK {
		t.Fatalf("發佈資料夾失敗: %d %s", wPub.Code, wPub.Body.String())
	}
	var pubRes struct {
		Data struct {
			PageCount int    `json:"pageCount"`
			SiteURL   string `json:"siteUrl"`
		} `json:"data"`
	}
	_ = json.Unmarshal(wPub.Body.Bytes(), &pubRes)
	if pubRes.Data.PageCount != 2 {
		t.Errorf("發佈資料夾應僅包含 2 篇活躍直屬文件（排除軟刪除）, 實際 pageCount=%d", pubRes.Data.PageCount)
	}
}

func keysOf(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
