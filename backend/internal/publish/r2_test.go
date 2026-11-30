package publish

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"nraft.do/backend/internal/config"
	"nraft.do/backend/internal/storage"
)

// MockS3Client 模擬 S3 Client 的 PutObject 行為，記錄所有被上傳的物件
type MockS3Client struct {
	PutObjectFunc func(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error)
	UploadedObjects map[string][]byte
}

func (m *MockS3Client) PutObject(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
	if m.UploadedObjects == nil {
		m.UploadedObjects = make(map[string][]byte)
	}
	if params.Body != nil {
		bodyBytes, _ := io.ReadAll(params.Body)
		m.UploadedObjects[aws.ToString(params.Key)] = bodyBytes
	}
	if m.PutObjectFunc != nil {
		return m.PutObjectFunc(ctx, params, optFns...)
	}
	return &s3.PutObjectOutput{}, nil
}

func (m *MockS3Client) DeleteObject(ctx context.Context, params *s3.DeleteObjectInput, optFns ...func(*s3.Options)) (*s3.DeleteObjectOutput, error) {
	if m.UploadedObjects != nil {
		delete(m.UploadedObjects, aws.ToString(params.Key))
	}
	return &s3.DeleteObjectOutput{}, nil
}

func (m *MockS3Client) GetObject(ctx context.Context, params *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	key := aws.ToString(params.Key)
	if m.UploadedObjects != nil {
		if data, ok := m.UploadedObjects[key]; ok {
			return &s3.GetObjectOutput{
				Body: io.NopCloser(bytes.NewReader(data)),
			}, nil
		}
	}
	return nil, fmt.Errorf("NoSuchKey: %s", key)
}

func (m *MockS3Client) ListObjectsV2(ctx context.Context, params *s3.ListObjectsV2Input, optFns ...func(*s3.Options)) (*s3.ListObjectsV2Output, error) {
	prefix := aws.ToString(params.Prefix)
	var contents []types.Object
	if m.UploadedObjects != nil {
		for k := range m.UploadedObjects {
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

func TestNewR2Publisher_Validation(t *testing.T) {
	// 憑證不完整測試
	_, err := NewR2Publisher(nil)
	if err == nil {
		t.Fatalf("預期 nil config 報錯，但未報錯")
	}

	invalidCfg := &config.R2Config{
		AccountID: "acc",
	}
	_, err = NewR2Publisher(invalidCfg)
	if err == nil {
		t.Fatalf("預期無效 config 報錯，但未報錯")
	}

	validCfg := &config.R2Config{
		AccountID:       "acc_test",
		AccessKeyID:     "key_test",
		SecretAccessKey: "sec_test",
		BucketName:      "bucket_test",
		PublicURL:       "https://cdn.example.com",
	}
	pub, err := NewR2Publisher(validCfg)
	if err != nil {
		t.Fatalf("預期成功建立 R2Publisher，但得到錯誤: %v", err)
	}
	if pub.Config.BucketName != "bucket_test" {
		t.Errorf("BucketName 不符合: %s", pub.Config.BucketName)
	}
}

func TestPublishSingleHTML_IsolatedUpload(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "nraft-bucket",
		PublicURL:       "https://docs.mycompany.org",
	}

	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			"existing-doc-1.html": []byte("<h1>既有文件 1</h1>"),
			"existing-doc-2.html": []byte("<h1>既有文件 2</h1>"),
		},
	}

	pub := &R2Publisher{
		Config:   cfg,
		S3Client: mockClient,
	}

	ctx := context.Background()
	newHTML := "<html><body><h1>新發布文件</h1></body></html>"
	slug := "my-new-article"

	publicURL, err := pub.PublishSingleHTML(ctx, slug, newHTML)
	if err != nil {
		t.Fatalf("發布單篇文件失敗: %v", err)
	}

	expectedURL := "https://docs.mycompany.org/my-new-article.html"
	if publicURL != expectedURL {
		t.Errorf("預期公開 URL: %s, 實際得到: %s", expectedURL, publicURL)
	}

	// 驗證新檔案已上傳且內容正確
	newUploaded, ok := mockClient.UploadedObjects["my-new-article.html"]
	if !ok {
		t.Fatalf("未在 S3 儲存桶中找到 my-new-article.html")
	}
	if string(newUploaded) != newHTML {
		t.Errorf("上傳內容與預期不符: %s", string(newUploaded))
	}

	// 驗證既有文件仍然完整保留（儲存完整性：既有文件不得被覆蓋或刪除）
	if _, ok := mockClient.UploadedObjects["existing-doc-1.html"]; !ok {
		t.Errorf("既有文件 existing-doc-1.html 被異常刪除或遺失")
	}
	if _, ok := mockClient.UploadedObjects["existing-doc-2.html"]; !ok {
		t.Errorf("既有文件 existing-doc-2.html 被異常刪除或遺失")
	}
}

