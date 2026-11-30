package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/publish"
	"nraft.do/backend/internal/storage"
)

// MockS3ClientExtended 支援 PutObject 與 DeleteObject
type MockS3ClientExtended struct {
	sync.Mutex
	Uploaded map[string][]byte
	Deleted  map[string]bool
	PutInputs map[string]*s3.PutObjectInput
}

func (m *MockS3ClientExtended) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	m.Lock()
	defer m.Unlock()
	if m.Uploaded == nil {
		m.Uploaded = make(map[string][]byte)
	}
	if m.PutInputs == nil {
		m.PutInputs = make(map[string]*s3.PutObjectInput)
	}
	bodyBytes, _ := io.ReadAll(params.Body)
	key := aws.ToString(params.Key)
	m.Uploaded[key] = bodyBytes
	m.PutInputs[key] = params
	return &s3.PutObjectOutput{}, nil
}

func (m *MockS3ClientExtended) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	m.Lock()
	defer m.Unlock()
	if m.Deleted == nil {
		m.Deleted = make(map[string]bool)
	}
	key := aws.ToString(params.Key)
	m.Deleted[key] = true
	delete(m.Uploaded, key)
	return &s3.DeleteObjectOutput{}, nil
}

func (m *MockS3ClientExtended) GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	m.Lock()
	defer m.Unlock()
	key := aws.ToString(params.Key)
	if m.Uploaded != nil {
		if data, ok := m.Uploaded[key]; ok {
			return &s3.GetObjectOutput{
				Body: io.NopCloser(bytes.NewReader(data)),
			}, nil
		}
	}
	return nil, fmt.Errorf("NoSuchKey: %s", key)
}

func (m *MockS3ClientExtended) ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	m.Lock()
	defer m.Unlock()
	prefix := aws.ToString(params.Prefix)
	var contents []types.Object
	if m.Uploaded != nil {
		for k := range m.Uploaded {
			if prefix == "" || strings.HasPrefix(k, prefix) {
				contents = append(contents, types.Object{
					Key: aws.String(k),
				})
			}
		}
	}
	return &s3.ListObjectsV2Output{
		Contents: contents,
	}, nil
}

