package email

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"os"
	"strconv"
	"strings"
	"time"
)

type Mailer struct {
	ResendAPIKey string
	SMTPHost     string
	SMTPPort     int
	SMTPUser     string
	SMTPPass     string
	SMTPFrom     string
	AppBaseURL   string
	HTTPClient   *http.Client
}

func NewMailerFromEnv() *Mailer {
	port := 587
	if pStr := os.Getenv("SMTP_PORT"); pStr != "" {
		if p, err := strconv.Atoi(pStr); err == nil && p > 0 {
			port = p
		}
	}

	from := os.Getenv("SMTP_FROM")
	if from == "" {
		from = "Nraft.do 團隊 <invitations@nraft.do>"
	}

	baseURL := os.Getenv("APP_BASE_URL")
	if baseURL == "" {
		if os.Getenv("FLY_APP_NAME") != "" {
			baseURL = "https://" + os.Getenv("FLY_APP_NAME") + ".fly.dev"
		} else {
			baseURL = "https://nraft-docs-rebecca.fly.dev"
		}
	}
	baseURL = strings.TrimRight(baseURL, "/")

	return &Mailer{
		ResendAPIKey: strings.TrimSpace(os.Getenv("RESEND_API_KEY")),
		SMTPHost:     strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:     port,
		SMTPUser:     strings.TrimSpace(os.Getenv("SMTP_USER")),
		SMTPPass:     strings.TrimSpace(os.Getenv("SMTP_PASS")),
		SMTPFrom:     from,
		AppBaseURL:   baseURL,
		HTTPClient:   &http.Client{Timeout: 10 * time.Second},
	}
}

type InviteEmailData struct {
	InviterName   string
	InviterEmail  string
	WorkspaceName string
	Role          string
	MagicLink     string
}

func sanitizeHeaderText(raw string) string {
	cleaned := strings.NewReplacer("\r\n", " ", "\r", " ", "\n", " ", "\x00", "").Replace(raw)
	return strings.TrimSpace(cleaned)
}

func isLoopbackSMTPHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	h = strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	if h == "localhost" || h == "127.0.0.1" || h == "::1" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