func TestPublishSingleHTML_SlugSanitization(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "test-bucket",
		PublicURL:       "https://r2.example.com",
	}

	var capturedKey string
	var capturedContentType string
	mockClient := &MockS3Client{
		PutObjectFunc: func(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
			capturedKey = aws.ToString(params.Key)
			capturedContentType = aws.ToString(params.ContentType)
			return &s3.PutObjectOutput{}, nil
		},
	}

	pub := &R2Publisher{
		Config:   cfg,
		S3Client: mockClient,
	}

	// 傳入帶有斜線或已包含 .html 的 slug
	_, err := pub.PublishSingleHTML(context.Background(), "/sub/path/my-file.html", "<p>test</p>")
	if err != nil {
		t.Fatalf("發布失敗: %v", err)
	}

	if capturedKey != "sub-path-my-file.html" {
		t.Errorf("Key 清理不符合預期: 得到 %s", capturedKey)
	}
	if capturedContentType != "text/html; charset=utf-8" {
		t.Errorf("ContentType 應為 text/html; charset=utf-8, 實際為: %s", capturedContentType)
	}
}

func TestPublishSingleHTML_ErrorHandling(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "test-bucket",
		PublicURL:       "https://r2.example.com",
	}

	mockClient := &MockS3Client{
		PutObjectFunc: func(ctx context.Context, params *s3.PutObjectInput, optFns ...func(*s3.Options)) (*s3.PutObjectOutput, error) {
			return nil, fmt.Errorf("S3 網路連線逾時")
		},
	}

	pub := &R2Publisher{
		Config:   cfg,
		S3Client: mockClient,
	}

	_, err := pub.PublishSingleHTML(context.Background(), "error-doc", "<p>fail</p>")
	if err == nil {
		t.Fatalf("預期錯誤但得到 nil")
	}
	if !strings.Contains(err.Error(), "直傳 HTML 至 Cloudflare R2 失敗") {
		t.Errorf("錯誤訊息未清楚標明 R2 直傳失敗: %v", err)
	}
}

func TestDeleteSingleHTML_Success(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "test-bucket",
		PublicURL:       "https://r2.example.com",
	}

	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			"my-test-slug.html": []byte("<html>hello</html>"),
		},
	}
	pub := &R2Publisher{
		Config:   cfg,
		S3Client: mockClient,
	}

	// 刪除該單篇
	err := pub.DeleteSingleHTML(context.Background(), "my-test-slug")
	if err != nil {
		t.Fatalf("DeleteSingleHTML 失敗: %v", err)
	}

	if _, exists := mockClient.UploadedObjects["my-test-slug.html"]; exists {
		t.Errorf("預期物件已從 S3 Mock 刪除，但仍存在")
	}
}

func TestPublishFiles_BatchUpload(t *testing.T) {
	cfg := &config.R2Config{
		AccountID:       "acc123",
		AccessKeyID:     "key123",
		SecretAccessKey: "sec123",
		BucketName:      "test-bucket",
		PublicURL:       "https://sites.example.com",
	}

	mockClient := &MockS3Client{}
	pub := &R2Publisher{
		Config:   cfg,
		S3Client: mockClient,
	}

	files := []DeployFile{
		{Path: "page-1.html", Content: []byte("<h1>Page 1</h1>")},
		{Path: "page-2.html", Content: []byte("<h1>Page 2</h1>")},
		{Path: "index.html", Content: []byte("<h1>Index</h1>")},
	}

	indexURL, err := pub.PublishFiles(context.Background(), files, "knowledge-base")
	if err != nil {
		t.Fatalf("PublishFiles 失敗: %v", err)
	}

	expectedIndexURL := "https://sites.example.com/knowledge-base/index.html"
	if indexURL != expectedIndexURL {
		t.Errorf("預期 indexURL: %s, 實際得到: %s", expectedIndexURL, indexURL)
	}

	if len(mockClient.UploadedObjects) != 3 {
		t.Errorf("預期上傳 3 個檔案，實際為: %d", len(mockClient.UploadedObjects))
	}
}

