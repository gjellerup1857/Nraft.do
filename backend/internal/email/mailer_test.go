package email

import (
	"bufio"
	"context"
	"net"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestBuildInviteEmailHTML(t *testing.T) {
	data := InviteEmailData{
		InviterName:   "耘子",
		InviterEmail:  "rebeccajessica1989@gmail.com",
		WorkspaceName: "💻 研發小組",
		Role:          "editor",
		MagicLink:     "https://nraft-docs-rebecca.fly.dev/invite?token=mock-token-xyz-123",
	}

	subject, htmlBody := BuildInviteEmailHTML(data)

	// 1. 驗證標題
	expectedSubject := "耘子 邀請你加入 Nraft.do 工作區「💻 研發小組」"
	if subject != expectedSubject {
		t.Errorf("標題不正確，預期: %s，實際為: %s", expectedSubject, subject)
	}

	// 2. 驗證信件關鍵元素
	if !strings.Contains(htmlBody, "💻 研發小組") {
		t.Errorf("信件內容缺少工作區名稱")
	}
	if !strings.Contains(htmlBody, "可編輯修改 (Editor)") {
		t.Errorf("信件內容缺少權限角色說明")
	}
	if !strings.Contains(htmlBody, "https://nraft-docs-rebecca.fly.dev/invite?token=mock-token-xyz-123") {
		t.Errorf("信件內容缺少 Magic Link 網址")
	}
	if !strings.Contains(htmlBody, "立即進入工作區 ➔") {
		t.Errorf("信件內容缺少 Magic Link 按鈕")
	}
	if !strings.Contains(htmlBody, "7 天") {
		t.Errorf("信件內容缺少有效期說明")
	}
}

func TestMailer_RejectsCRLFInjectionAndUsesBareMailFromWithContextTimeout(t *testing.T) {
	data := InviteEmailData{
		InviterName:   "Owner",
		InviterEmail:  "owner@example.com",
		WorkspaceName: "研發小組",
		Role:          "editor",
		MagicLink:     "https://nraft.do/invite?token=abc",
	}

	// 1. 拒絕含 CRLF 標頭注入之收件人 Email
	m := &Mailer{
		SMTPHost: "127.0.0.1",
		SMTPPort: 2525,
		SMTPFrom: "Nraft.do 團隊 <invitations@nraft.do>",
	}
	if err := m.SendInviteEmail(context.Background(), data, "victim@example.com\r\nBcc: attacker@evil.com"); err == nil {
		t.Fatalf("預期拒絕含 CRLF 注入的收件人信箱")
	}

	// 2. 本地 Mock SMTP 驗證 MAIL FROM 使用純信箱地址（不含顯示名稱）
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("監聽本地 mock SMTP 失敗: %v", err)
	}
	defer ln.Close()

	capturedMailFrom := make(chan string, 1)
	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer conn.Close()
		_, _ = conn.Write([]byte("220 mock.smtp ESMTP\r\n"))
		reader := bufio.NewReader(conn)
		inData := false
		for {
			line, readErr := reader.ReadString('\n')
			if readErr != nil {
				return
			}
			trim := strings.TrimSpace(line)
			if inData {
				if trim == "." {
					inData = false
					_, _ = conn.Write([]byte("250 OK queued\r\n"))
				}
				continue
			}
			upper := strings.ToUpper(trim)
			switch {
			case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
				_, _ = conn.Write([]byte("250-mock.smtp\r\n250 SIZE 10485760\r\n"))
			case strings.HasPrefix(upper, "MAIL FROM:"):
				capturedMailFrom <- trim
				_, _ = conn.Write([]byte("250 OK\r\n"))
			case strings.HasPrefix(upper, "RCPT TO:"):
				_, _ = conn.Write([]byte("250 OK\r\n"))
			case upper == "DATA":
				inData = true
				_, _ = conn.Write([]byte("354 End data with <CR><LF>.<CR><LF>\r\n"))
			case upper == "QUIT":
				_, _ = conn.Write([]byte("221 Bye\r\n"))
				return
			default:
				_, _ = conn.Write([]byte("250 OK\r\n"))
			}
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	mMock := &Mailer{
		SMTPHost: host,
		SMTPPort: port,
		SMTPFrom: "Nraft.do 團隊 <invitations@nraft.do>",
	}
	if err := mMock.SendInviteEmail(context.Background(), data, "member@example.com"); err != nil {
		t.Fatalf("本地 Mock SMTP 發信失敗: %v", err)
	}
	gotMailFrom := <-capturedMailFrom
	if gotMailFrom != "MAIL FROM:<invitations@nraft.do>" {
		t.Fatalf("MAIL FROM 必須為純信箱地址 <invitations@nraft.do>，實際: %q", gotMailFrom)
	}

	// 3. 驗證 SMTP 遵循 ctx 逾時，不會無限期阻塞
	hangLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("監聽卡死 mock SMTP 失敗: %v", err)
	}
	defer hangLn.Close()
	go func() {
		conn, acceptErr := hangLn.Accept()
		if acceptErr != nil {
			return
		}
		defer conn.Close()
		time.Sleep(2 * time.Second)
	}()

	hHost, hPortStr, _ := net.SplitHostPort(hangLn.Addr().String())
	hPort, _ := strconv.Atoi(hPortStr)
	mHang := &Mailer{
		SMTPHost: hHost,
		SMTPPort: hPort,
		SMTPFrom: "Nraft.do 團隊 <invitations@nraft.do>",
	}
	timeoutCtx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	start := time.Now()
	if err := mHang.SendInviteEmail(timeoutCtx, data, "member@example.com"); err == nil {
		t.Fatalf("預期逾時 SMTP 連線回傳錯誤")
	}
	if time.Since(start) > 1*time.Second {
		t.Fatalf("SMTP 逾時未遵循 ctx deadline，耗時過長: %v", time.Since(start))
	}
}