// BuildInviteEmailHTML 渲染符合 Nraft.do 設計美學的響應式 HTML 郵件
func BuildInviteEmailHTML(data InviteEmailData) (string, string) {
	roleLabel := "可編輯修改 (Editor)"
	if data.Role == "viewer" {
		roleLabel = "僅供檢視 (Viewer)"
	}

	rawInviter := sanitizeHeaderText(data.InviterName)
	if rawInviter == "" {
		rawInviter = sanitizeHeaderText(data.InviterEmail)
	}
	rawWs := sanitizeHeaderText(data.WorkspaceName)
	if rawWs == "" {
		rawWs = "團隊工作區"
	}

	subject := fmt.Sprintf("%s 邀請你加入 Nraft.do 工作區「%s」", rawInviter, rawWs)

	inviterDisplay := html.EscapeString(rawInviter)
	wsDisplay := html.EscapeString(rawWs)
	escapedSubject := html.EscapeString(subject)
	escapedMagicLink := html.EscapeString(data.MagicLink)

	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-TW">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>%s</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0d1117; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%%" style="background-color: #0d1117; padding: 40px 16px;">
    <tr>
      <td align="center">
        <!-- 主卡片容器 -->
        <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%%" style="max-width: 560px; background-color: #161b22; border: 1px solid #30363d; border-radius: 16px; overflow: hidden; box-shadow: 0 12px 36px rgba(0,0,0,0.4);">
          
          <!-- 頂部品牌 Header -->
          <tr>
            <td style="padding: 32px 32px 24px 32px; text-align: center; border-bottom: 1px solid #21262d;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center">
                <tr>
                  <td style="vertical-align: middle;">
                    <div style="width: 36px; height: 36px; background: linear-gradient(135deg, #10b981 0%%, #059669 100%%); border-radius: 9px; display: inline-block; line-height: 36px; text-align: center; color: #ffffff; font-weight: bold; font-size: 20px;">
                      N
                    </div>
                  </td>
                  <td style="vertical-align: middle; padding-left: 12px;">
                    <span style="font-size: 20px; font-weight: 700; letter-spacing: -0.5px; color: #f8fafc;">Nraft.do</span>
                  </td>
                </tr>
              </table>
              <div style="display: inline-block; margin-top: 14px; font-size: 12px; font-weight: 600; color: #10b981; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.25); padding: 4px 12px; border-radius: 20px;">
                👥 團隊協作空間邀請
              </div>
            </td>
          </tr>

          <!-- 卡片主體內容 -->
          <tr>
            <td style="padding: 32px 32px 24px 32px; text-align: center;">
              <h1 style="margin: 0 0 12px 0; font-size: 22px; font-weight: 600; line-height: 1.4; color: #f8fafc;">
                你已受邀加入協同工作區
              </h1>
              <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #8b949e;">
                <strong style="color: #f8fafc;">%s</strong> 邀請你一起在 Nraft.do 共同編輯、組織筆記並協同規劃。
              </p>

              <!-- 工作區資訊卡片 -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%%" style="background-color: #21262d; border: 1px solid #30363d; border-radius: 12px; margin-bottom: 28px;">
                <tr>
                  <td style="padding: 20px; text-align: center;">
                    <div style="font-size: 13px; font-weight: 500; color: #8b949e; margin-bottom: 6px;">目標工作區</div>
                    <div style="font-size: 22px; font-weight: 700; color: #ffffff; letter-spacing: -0.3px;">%s</div>
                    <div style="margin-top: 10px;">
                      <span style="display: inline-block; font-size: 12px; font-weight: 500; color: #38bdf8; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.25); padding: 3px 10px; border-radius: 6px;">
                        權限：%s
                      </span>
                    </div>
                  </td>
                </tr>
              </table>

              <!-- Magic Link 核心行動按鈕 (CTA) -->
              <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center" style="margin: 0 auto 16px auto;">
                <tr>
                  <td align="center" style="border-radius: 10px; background: #10b981; box-shadow: 0 4px 16px rgba(16, 185, 129, 0.35);">
                    <a href="%s" target="_blank" style="display: inline-block; padding: 14px 36px; font-size: 16px; font-weight: 600; color: #ffffff; text-decoration: none; border-radius: 10px; letter-spacing: 0.2px;">
                      立即進入工作區 ➔
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 0 0 24px 0; font-size: 13px; color: #8b949e; line-height: 1.5;">
                ✨ 此連結為專屬 <strong>Magic Link</strong>，點擊即可一鍵免密安全加入空間。<br>
                （連結有效期限為 7 天）
              </p>

              <!-- 備用純文字網址 -->
              <div style="text-align: left; background-color: #0d1117; border: 1px solid #21262d; border-radius: 8px; padding: 12px 14px; margin-top: 20px;">
                <div style="font-size: 11px; font-weight: 600; color: #8b949e; text-transform: uppercase; margin-bottom: 4px;">若按鈕無法點擊，請複製下方連結至瀏覽器：</div>
                <div style="font-size: 12px; color: #58a6ff; word-break: break-all; font-family: ui-monospace, SFMono-Regular, monospace;">
                  <a href="%s" style="color: #58a6ff; text-decoration: none;">%s</a>
                </div>
              </div>
            </td>
          </tr>

          <!-- 頁腳安全說明 -->
          <tr>
            <td style="padding: 20px 32px; background-color: #0d1117; border-top: 1px solid #21262d; text-align: center;">
              <p style="margin: 0 0 6px 0; font-size: 12px; color: #484f58;">
                本邀請信由 Nraft.do 系統自動寄發。如果您不認識邀請者或未預期此信件，請直接忽略。
              </p>
              <p style="margin: 0; font-size: 12px; color: #484f58;">
                © 2026 Nraft.do. 極致流暢的知識庫與雙向卡片筆記編輯器.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
		escapedSubject,
		inviterDisplay,
		wsDisplay,
		roleLabel,
		escapedMagicLink,
		escapedMagicLink,
		escapedMagicLink,
	)

	return subject, htmlBody
}