func setupExtendedTestEnv(t *testing.T) (string, *publish.R2Publisher, *MockS3ClientExtended) {
	tempDir, err := os.MkdirTemp("", "nraft-adv-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}

	cfg := &config.R2Config{
		AccountID:       "test-account-id",
		AccessKeyID:     "test-access-key",
		SecretAccessKey: "test-secret-key",
		BucketName:      "test-adv-bucket",
		PublicURL:       "https://public.nraft.example.com",
	}

	mockS3 := &MockS3ClientExtended{}
	publisher := &publish.R2Publisher{
		Config:   cfg,
		S3Client: mockS3,
	}

	return tempDir, publisher, mockS3
}

// 缺陷驗證 1: 文檔標題更新（SaveDoc）未傳 publicSlug 時，應保留既有自訂 PublicSlug 與公開 URL
func TestAdversarial_DocumentTitleUpdate_PreservesPublicSlug(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-adv-1"
	docID := "doc-adv-slug"
	customSlug := "my-awesome-post-2026"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}
	publishHandler := &PublishHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	// 1. 先建立文檔並手動發布，指定 customSlug
	initialDoc := model.Document{
		ID:       docID,
		Title:    "原始文章標題",
		FolderID: "folder-root",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "初始內容"}},
	}
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", docID+".json")
	_ = os.MkdirAll(filepath.Dir(docPath), 0755)
	_ = storage.WriteJSONAtomic(docPath, initialDoc)

	pubBody, _ := json.Marshal(map[string]string{"slug": customSlug})
	pubReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/publish", bytes.NewReader(pubBody))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	pubReq = pubReq.WithContext(context.WithValue(pubReq.Context(), chi.RouteCtxKey, rctx))
	pubRec := httptest.NewRecorder()
	publishHandler.PublishDoc(pubRec, pubReq)

	if pubRec.Code != http.StatusOK {
		t.Fatalf("發布失敗: %d", pubRec.Code)
	}

	// 檢查初始發布的 key
	if _, ok := mockS3.Uploaded[customSlug+".html"]; !ok {
		t.Fatalf("R2 未上傳自訂 slug 的 HTML")
	}

	// 2. 模擬前端使用者在編輯器中修改標題並觸發自動儲存（前端傳過來的 payload 沒有帶 publicSlug，或傳了空字串）
	updatePayload := model.Document{
		ID:       docID,
		Title:    "修改後的文章新標題",
		FolderID: "folder-root",
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "更新後的內容"}},
		// PublicSlug 故意留空，模擬前端部分更新或簡易客戶端未帶此欄位
		PublicSlug: "",
	}
	saveBody, _ := json.Marshal(updatePayload)
	saveReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(saveBody))
	rctx2 := chi.NewRouteContext()
	rctx2.URLParams.Add("ws", wsID)
	rctx2.URLParams.Add("id", docID)
	saveReq = saveReq.WithContext(context.WithValue(saveReq.Context(), chi.RouteCtxKey, rctx2))
	saveRec := httptest.NewRecorder()
	docHandler.SaveDoc(saveRec, saveReq)

	if saveRec.Code != http.StatusOK {
		t.Fatalf("SaveDoc 失敗: %d", saveRec.Code)
	}

	var res struct {
		Code int            `json:"code"`
		Data model.Document `json:"data"`
	}
	_ = json.NewDecoder(saveRec.Body).Decode(&res)

	// 驗收：自動儲存後，必須保留使用者原先配置的 customSlug，不能被洗掉成 doc-adv-slug！
	if res.Data.PublicSlug != customSlug {
		t.Errorf("致命缺陷：更新文檔內容時，既有 PublicSlug 被洗掉！預期 %s, 實際為 %s", customSlug, res.Data.PublicSlug)
	}
	expectedURL := "https://public.nraft.example.com/" + customSlug + ".html"
	if res.Data.PublicURL != expectedURL {
		t.Errorf("致命缺陷：更新文檔內容時，PublicURL 變更！預期 %s, 實際為 %s", expectedURL, res.Data.PublicURL)
	}
}

// 缺陷驗證 2: 刪除文檔（DeleteDoc）必須清理本地靜態 HTML 與 R2 上的物件
func TestAdversarial_DeleteDoc_CleansPublicHTML_And_R2Object(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-adv-2"
	docID := "doc-to-delete"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	// 1. 建立並顯式發布文檔
	doc := model.Document{
		ID:       docID,
		Title:    "即將被刪除的機密文件",
		FolderID: "folder-root",
		IsPublic: true,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "刪除測試"}},
	}
	body, _ := json.Marshal(doc)
	saveReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	saveReq = saveReq.WithContext(context.WithValue(saveReq.Context(), chi.RouteCtxKey, rctx))
	saveRec := httptest.NewRecorder()
	docHandler.SaveDoc(saveRec, saveReq)

	localHTMLPath := filepath.Join(tempDir, "workspaces", wsID, "public", docID+".html")
	if !storage.FileExists(localHTMLPath) {
		t.Fatalf("前置條件失敗：本地 HTML 未生成於 %s", localHTMLPath)
	}
	if _, ok := mockS3.Uploaded[docID+".html"]; !ok {
		t.Fatalf("前置條件失敗：R2 未收到上傳")
	}

	// 2. 執行 DeleteDoc
	delReq := httptest.NewRequest("DELETE", "/api/v1/workspaces/"+wsID+"/docs/"+docID, nil)
	rctxDel := chi.NewRouteContext()
	rctxDel.URLParams.Add("ws", wsID)
	rctxDel.URLParams.Add("id", docID)
	delReq = delReq.WithContext(context.WithValue(delReq.Context(), chi.RouteCtxKey, rctxDel))
	delRec := httptest.NewRecorder()
	docHandler.DeleteDoc(delRec, delReq)

	if delRec.Code != http.StatusOK {
		t.Fatalf("DeleteDoc 回傳非 200: %d", delRec.Code)
	}

	// 驗收 A：本地 HTML 檔案必須被移除，防止被刪除的文檔仍可透過 public 端點讀取
	if storage.FileExists(localHTMLPath) {
		t.Errorf("安全漏洞：文檔已被刪除，但本地公開 HTML 檔案依舊殘留於磁碟: %s", localHTMLPath)
	}

	// 驗收 B：R2 上的物件必須被刪除
	if !mockS3.Deleted[docID+".html"] {
		t.Errorf("一致性缺陷：文檔已被刪除，但未呼叫 R2 刪除物件: %s.html", docID)
	}
}

