package handler

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"nraft.do/backend/internal/model"
)

func TestExportDoc_ImageMarkdownAndTextBundle(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-export-ext"
	docID := "doc-8daee90b"

	doc := model.Document{
		ID:    docID,
		Title: "指標變動分析",
		Tags:  []string{"metrics", "prd"},
		Blocks: []model.Block{
			{
				ID:   "tbl-1",
				Type: "table",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{"項目", "內容"},
					"tableRows": []interface{}{
						[]interface{}{"功能名稱", "指標變動分析"},
					},
				},
			},
			{
				ID:      "img-1",
				Type:    "image",
				Content: "https://cdn.example.com/chart.png",
				Meta:    map[string]interface{}{"alt": "趨勢圖"},
			},
		},
	}
	payload, _ := json.Marshal(doc)
	router.ServeHTTP(
		httptest.NewRecorder(),
		httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(payload)),
	)

	// 1. 驗證 Markdown 匯出包含圖片語法與 UTF-8 Content-Disposition
	reqMD := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/export?format=markdown", nil)
	wMD := httptest.NewRecorder()
	router.ServeHTTP(wMD, reqMD)
	if wMD.Code != http.StatusOK {
		t.Fatalf("Markdown 匯出失敗: %d", wMD.Code)
	}
	if !strings.Contains(wMD.Header().Get("Content-Disposition"), "filename*=UTF-8''") {
		t.Errorf("Content-Disposition 應含 RFC 5987 UTF-8 編碼檔名，實際為: %s", wMD.Header().Get("Content-Disposition"))
	}
	mdBody := wMD.Body.String()
	if !strings.Contains(mdBody, "![趨勢圖](https://cdn.example.com/chart.png)") {
		t.Errorf("Markdown 匯出未正確序列化圖片區塊，實際內容:\n%s", mdBody)
	}
	if !strings.Contains(mdBody, "| 項目 | 內容 |") {
		t.Errorf("Markdown 匯出未包含表格，實際內容:\n%s", mdBody)
	}

	// 2. 驗證 TextBundle 匯出 (format=textbundle)
	reqTB := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/export?format=textbundle", nil)
	wTB := httptest.NewRecorder()
	router.ServeHTTP(wTB, reqTB)
	if wTB.Code != http.StatusOK {
		t.Fatalf("TextBundle 匯出失敗: %d", wTB.Code)
	}
	if ct := wTB.Header().Get("Content-Type"); ct != "application/zip" {
		t.Errorf("TextBundle Content-Type 不符: %s", ct)
	}
	if !strings.Contains(wTB.Header().Get("Content-Disposition"), ".textpack") {
		t.Errorf("TextBundle 副檔名應為 .textpack，實際為: %s", wTB.Header().Get("Content-Disposition"))
	}

	zipReader, err := zip.NewReader(bytes.NewReader(wTB.Body.Bytes()), int64(wTB.Body.Len()))
	if err != nil {
		t.Fatalf("TextBundle ZIP 解析失敗: %v", err)
	}

	var foundInfo, foundText bool
	for _, f := range zipReader.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("無法開啟 ZIP 內部檔案 %s: %v", f.Name, err)
		}
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()

		switch f.Name {
		case "info.json":
			foundInfo = true
			var info map[string]interface{}
			if err := json.Unmarshal(raw, &info); err != nil {
				t.Fatalf("info.json 非合法 JSON: %v", err)
			}
			if info["version"] != float64(2) {
				t.Errorf("TextBundle version 應為 2，實際為 %v", info["version"])
			}
		case "text.markdown":
			foundText = true
			if !strings.Contains(string(raw), "![趨勢圖](https://cdn.example.com/chart.png)") {
				t.Errorf("text.markdown 未包含圖片內容")
			}
		}
	}
	if !foundInfo || !foundText {
		t.Errorf("TextBundle 缺少必要檔案: info.json=%v, text.markdown=%v", foundInfo, foundText)
	}
}

func TestExportDoc_TextBundleExtractsBase64AssetsAndSanitizesBlocks(t *testing.T) {
	router, tempDir, _ := setupM1TestRouter(t)
	defer os.RemoveAll(tempDir)

	wsID := "ws-export-assets"
	docID := "doc-assets-01"
	tinyPngB64 := "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

	doc := model.Document{
		ID:    docID,
		Title: "資產抽取與安全測試",
		Blocks: []model.Block{
			{
				ID:   "tbl-nil",
				Type: "table",
				Meta: map[string]interface{}{
					"tableHeaders": []interface{}{"欄A", nil},
					"tableRows": []interface{}{
						[]interface{}{"值1", nil},
					},
				},
			},
			{
				ID:      "ol-1",
				Type:    "list",
				Content: "第一步",
				Meta:    map[string]interface{}{"ordered": true},
			},
			{
				ID:      "ol-2",
				Type:    "list",
				Content: "第二步",
				Meta:    map[string]interface{}{"ordered": true},
			},
			{
				ID:      "img-data",
				Type:    "image",
				Content: "data:image/png;base64," + tinyPngB64,
				Meta:    map[string]interface{}{"alt": "內嵌PNG"},
			},
			{
				ID:      "img-xss",
				Type:    "image",
				Content: "javascript:alert(1)",
				Meta:    map[string]interface{}{"alt": "XSS"},
			},
			{
				ID:   "att-1",
				Type: "attachment",
				Meta: map[string]interface{}{"fileName": "report.pdf"},
			},
			{
				ID:      "mer-1",
				Type:    "mermaid",
				Content: "graph TD\nA-->B",
			},
		},
	}
	payload, _ := json.Marshal(doc)
	router.ServeHTTP(
		httptest.NewRecorder(),
		httptest.NewRequest("PUT", "/api/v1/workspaces/"+wsID+"/docs/"+docID, bytes.NewReader(payload)),
	)

	req := httptest.NewRequest("GET", "/api/v1/workspaces/"+wsID+"/docs/"+docID+"/export?format=textbundle", nil)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("TextBundle 匯出失敗: %d", w.Code)
	}

	zr, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatalf("ZIP 解析失敗: %v", err)
	}
	files := map[string][]byte{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("開啟條目 %s 失敗: %v", f.Name, err)
		}
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		files[f.Name] = raw
	}

	pngRaw, ok := files["assets/image-1.png"]
	if !ok || len(pngRaw) < 4 || !bytes.Equal(pngRaw[:4], []byte{0x89, 0x50, 0x4E, 0x47}) {
		t.Fatalf("TextBundle 未正確抽取 PNG 至 assets/image-1.png (exists=%v, len=%d)", ok, len(pngRaw))
	}

	md := string(files["text.markdown"])
	if strings.Contains(md, "<nil>") {
		t.Errorf("Markdown 不應含 <nil> 字串:\n%s", md)
	}
	if strings.Contains(md, "javascript:alert") {
		t.Errorf("Markdown 應過濾惡意圖片協議:\n%s", md)
	}
	if !strings.Contains(md, "1. 第一步\n2. 第二步") {
		t.Errorf("有序清單應自動遞增編號:\n%s", md)
	}
	if !strings.Contains(md, "![內嵌PNG](assets/image-1.png)") {
		t.Errorf("text.markdown 應將內嵌圖片路徑重寫為 assets/image-1.png:\n%s", md)
	}
	if !strings.Contains(md, "📎 report.pdf") || !strings.Contains(md, "```mermaid") {
		t.Errorf("text.markdown 應包含附件與 mermaid:\n%s", md)
	}
}