func parseSafeRecipientEmail(raw string) (string, error) {
	if strings.ContainsAny(raw, "\r\n\x00") {
		return "", fmt.Errorf("收件人 Email 含非法換行或控制字元")
	}
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	if trimmed == "" {
		return "", fmt.Errorf("收件人 Email 不得為空")
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr == nil || strings.TrimSpace(addr.Address) == "" {
		return "", fmt.Errorf("無效的收件人 Email 格式")
	}
	if strings.ContainsAny(addr.Address, "\r\n\x00") || !strings.EqualFold(addr.Address, trimmed) {
		return "", fmt.Errorf("無效的收件人 Email 格式")
	}
	return strings.ToLower(strings.TrimSpace(addr.Address)), nil
}

func parseSafeFromAddress(raw string) (headerFrom string, envelopeFrom string, err error) {
	if strings.ContainsAny(raw, "\r\n\x00") {
		return "", "", fmt.Errorf("寄件人設定含非法換行或控制字元")
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		trimmed = "Nraft.do 團隊 <invitations@nraft.do>"
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr == nil || strings.TrimSpace(addr.Address) == "" {
		return "", "", fmt.Errorf("無效的寄件人 Email 格式: %w", err)
	}
	if strings.ContainsAny(addr.Address, "\r\n\x00") {
		return "", "", fmt.Errorf("無效的寄件人地址")
	}
	return trimmed, addr.Address, nil
}

func (m *Mailer) sendViaSMTPWithContext(ctx context.Context, envelopeFrom, toEmail string, msg []byte) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
	}
	deadline, _ := ctx.Deadline()

	addr := fmt.Sprintf("%s:%d", m.SMTPHost, m.SMTPPort)
	netDialer := &net.Dialer{Timeout: 10 * time.Second}
	tlsConfig := &tls.Config{
		ServerName: m.SMTPHost,
		MinVersion: tls.VersionTLS12,
	}

	var conn net.Conn
	var err error
	if m.SMTPPort == 465 {
		tlsDialer := &tls.Dialer{
			NetDialer: netDialer,
			Config:    tlsConfig,
		}
		conn, err = tlsDialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			return fmt.Errorf("連線 SMTP (TLS 465) 失敗: %w", err)
		}
	} else {
		conn, err = netDialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			return fmt.Errorf("連線 SMTP 失敗: %w", err)
		}
	}
	defer conn.Close()

	if !deadline.IsZero() {
		_ = conn.SetDeadline(deadline)
	}

	c, err := smtp.NewClient(conn, m.SMTPHost)
	if err != nil {
		return fmt.Errorf("建立 SMTP 客戶端失敗: %w", err)
	}
	defer c.Close()

	if m.SMTPPort != 465 {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err = c.StartTLS(tlsConfig); err != nil {
				return fmt.Errorf("SMTP STARTTLS 交握失敗: %w", err)
			}
		} else if !isLoopbackSMTPHost(m.SMTPHost) {
			return fmt.Errorf("遠端 SMTP 伺服器 %s:%d 不支援 STARTTLS，拒絕明文傳送", m.SMTPHost, m.SMTPPort)
		}
	}

	if m.SMTPUser != "" && m.SMTPPass != "" {
		auth := smtp.PlainAuth("", m.SMTPUser, m.SMTPPass, m.SMTPHost)
		if err = c.Auth(auth); err != nil {
			return fmt.Errorf("SMTP 認證失敗: %w", err)
		}
	}

	if err = c.Mail(envelopeFrom); err != nil {
		return fmt.Errorf("SMTP MAIL FROM 失敗: %w", err)
	}
	if err = c.Rcpt(toEmail); err != nil {
		return fmt.Errorf("SMTP RCPT TO 失敗: %w", err)
	}
	w, err := c.Data()
	if err != nil {
		return fmt.Errorf("SMTP DATA 失敗: %w", err)
	}
	if _, err = w.Write(msg); err != nil {
		return fmt.Errorf("寫入郵件內容失敗: %w", err)
	}
	if err = w.Close(); err != nil {
		return fmt.Errorf("結束郵件傳輸失敗: %w", err)
	}
	_ = c.Quit()
	return nil
}