// 缺陷驗證 3: Unpublish 必須清理 R2 上的物件
func TestAdversarial_Unpublish_CleansR2Object(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-adv-3"
	docID := "doc-unpublish-adv"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}
	publishHandler := &PublishHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	// 1. 建立並顯式發布文檔
	doc := model.Document{
		ID:       docID,
		Title:    "測試取消發布",
		FolderID: "folder-root",
		IsPublic: true,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "取消測試"}},
	}
	body, _ := json.Marshal(doc)
	saveReq := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	saveReq = saveReq.WithContext(context.WithValue(saveReq.Context(), chi.RouteCtxKey, rctx))
	saveRec := httptest.NewRecorder()
	docHandler.SaveDoc(saveRec, saveReq)

	if _, ok := mockS3.Uploaded[docID+".html"]; !ok {
		t.Fatalf("前置條件失敗：R2 未收到上傳")
	}

	// 2. 執行 Unpublish
	unpubReq := httptest.NewRequest("POST", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/unpublish", nil)
	rctxUnpub := chi.NewRouteContext()
	rctxUnpub.URLParams.Add("ws", wsID)
	rctxUnpub.URLParams.Add("id", docID)
	unpubReq = unpubReq.WithContext(context.WithValue(unpubReq.Context(), chi.RouteCtxKey, rctxUnpub))
	unpubRec := httptest.NewRecorder()
	publishHandler.Unpublish(unpubRec, unpubReq)

	if unpubRec.Code != http.StatusOK {
		t.Fatalf("Unpublish 回傳非 200: %d", unpubRec.Code)
	}

	// 驗收：R2 上的物件必須被刪除
	if !mockS3.Deleted[docID+".html"] {
		t.Errorf("業務缺陷：文檔已取消發布，但未從 Cloudflare R2 刪除物件: %s.html", docID)
	}
}

// 缺陷驗證 4: 多個併發 AutoPublish 請求下，檔案與內容不可損壞或變為 0 位元組
func TestAdversarial_ConcurrentAutoPublish_NoDataCorruption(t *testing.T) {
	tempDir, publisher, _ := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-adv-4"
	docID := "doc-concurrent"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	concurrency := 15
	var wg sync.WaitGroup
	wg.Add(concurrency)

	for i := 0; i < concurrency; i++ {
		go func(idx int) {
			defer wg.Done()
			doc := model.Document{
				ID:       docID,
				Title:    fmt.Sprintf("併發寫入標題 %d", idx),
				FolderID: "folder-root",
				IsPublic: true,
				Blocks: []model.Block{
					{ID: "b1", Type: "heading", Content: fmt.Sprintf("標題區塊 %d", idx), Meta: map[string]interface{}{"level": 1}},
					{ID: "b2", Type: "paragraph", Content: fmt.Sprintf("併發段落內容 %d", idx)},
				},
			}
			body, _ := json.Marshal(doc)
			req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
			rctx := chi.NewRouteContext()
			rctx.URLParams.Add("ws", wsID)
			rctx.URLParams.Add("id", docID)
			req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
			rec := httptest.NewRecorder()
			docHandler.SaveDoc(rec, req)

			if rec.Code != http.StatusOK {
				t.Errorf("併發請求 %d 失敗: %d", idx, rec.Code)
			}
		}(i)
	}
	wg.Wait()

	// 檢查最終 HTML 檔案
	htmlPath := filepath.Join(tempDir, "workspaces", wsID, "public", docID+".html")
	data, err := os.ReadFile(htmlPath)
	if err != nil {
		t.Fatalf("讀取最終 HTML 失敗: %v", err)
	}
	if len(data) == 0 {
		t.Fatalf("致命競態缺陷：最終生成的 HTML 檔案為 0 位元組！")
	}
	if !strings.Contains(string(data), "<!DOCTYPE html>") || !strings.Contains(string(data), "</html>") {
		t.Fatalf("HTML 檔案結構不完整: %s", string(data))
	}
}