// TestR2_E2E_RealCredentials 端對端真實 Cloudflare R2 整合測試
// 當伺服器環境配置真實 R2 憑證時自動執行，發布並透過 HTTP GET 驗證外網可讀取 (HTTP 200)
func TestR2_E2E_RealCredentials(t *testing.T) {
	cfg := config.LoadR2Config()
	if cfg == nil || !cfg.IsValid() {
		t.Skip("跳過真實 R2 端對端測試：未於環境變數配置完整 Cloudflare R2 憑證 (需要 Account ID, Access Key ID, Secret Access Key, Bucket Name)")
	}

	pub, err := NewR2Publisher(cfg)
	if err != nil {
		t.Fatalf("初始化真實 R2 Publisher 失敗: %v", err)
	}

	testID := fmt.Sprintf("e2e-test-%d", time.Now().UnixNano())
	testHTML := fmt.Sprintf("<!DOCTYPE html><html><body><h1>Nraft.do E2E R2 Verification</h1><p>Identifier: %s</p></body></html>", testID)

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	publicURL, err := pub.PublishSingleHTML(ctx, testID, testHTML)
	if err != nil {
		t.Fatalf("真實上傳至 Cloudflare R2 失敗: %v", err)
	}
	defer func() {
		_ = pub.DeleteSingleHTML(context.Background(), testID)
	}()

	t.Logf("成功上傳測試文件至 Cloudflare R2! 公開 URL: %s", publicURL)

	// 若配置了外網公開網域名稱或 Public Bucket URL，驗證發送 HTTP GET 請求可取得完整的 HTML (HTTP 200)
	if cfg.PublicURL != "" && strings.HasPrefix(cfg.PublicURL, "http") {
		client := &http.Client{Timeout: 10 * time.Second}
		resp, err := client.Get(publicURL)
		if err != nil {
			t.Fatalf("HTTP GET 請求公開 URL 失敗: %v", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Errorf("公開 URL 回應狀態碼非 200: %d", resp.StatusCode)
		}

		body, _ := io.ReadAll(resp.Body)
		if !strings.Contains(string(body), testID) {
			t.Errorf("從公開 URL 讀取到的內容未包含預期標識符 %s. 內容: %s", testID, string(body))
		}
		t.Logf("端對端驗證成功！公開 URL HTTP 200 且內容完整相符。")
	}
}

func TestRestoreFromR2_FullRestoration(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			"users/alice@example.com/profile.json": []byte(`{"id":"user-1","email":"alice@example.com","displayName":"Alice","workspaces":["ws-1"]}`),
			"users/alice@example.com/workspaces/ws-1/meta.json": []byte(`{"workspaceId":"ws-1","name":"Alice Space","ownerEmail":"alice@example.com"}`),
			"users/alice@example.com/workspaces/ws-1/folders/folder-root/docs/doc-100.json": []byte(`{"id":"doc-100","title":"Test Doc in Cloud","content":"Hello from R2"}`),
		},
	}

	pub := &R2Publisher{
		Config: &config.R2Config{
			BucketName: "test-bucket",
		},
		S3Client: mockClient,
	}

	ctx := context.Background()
	if err := pub.RestoreFromR2(ctx, tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	// 1. 驗證 users.json
	usersFile := filepath.Join(tempDir, "users.json")
	if !storage.FileExists(usersFile) {
		t.Fatalf("預期 users.json 已還原，但檔案不存在")
	}
	var users map[string]map[string]interface{}
	if err := storage.ReadJSON(usersFile, &users); err != nil {
		t.Fatalf("讀取還原的 users.json 失敗: %v", err)
	}
	if u, ok := users["alice@example.com"]; !ok || u["displayName"] != "Alice" {
		t.Errorf("還原的用戶資料不正確: %+v", users)
	}

	// 2. 驗證 meta.json
	metaFile := filepath.Join(tempDir, "workspaces", "ws-1", "meta.json")
	if !storage.FileExists(metaFile) {
		t.Fatalf("預期 workspaces/ws-1/meta.json 已還原，但檔案不存在")
	}

	// 3. 驗證 docs/doc-100.json
	docFile := filepath.Join(tempDir, "workspaces", "ws-1", "docs", "doc-100.json")
	if !storage.FileExists(docFile) {
		t.Fatalf("預期 workspaces/ws-1/docs/doc-100.json 已還原，但檔案不存在")
	}

	// 4. 驗證是否寫入 system/users.json 快照至雲端
	if _, ok := mockClient.UploadedObjects["system/users.json"]; !ok {
		t.Errorf("預期已將 system/users.json 上傳至雲端作為全域快照")
	}
}