// SendInviteEmail 發送工作區邀請真實郵件（自動路由 Resend API 或 SMTP 傳輸）
func (m *Mailer) SendInviteEmail(ctx context.Context, data InviteEmailData, toEmail string) error {
	safeTo, err := parseSafeRecipientEmail(toEmail)
	if err != nil {
		return err
	}
	headerFrom, envelopeFrom, err := parseSafeFromAddress(m.SMTPFrom)
	if err != nil {
		return err
	}

	subject, htmlBody := BuildInviteEmailHTML(data)

	// 1. 優先使用 Resend REST API (若配置了 RESEND_API_KEY)
	if m.ResendAPIKey != "" {
		payload := map[string]interface{}{
			"from":    headerFrom,
			"to":      []string{safeTo},
			"subject": subject,
			"html":    htmlBody,
		}
		bodyBytes, _ := json.Marshal(payload)

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.resend.com/emails", bytes.NewReader(bodyBytes))
		if err != nil {
			return fmt.Errorf("建立 Resend 請求失敗: %w", err)
		}
		req.Header.Set("Authorization", "Bearer "+m.ResendAPIKey)
		req.Header.Set("Content-Type", "application/json")

		httpClient := m.HTTPClient
		if httpClient == nil {
			httpClient = &http.Client{Timeout: 10 * time.Second}
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			return fmt.Errorf("呼叫 Resend API 失敗: %w", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			log.Printf("[Nraft.do Mailer] 🚀 已透過 Resend API 成功發送邀請信至 %s", safeTo)
			return nil
		}
		respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 8*1024))
		log.Printf("[Nraft.do Mailer] ⚠️ Resend 回應非 2xx (status=%d): %s", resp.StatusCode, string(respBytes))
	}

	// 2. 備選使用標準 SMTP (若配置了 SMTP_HOST)
	if m.SMTPHost != "" {
		var msg bytes.Buffer
		msg.WriteString("From: " + headerFrom + "\r\n")
		msg.WriteString("To: " + safeTo + "\r\n")
		msg.WriteString("Subject: =?UTF-8?B?" + base64.StdEncoding.EncodeToString([]byte(subject)) + "?=\r\n")
		msg.WriteString("MIME-Version: 1.0\r\n")
		msg.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
		msg.WriteString("\r\n")
		msg.WriteString(htmlBody)

		if err := m.sendViaSMTPWithContext(ctx, envelopeFrom, safeTo, msg.Bytes()); err != nil {
			return err
		}
		log.Printf("[Nraft.do Mailer] 🚀 已透過 SMTP (Port %d) 成功發送邀請信至 %s", m.SMTPPort, safeTo)
		return nil
	}

	// 3. 若皆未配置，記錄日誌（絕不明文輸出敏感 Magic Link Token）並返回指示
	log.Printf("[Nraft.do Mailer] ℹ️ 未檢測到 RESEND_API_KEY 或 SMTP_HOST，無法寄送邀請信（收件人: %s，工作區: %s）", safeTo, sanitizeHeaderText(data.WorkspaceName))
	return fmt.Errorf("伺服器尚未配置 RESEND_API_KEY 或 SMTP_HOST 郵件外送服務")
}