// 缺陷驗證 5: Heading Level 型別斷言在 int/int64/float64 時均能正確渲染為對應層級
func TestAdversarial_HeadingLevelTypeAssertion(t *testing.T) {
	doc := model.Document{
		ID:    "doc-heading-test",
		Title: "標題層級測試",
		Blocks: []model.Block{
			{ID: "b1", Type: "heading", Content: "H1 標題 (int)", Meta: map[string]interface{}{"level": 1}},
			{ID: "b2", Type: "heading", Content: "H3 標題 (int64)", Meta: map[string]interface{}{"level": int64(3)}},
			{ID: "b3", Type: "heading", Content: "H4 標題 (float64)", Meta: map[string]interface{}{"level": 4.0}},
		},
	}

	html := RenderSingleHTML(doc)
	if !strings.Contains(html, "<h1>H1 標題 (int)</h1>") {
		t.Errorf("型別斷言缺陷：level 為 int(1) 時未正確渲染為 <h1>: %s", html)
	}
	if !strings.Contains(html, "<h3>H3 標題 (int64)</h3>") {
		t.Errorf("型別斷言缺陷：level 為 int64(3) 時未正確渲染為 <h3>: %s", html)
	}
	if !strings.Contains(html, "<h4>H4 標題 (float64)</h4>") {
		t.Errorf("level 為 float64(4) 時未正確渲染為 <h4>: %s", html)
	}
}

// 缺陷驗證 6: R2 上傳與靜態端點之 Cache-Control 與 Content-Type Headers
func TestAdversarial_CacheControlAndContentTypeHeaders(t *testing.T) {
	tempDir, publisher, mockS3 := setupExtendedTestEnv(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-headers"
	docID := "doc-header-test"

	docHandler := &DocHandler{
		DataDir:     tempDir,
		R2Publisher: publisher,
	}

	doc := model.Document{
		ID:       docID,
		Title:    "Header 驗證文檔",
		FolderID: "folder-root",
		IsPublic: true,
		Blocks:   []model.Block{{ID: "b1", Type: "paragraph", Content: "標頭測試"}},
	}
	body, _ := json.Marshal(doc)
	req := httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(body))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("ws", wsID)
	rctx.URLParams.Add("id", docID)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	docHandler.SaveDoc(rec, req)

	// 1. 驗收 R2 上傳包含合規的 Cache-Control 與 Content-Type
	key := docID + ".html"
	putInput, ok := mockS3.PutInputs[key]
	if !ok {
		t.Fatalf("R2 PutObject 未收到 %s", key)
	}
	if aws.ToString(putInput.ContentType) != "text/html; charset=utf-8" {
		t.Errorf("R2 Content-Type 標頭不正確: %s", aws.ToString(putInput.ContentType))
	}
	if putInput.CacheControl == nil || aws.ToString(putInput.CacheControl) == "" {
		t.Errorf("快取缺陷：R2 PutObject 未設定 CacheControl 標頭，導致 CDN/瀏覽器快取行為不可控")
	}

	// 2. 驗收本地公開端點包含 Cache-Control: public, max-age=0, must-revalidate
	publicHandler := SetupPublicTestRouter(tempDir)
	getReq := httptest.NewRequest("GET", fmt.Sprintf("/public/%s/%s.html", wsID, docID), nil)
	getRec := httptest.NewRecorder()
	publicHandler.ServeHTTP(getRec, getReq)

	if getRec.Code != http.StatusOK {
		t.Fatalf("公開 GET 請求回傳非 200: %d", getRec.Code)
	}
	cacheControl := getRec.Header().Get("Cache-Control")
	if cacheControl == "" {
		t.Errorf("快取缺陷：本地靜態公開路由未設定 Cache-Control 標頭")
	}
}