func TestRestoreFromR2_PreservesCustomLocalName(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-preserve-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-custom"
	metaFile := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	// 本地已經改名為「自己的房間」
	_ = storage.WriteJSONAtomic(metaFile, map[string]interface{}{
		"workspaceId": wsID,
		"name":        "自己的房間",
		"ownerEmail":  "rebeccajessica1989@gmail.com",
	})

	// 模擬雲端 R2 依然是舊的預設名稱「耘子 的知識庫」
	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			"users/rebeccajessica1989@gmail.com/workspaces/ws-custom/meta.json": []byte(`{"workspaceId":"ws-custom","name":"耘子 的知識庫","ownerEmail":"rebeccajessica1989@gmail.com"}`),
		},
	}

	pub := &R2Publisher{
		Config: &config.R2Config{
			BucketName: "test-bucket",
		},
		S3Client: mockClient,
	}

	if err := pub.RestoreFromR2(context.Background(), tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	var restoredMeta map[string]interface{}
	if err := storage.ReadJSON(metaFile, &restoredMeta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}

	if restoredMeta["name"] != "自己的房間" {
		t.Errorf("本地自訂工作區名稱被雲端舊預設名稱覆蓋，預期「自己的房間」，實際為: %v", restoredMeta["name"])
	}
}

func TestRestoreFromR2_PreventLocalAccountOverwriteAndCleanupOrphans(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-orphan-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-8a8a7db9"
	ownerEmail := "rebeccajessica1989@gmail.com"
	orphanEmail := "usr-bff7fc6f@nraft.local"

	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			// 真實擁有者的 meta.json 只保留 doc-alive，已刪除 doc-deleted
			fmt.Sprintf("users/%s/workspaces/%s/meta.json", ownerEmail, wsID): []byte(`{
				"workspaceId": "ws-8a8a7db9",
				"name": "自己的房間",
				"ownerEmail": "rebeccajessica1989@gmail.com",
				"docMeta": {
					"doc-alive": {"title": "保留的文件", "folderId": "", "ownerEmail": "rebeccajessica1989@gmail.com"}
				}
			}`),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-alive.json", ownerEmail, wsID): []byte(`{"id":"doc-alive","title":"保留的文件","content":"alive"}`),
			// 孤兒 @nraft.local 舊快照裡還留著已刪除的 doc-deleted
			fmt.Sprintf("users/%s/workspaces/%s/meta.json", orphanEmail, wsID): []byte(`{
				"workspaceId": "ws-8a8a7db9",
				"name": "自己的房間",
				"ownerEmail": "usr-bff7fc6f@nraft.local",
				"docMeta": {
					"doc-alive": {"title": "保留的文件", "folderId": ""},
					"doc-deleted": {"title": "已刪除的文件", "folderId": ""}
				}
			}`),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-deleted.json", orphanEmail, wsID): []byte(`{"id":"doc-deleted","title":"已刪除的文件","content":"ghost"}`),
			fmt.Sprintf("users/%s/workspaces/%s/folders/root/docs/doc-deleted.json", ownerEmail, wsID):        []byte(`{"id":"doc-deleted","title":"已刪除的文件","content":"ghost"}`),
		},
	}

	pub := &R2Publisher{
		Config:   &config.R2Config{BucketName: "test-bucket"},
		S3Client: mockClient,
	}

	ctx := context.Background()
	if err := pub.RestoreFromR2(ctx, tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	// 1. 驗證 meta.json 未被 @nraft.local 覆寫，doc-deleted 不在 docMeta 中
	metaFile := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	var restoredMeta map[string]interface{}
	if err := storage.ReadJSON(metaFile, &restoredMeta); err != nil {
		t.Fatalf("讀取 meta.json 失敗: %v", err)
	}
	docMeta, _ := restoredMeta["docMeta"].(map[string]interface{})
	if _, exists := docMeta["doc-deleted"]; exists {
		t.Fatalf("已刪除的文件 doc-deleted 不應被 @nraft.local 的舊 meta.json 覆寫復活")
	}
	if _, exists := docMeta["doc-alive"]; !exists {
		t.Fatalf("預期保留的文件 doc-alive 應存在於 docMeta")
	}

	// 2. 驗證本地 docs/ 目錄中 doc-deleted.json 已清理，不會殘留
	deletedDocPath := filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-deleted.json")
	if storage.FileExists(deletedDocPath) {
		t.Fatalf("預期不在 meta.DocMeta 中的孤兒檔案 doc-deleted.json 已被清除，但仍存在")
	}
	aliveDocPath := filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-alive.json")
	if !storage.FileExists(aliveDocPath) {
		t.Fatalf("預期保留的文件 doc-alive.json 應存在於本地")
	}

	// 3. 驗證 CleanupUnauthorizedR2Objects 會清除 R2 上的 @nraft.local 及孤兒 doc-deleted.json
	pub.CleanupUnauthorizedR2Objects(ctx, tempDir)
	for key := range mockClient.UploadedObjects {
		if strings.Contains(key, "@nraft.local") {
			t.Errorf("預期 R2 上的 @nraft.local 物件已被清理，但仍存在: %s", key)
		}
		if strings.Contains(key, "doc-deleted.json") {
			t.Errorf("預期 R2 上的孤兒物件 doc-deleted.json 已被清理，但仍存在: %s", key)
		}
	}
	expectedAliveKey := fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-alive.json", ownerEmail, wsID)
	if _, exists := mockClient.UploadedObjects[expectedAliveKey]; !exists {
		t.Errorf("預期合法的 doc-alive.json 仍保留在 R2 上")
	}
}

