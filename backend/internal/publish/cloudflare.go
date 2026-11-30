package publish

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

// CloudflareDeployer (已廢棄)
// Deprecated: 本發布架構已全面重構為 Cloudflare R2 (S3 相容 API) 單篇持久化直傳架構 (參見 R2Publisher)。
// Pages Direct Upload 會覆蓋整體部署且受限於每月 500 次 Deployment 配額，不再於生產環境調用。
type CloudflareDeployer struct {
	AccountID   string
	APIToken    string
	ProjectName string
}

type CFDeploymentResponse struct {
	Success  bool     `json:"success"`
	Errors   []struct {
		Message string `json:"message"`
	} `json:"errors"`
	Result struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	} `json:"result"`
}

type DeployFile struct {
	Path    string // 例如 "index.html" 或 "nraft-architecture.html"
	Content []byte
}

// DeployToPagesDirectUpload 將檔案清單透過 Direct Upload API 發布至 Cloudflare Pages
// Deprecated: 請改用 R2Publisher.PublishSingleHTML 或 R2Publisher.PublishFiles，以消除每月 500 次部署限制並支援單篇持久化保留。
func (d *CloudflareDeployer) DeployToPagesDirectUpload(files []DeployFile) (string, error) {
	if d.AccountID == "" || d.APIToken == "" || d.ProjectName == "" {
		return "", fmt.Errorf("Cloudflare 憑證未填寫完整 (需包含 Account ID、API Token 與 Project Name)")
	}

	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)

	for _, f := range files {
		cleanPath := strings.TrimPrefix(f.Path, "/")
		part, err := writer.CreateFormFile(cleanPath, cleanPath)
		if err != nil {
			return "", fmt.Errorf("建立上傳表單失敗: %w", err)
		}
		if _, err := part.Write(f.Content); err != nil {
			return "", fmt.Errorf("寫入檔案內容失敗: %w", err)
		}
	}

	if err := writer.Close(); err != nil {
		return "", fmt.Errorf("關閉表單失敗: %w", err)
	}

	apiURL := fmt.Sprintf("https://api.cloudflare.com/client/v4/accounts/%s/pages/projects/%s/deployments", d.AccountID, d.ProjectName)
	req, err := http.NewRequest("POST", apiURL, body)
	if err != nil {
		return "", fmt.Errorf("建立 HTTP 請求失敗: %w", err)
	}

	req.Header.Set("Authorization", "Bearer "+d.APIToken)
	req.Header.Set("Content-Type", writer.FormDataContentType())

	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("連線 Cloudflare API 失敗: %w", err)
	}
	defer resp.Body.Close()

	respBytes, _ := io.ReadAll(resp.Body)
	var cfResp CFDeploymentResponse
	if err := json.Unmarshal(respBytes, &cfResp); err != nil {
		return "", fmt.Errorf("解析 Cloudflare 響應失敗: %s", string(respBytes))
	}

	if !cfResp.Success || len(cfResp.Errors) > 0 {
		errMsg := "Cloudflare 部署失敗"
		if len(cfResp.Errors) > 0 {
			errMsg = cfResp.Errors[0].Message
		}
		return "", fmt.Errorf("%s (HTTP %d)", errMsg, resp.StatusCode)
	}

	// 產生預設 project 的公開網址
	baseURL := fmt.Sprintf("https://%s.pages.dev", d.ProjectName)
	if cfResp.Result.URL != "" {
		baseURL = cfResp.Result.URL
	}

	return baseURL, nil
}