func TestRestoreFromR2_DuplicateDocKeysPicksNewerContentAndAlignsFolderWithMeta(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-dup-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-8a8a7db9"
	ownerEmail := "rebeccajessica1989@gmail.com"
	nativePayID := "folder-e0f7aa3f"

	// 場景 1：doc-da30639b 在 folder-e0f7aa3f 的內容較新 (updatedAt=2000)，folder-root 是舊稿 (updatedAt=1000)
	// 場景 2：doc-66db794c 在 folder-root 的內容反而較新 (updatedAt=3000, folderId="")，但 meta.json 已歸屬在 folder-e0f7aa3f
	// 兩者還原後都必須保留較新正文，且 folderId 均與 meta.json 對齊為 folder-e0f7aa3f！
	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			fmt.Sprintf("users/%s/workspaces/%s/meta.json", ownerEmail, wsID): []byte(fmt.Sprintf(`{
				"workspaceId": "%s",
				"name": "自己的房間",
				"ownerEmail": "%s",
				"folders": [{"id": "%s", "name": "NativePay"}],
				"docMeta": {
					"doc-da30639b": {"id": "doc-da30639b", "title": "後台導入AI", "folderId": "%s", "updatedAt": 2000},
					"doc-66db794c": {"id": "doc-66db794c", "title": "自然語言查詢", "folderId": "%s", "updatedAt": 3000}
				}
			}`, wsID, ownerEmail, nativePayID, nativePayID, nativePayID)),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-da30639b.json", ownerEmail, wsID):       []byte(`{"id":"doc-da30639b","folderId":"","title":"後台導入AI-舊稿","updatedAt":1000,"blocks":[{"id":"b1","content":"舊版內容"}]}`),
			fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/doc-da30639b.json", ownerEmail, wsID, nativePayID):  []byte(fmt.Sprintf(`{"id":"doc-da30639b","folderId":"%s","title":"後台導入AI-新版","updatedAt":2000,"blocks":[{"id":"b1","content":"最新版內容"}]}`, nativePayID)),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-66db794c.json", ownerEmail, wsID):       []byte(`{"id":"doc-66db794c","folderId":"","title":"自然語言查詢-最新編輯","updatedAt":3000,"blocks":[{"id":"b1","content":"最新編輯正文"}]}`),
			fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/doc-66db794c.json", ownerEmail, wsID, nativePayID):  []byte(fmt.Sprintf(`{"id":"doc-66db794c","folderId":"%s","title":"自然語言查詢-舊版","updatedAt":1500,"blocks":[{"id":"b1","content":"舊版正文"}]}`, nativePayID)),
		},
	}

	pub := &R2Publisher{
		Config:   &config.R2Config{BucketName: "test-bucket"},
		S3Client: mockClient,
	}

	if err := pub.RestoreFromR2(context.Background(), tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	var doc1 map[string]interface{}
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-da30639b.json"), &doc1); err != nil {
		t.Fatalf("讀取 doc-da30639b 失敗: %v", err)
	}
	if doc1["title"] != "後台導入AI-新版" {
		t.Errorf("預期保留 updatedAt 較新的 doc-da30639b 正文，實際標題: %v", doc1["title"])
	}
	if doc1["folderId"] != nativePayID {
		t.Errorf("預期 doc-da30639b.folderId 對齊為 %s，實際: %v", nativePayID, doc1["folderId"])
	}

	var doc2 map[string]interface{}
	if err := storage.ReadJSON(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-66db794c.json"), &doc2); err != nil {
		t.Fatalf("讀取 doc-66db794c 失敗: %v", err)
	}
	if doc2["title"] != "自然語言查詢-最新編輯" {
		t.Errorf("預期保留 updatedAt 較新的 doc-66db794c 正文，實際標題: %v", doc2["title"])
	}
	if doc2["folderId"] != nativePayID {
		t.Errorf("預期 doc-66db794c.folderId 與 meta.json 對齊為 %s（消除 Split-Brain），實際: %v", nativePayID, doc2["folderId"])
	}
}

func TestRestoreFromR2_DoesNotOverwriteNewerLocalDiskData(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-local-newer-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-local-newer"
	ownerEmail := "rebecca@example.com"
	nativePayID := "folder-e0f7aa3f"

	// 本地持久化磁碟已有較新的 meta.json 與 doc.json (updatedAt=5000)
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	_ = storage.WriteJSONAtomic(metaPath, map[string]interface{}{
		"workspaceId": wsID,
		"name":        "自己的房間",
		"ownerEmail":  ownerEmail,
		"folders":     []map[string]interface{}{{"id": nativePayID, "name": "NativePay"}},
		"docMeta": map[string]interface{}{
			"doc-da30639b": map[string]interface{}{
				"id":        "doc-da30639b",
				"title":     "本地最新標題",
				"folderId":  nativePayID,
				"updatedAt": 5000,
			},
		},
	})
	docPath := filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-da30639b.json")
	_ = storage.WriteJSONAtomic(docPath, map[string]interface{}{
		"id":         "doc-da30639b",
		"folderId":   nativePayID,
		"title":      "本地最新標題",
		"ownerEmail": ownerEmail,
		"updatedAt":  5000,
	})

	// 雲端 R2 只有較舊的版本 (updatedAt=1000，且在未分類)
	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			fmt.Sprintf("users/%s/workspaces/%s/meta.json", ownerEmail, wsID): []byte(fmt.Sprintf(`{
				"workspaceId": "%s",
				"name": "自己的房間",
				"ownerEmail": "%s",
				"folders": [{"id": "%s", "name": "NativePay"}],
				"docMeta": {
					"doc-da30639b": {"id": "doc-da30639b", "title": "雲端舊標題", "folderId": "", "updatedAt": 1000}
				}
			}`, wsID, ownerEmail, nativePayID)),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-da30639b.json", ownerEmail, wsID): []byte(`{"id":"doc-da30639b","folderId":"","title":"雲端舊標題","ownerEmail":"rebecca@example.com","updatedAt":1000}`),
		},
	}

	pub := &R2Publisher{
		Config:   &config.R2Config{BucketName: "test-bucket"},
		S3Client: mockClient,
	}

	if err := pub.RestoreFromR2(context.Background(), tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	var localMeta map[string]interface{}
	_ = storage.ReadJSON(metaPath, &localMeta)
	docMetaMap := localMeta["docMeta"].(map[string]interface{})
	entry := docMetaMap["doc-da30639b"].(map[string]interface{})
	if entry["folderId"] != nativePayID || entry["title"] != "本地最新標題" {
		t.Fatalf("本地較新的 meta.json 不可被較舊雲端倒蓋！實際: %+v", entry)
	}

	var localDoc map[string]interface{}
	_ = storage.ReadJSON(docPath, &localDoc)
	if localDoc["folderId"] != nativePayID || localDoc["title"] != "本地最新標題" {
		t.Fatalf("本地較新的 doc.json 不可被較舊雲端倒蓋！實際: %+v", localDoc)
	}
}

func TestCleanupUnauthorizedR2Objects_RemovesWrongFolderDuplicatesSafely(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-cleanup-dup-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-8a8a7db9"
	ownerEmail := "rebecca@example.com"
	nativePayID := "folder-e0f7aa3f"

	// 本地 meta.json 明確記載兩篇文章皆位於 NativePay
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "meta.json"), map[string]interface{}{
		"workspaceId": wsID,
		"ownerEmail":  ownerEmail,
		"folders":     []map[string]interface{}{{"id": nativePayID, "name": "NativePay"}},
		"docMeta": map[string]interface{}{
			"doc-da30639b": map[string]interface{}{"id": "doc-da30639b", "folderId": nativePayID, "updatedAt": 2000},
			"doc-66db794c": map[string]interface{}{"id": "doc-66db794c", "folderId": nativePayID, "updatedAt": 3000},
		},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-da30639b.json"), map[string]interface{}{
		"id": "doc-da30639b", "folderId": nativePayID, "title": "後台導入AI-最新", "updatedAt": 2000,
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-66db794c.json"), map[string]interface{}{
		"id": "doc-66db794c", "folderId": nativePayID, "title": "自然語言查詢-最新", "updatedAt": 3000,
	})

	doc1StaleKey := fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-da30639b.json", ownerEmail, wsID)
	doc1GoodKey := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/doc-da30639b.json", ownerEmail, wsID, nativePayID)
	doc2StaleKey := fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-66db794c.json", ownerEmail, wsID)
	doc2GoodKey := fmt.Sprintf("users/%s/workspaces/%s/folders/%s/docs/doc-66db794c.json", ownerEmail, wsID, nativePayID)

	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			// doc-da30639b：同時存在於錯誤路徑 folder-root 與正確路徑 NativePay
			doc1StaleKey: []byte(`{"id":"doc-da30639b","folderId":"","title":"後台導入AI-舊稿","updatedAt":1000}`),
			doc1GoodKey:  []byte(fmt.Sprintf(`{"id":"doc-da30639b","folderId":"%s","title":"後台導入AI-最新","updatedAt":2000}`, nativePayID)),
			// doc-66db794c：僅殘留於錯誤路徑 folder-root，正確路徑尚缺失 -> Cleanup 必須先補寫正確路徑再刪除舊路徑！
			doc2StaleKey: []byte(`{"id":"doc-66db794c","folderId":"","title":"自然語言查詢-雲端最新","updatedAt":4000}`),
		},
	}

	pub := &R2Publisher{
		Config:   &config.R2Config{BucketName: "test-bucket"},
		S3Client: mockClient,
	}

	if err := pub.CleanupUnauthorizedR2Objects(context.Background(), tempDir); err != nil {
		t.Fatalf("CleanupUnauthorizedR2Objects 失敗: %v", err)
	}

	if _, exists := mockClient.UploadedObjects[doc1StaleKey]; exists {
		t.Errorf("預期錯誤資料夾重複物件 %s 已被清除", doc1StaleKey)
	}
	if _, exists := mockClient.UploadedObjects[doc1GoodKey]; !exists {
		t.Errorf("預期正確資料夾物件 %s 仍被保留", doc1GoodKey)
	}
	if _, exists := mockClient.UploadedObjects[doc2StaleKey]; exists {
		t.Errorf("預期錯誤資料夾物件 %s 在正確路徑補寫後已被清除", doc2StaleKey)
	}
	doc2GoodRaw, exists := mockClient.UploadedObjects[doc2GoodKey]
	if !exists {
		t.Fatalf("預期先補寫正確資料夾物件 %s，避免資料遺失", doc2GoodKey)
	}
	if !strings.Contains(string(doc2GoodRaw), "自然語言查詢-雲端最新") || !strings.Contains(string(doc2GoodRaw), nativePayID) {
		t.Errorf("預期補寫至 %s 的內容保留最新正文且對齊 folderId=%s，實際: %s", doc2GoodKey, nativePayID, string(doc2GoodRaw))
	}
}

func TestRestoreFromR2_PreservesLocalMetaUpdatedAtOnEmptyTrashAndEmptyFoldersList(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "nraft-r2-restore-meta-updatedat-*")
	if err != nil {
		t.Fatalf("建立臨時目錄失敗: %v", err)
	}
	defer os.RemoveAll(tempDir)

	wsID := "ws-meta-freshness"
	ownerEmail := "rebecca@example.com"
	deletedFolderID := "folder-deleted-1"

	// 模擬本地已清空垃圾桶（刪掉原本 updatedAt=5000 的 doc-purged）且刪除最後一個資料夾（folders: []），
	// 僅剩 doc-old (updatedAt=1000)，但頂層 meta.updatedAt=9000 比雲端 (updatedAt=5000) 新！
	metaPath := filepath.Join(tempDir, "workspaces", wsID, "meta.json")
	_ = storage.WriteJSONAtomic(metaPath, map[string]interface{}{
		"workspaceId": wsID,
		"name":        "我的自訂空間",
		"ownerEmail":  ownerEmail,
		"folders":     []interface{}{},
		"updatedAt":   9000,
		"docMeta": map[string]interface{}{
			"doc-old": map[string]interface{}{
				"id":        "doc-old",
				"title":     "保留文件",
				"folderId":  "",
				"updatedAt": 1000,
			},
		},
	})
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-old.json"), map[string]interface{}{
		"id":         "doc-old",
		"folderId":   "",
		"title":      "保留文件",
		"ownerEmail": ownerEmail,
		"updatedAt":  1000,
	})

	// 雲端 R2 還停在舊快照（包含已清空的 doc-purged updatedAt=5000 與已刪除資料夾）
	mockClient := &MockS3Client{
		UploadedObjects: map[string][]byte{
			fmt.Sprintf("users/%s/workspaces/%s/meta.json", ownerEmail, wsID): []byte(fmt.Sprintf(`{
				"workspaceId": "%s",
				"name": "我的自訂空間",
				"ownerEmail": "%s",
				"updatedAt": 5000,
				"folders": [{"id": "%s", "name": "已刪資料夾"}],
				"docMeta": {
					"doc-old": {"id": "doc-old", "title": "保留文件", "folderId": "%s", "updatedAt": 1000},
					"doc-purged": {"id": "doc-purged", "title": "已清空垃圾桶文件", "folderId": "", "updatedAt": 5000, "deletedAt": 5}
				}
			}`, wsID, ownerEmail, deletedFolderID, deletedFolderID)),
			fmt.Sprintf("users/%s/workspaces/%s/folders/folder-root/docs/doc-purged.json", ownerEmail, wsID): []byte(`{"id":"doc-purged","folderId":"","title":"已清空垃圾桶文件","ownerEmail":"rebecca@example.com","updatedAt":5000}`),
		},
	}

	pub := &R2Publisher{
		Config:   &config.R2Config{BucketName: "test-bucket"},
		S3Client: mockClient,
	}

	if err := pub.RestoreFromR2(context.Background(), tempDir); err != nil {
		t.Fatalf("RestoreFromR2 失敗: %v", err)
	}

	var localMeta map[string]interface{}
	_ = storage.ReadJSON(metaPath, &localMeta)
	docMetaMap := localMeta["docMeta"].(map[string]interface{})
	if _, resurrected := docMetaMap["doc-purged"]; resurrected {
		t.Fatalf("已清空的垃圾桶文件 doc-purged 不可被較舊雲端 meta 復活！")
	}
	foldersArr, _ := localMeta["folders"].([]interface{})
	if len(foldersArr) != 0 {
		t.Fatalf("已刪除的資料夾不可被較舊雲端 meta 復活，實際 folders: %+v", foldersArr)
	}
	if storage.FileExists(filepath.Join(tempDir, "workspaces", wsID, "docs", "doc-purged.json")) {
		t.Fatalf("不在本地最新 meta 中的 doc-purged.json 應被階段 3 清除")
	}

	// 驗證階段 3 在 folders: [] 空陣列下也不會將已刪除的無效 folderId 寫入本地 doc
	wsEmptyFolders := "ws-empty-folders-check"
	_ = storage.WriteJSONAtomic(filepath.Join(tempDir, "workspaces", wsEmptyFolders, "meta.json"), map[string]interface{}{
		"workspaceId": wsEmptyFolders,
		"ownerEmail":  ownerEmail,
		"folders":     []interface{}{},
		"updatedAt":   9999,
		"docMeta": map[string]interface{}{
			"doc-x": map[string]interface{}{"id": "doc-x", "folderId": "folder-gone", "updatedAt": 2000},
		},
	})
	docXPath := filepath.Join(tempDir, "workspaces", wsEmptyFolders, "docs", "doc-x.json")
	_ = storage.WriteJSONAtomic(docXPath, map[string]interface{}{
		"id": "doc-x", "folderId": "", "title": "測試", "ownerEmail": ownerEmail, "updatedAt": 2000,
	})
	if err := pub.RestoreFromR2(context.Background(), tempDir); err != nil {
		t.Fatalf("第二次 RestoreFromR2 失敗: %v", err)
	}
	var docX map[string]interface{}
	_ = storage.ReadJSON(docXPath, &docX)
	if docX["folderId"] != "" {
		t.Fatalf("當 folders 為空陣列 [] 時，不可強行把不存在的 folder-gone 寫入 doc.folderId，實際: %v", docX["folderId"])
	}
}


