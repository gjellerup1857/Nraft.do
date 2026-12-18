package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
)

// LinkPreviewHandler 負責安全抓取外部網頁的 Open Graph / HTML Metadata 預覽資訊
// 嚴格執行 SSRF 防護（阻斷非 http/https、內網 IP、Link-Local、Loopback 與 DNS Rebinding），並支援安全重導向驗證
type LinkPreviewHandler struct {
	AllowLoopbackForTest bool
}

// LinkPreviewResult 回傳給前端連結卡片的結構化網頁預覽資訊
type LinkPreviewResult struct {
	URL         string `json:"url"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Image       string `json:"image,omitempty"`
	Favicon     string `json:"favicon,omitempty"`
	SiteName    string `json:"siteName,omitempty"`
	Fetched     bool   `json:"fetched"`
	Error       string `json:"error,omitempty"`
}

const (
	linkPreviewMaxBodyBytes = 512 * 1024 // 僅讀取前 512KB，足以覆蓋所有 <head> Metadata 並避免記憶體耗盡
	linkPreviewTimeout      = 6 * time.Second
	linkPreviewMaxRedirects = 5
)

var (
	reHeadCloseTag = regexp.MustCompile(`(?is)</head\s*>`)
	reTitleTag     = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reMetaTag      = regexp.MustCompile(`(?is)<meta\b[^>]*>`)
	reLinkTag      = regexp.MustCompile(`(?is)<link\b[^>]*>`)
	reHTMLAttr     = regexp.MustCompile(`(?is)([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + `]+))`)
	reWhitespace   = regexp.MustCompile(`\s+`)
)

// ValidatePreviewURL 執行嚴格 SSRF 檢核，拒絕非法協定、內網主機、Cloud Metadata 與私有 IP
func (h *LinkPreviewHandler) ValidatePreviewURL(rawURL string) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, fmt.Errorf("連結網址不得為空")
	}
	if len(trimmed) > 4096 {
		return nil, fmt.Errorf("連結網址長度超出上限")
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return nil, fmt.Errorf("連結網址包含非法控制字元")
		}
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("無效的網址格式")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("僅允許 http 或 https 網頁連結，拒絕 %s", parsed.Scheme)
	}
	host := strings.TrimSpace(parsed.Hostname())
	if host == "" {
		return nil, fmt.Errorf("網址缺少有效的主機名稱")
	}
	lowerHost := strings.ToLower(host)
	if lowerHost == "metadata.google.internal" ||
		lowerHost == "metadata" ||
		strings.HasSuffix(lowerHost, ".internal") ||
		strings.HasSuffix(lowerHost, ".local") {
		return nil, fmt.Errorf("SSRF 防護：禁止存取內部主機名稱 (%s)", host)
	}
	if !h.AllowLoopbackForTest && (lowerHost == "localhost" || strings.HasSuffix(lowerHost, ".localhost")) {
		return nil, fmt.Errorf("SSRF 防護：禁止存取 localhost 位址")
	}

	if parsedIP := net.ParseIP(host); parsedIP != nil {
		if err := h.validatePreviewTargetIP(parsedIP); err != nil {
			return nil, err
		}
	}

	return parsed, nil
}

func (h *LinkPreviewHandler) validatePreviewTargetIP(ip net.IP) error {
	if ip == nil {
		return fmt.Errorf("無效的 IP 位址")
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return fmt.Errorf("無效的 IP 位址 (%s)", ip.String())
	}
	addr = addr.Unmap()
	if h.AllowLoopbackForTest && addr.IsLoopback() {
		return nil
	}
	if addr.IsUnspecified() {
		return fmt.Errorf("SSRF 防護：禁止存取未指定位址 (%s)", addr.String())
	}
	if addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() {
		return fmt.Errorf("SSRF 防護：禁止存取 Link-Local / Cloud Metadata 位址 (%s)", addr.String())
	}
	if addr.IsPrivate() {
		return fmt.Errorf("SSRF 防護：禁止存取私有內網位址 (%s)", addr.String())
	}
	if addr.IsMulticast() || addr.IsInterfaceLocalMulticast() {
		return fmt.Errorf("SSRF 防護：禁止存取 Multicast 位址 (%s)", addr.String())
	}
	if addr.IsLoopback() {
		return fmt.Errorf("SSRF 防護：禁止存取 Loopback 本機位址 (%s)", addr.String())
	}
	// 額外封鎖 CGNAT (100.64.0.0/10)、保留網段 (0.0.0.0/8) 與其餘非公網 IP
	if ip4 := ip.To4(); ip4 != nil {
		if ip4[0] == 0 {
			return fmt.Errorf("SSRF 防護：禁止存取保留位址 (%s)", ip4.String())
		}
		if ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
			return fmt.Errorf("SSRF 防護：禁止存取共享位址空間 (%s)", ip4.String())
		}
	}
	if isNonPublicIP(ip) {
		return fmt.Errorf("SSRF 防護：禁止存取非公網保留位址 (%s)", addr.String())
	}
	return nil
}

func (h *LinkPreviewHandler) newSafePreviewClient() (*http.Client, *http.Transport) {
	dialer := &net.Dialer{
		Timeout:   4 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	safeTransport := &http.Transport{
		DialContext: func(dialCtx context.Context, network, addr string) (net.Conn, error) {
			host, port, splitErr := net.SplitHostPort(addr)
			if splitErr != nil {
				return nil, fmt.Errorf("無效的連線目標位址: %v", splitErr)
			}
			var ips []net.IP
			if parsedIP := net.ParseIP(host); parsedIP != nil {
				ips = []net.IP{parsedIP}
			} else {
				resolved, lookupErr := net.DefaultResolver.LookupIP(dialCtx, "ip", host)
				if lookupErr != nil || len(resolved) == 0 {
					return nil, fmt.Errorf("無法解析目標主機 IP (%s)", host)
				}
				ips = resolved
			}
			for _, ip := range ips {
				if ipErr := h.validatePreviewTargetIP(ip); ipErr != nil {
					return nil, ipErr
				}
			}
			var lastErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(dialCtx, network, net.JoinHostPort(ip.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
			}
			if lastErr != nil {
				return nil, lastErr
			}
			return nil, fmt.Errorf("無法連線至目標主機 (%s)", host)
		},
	}

	client := &http.Client{
		Timeout:   linkPreviewTimeout,
		Transport: safeTransport,
		CheckRedirect: func(redirectReq *http.Request, via []*http.Request) error {
			if len(via) >= linkPreviewMaxRedirects {
				return errors.New("重導向次數過多")
			}
			redirectReq.Header.Del("Authorization")
			redirectReq.Header.Del("Cookie")
			if _, vErr := h.ValidatePreviewURL(redirectReq.URL.String()); vErr != nil {
				return vErr
			}
			return nil
		},
	}
	return client, safeTransport
}

// FetchSafePublicPage 執行嚴格 SSRF 防護並安全抓取公開網頁內容（防 DNS Rebinding、6 秒逾時、最多 5 次逐跳重導向驗證與位元組上限）
func (h *LinkPreviewHandler) FetchSafePublicPage(ctx context.Context, rawURL string, maxBytes int64) (body []byte, finalURL string, statusCode int, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if maxBytes <= 0 {
		maxBytes = linkPreviewMaxBodyBytes
	}

	validatedURL, err := h.ValidatePreviewURL(rawURL)
	if err != nil {
		return nil, "", 0, err
	}

	reqCtx, cancel := context.WithTimeout(ctx, linkPreviewTimeout)
	defer cancel()

	client, safeTransport := h.newSafePreviewClient()
	defer safeTransport.CloseIdleConnections()

	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, validatedURL.String(), nil)
	if err != nil {
		return nil, "", 0, err
	}
	httpReq.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 NraftLinkPreview/1.0")
	httpReq.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	httpReq.Header.Set("Accept-Language", "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7")

	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, "", 0, err
	}
	defer resp.Body.Close()

	resolvedURL := validatedURL.String()
	if resp.Request != nil && resp.Request.URL != nil {
		resolvedURL = resp.Request.URL.String()
	}

	bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	if readErr != nil && len(bodyBytes) == 0 {
		return nil, resolvedURL, resp.StatusCode, readErr
	}
	return bodyBytes, resolvedURL, resp.StatusCode, nil
}

// FetchPreview 抓取指定網頁的標題、摘要、封面圖與 Favicon (POST /api/v1/link-preview)
func (h *LinkPreviewHandler) FetchPreview(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&req); err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"error": "無效的請求格式"})
		return
	}

	validatedURL, err := h.ValidatePreviewURL(req.URL)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"error": err.Error()})
		return
	}

	fallback := buildFallbackLinkPreview(validatedURL)

	ctx, cancel := context.WithTimeout(r.Context(), linkPreviewTimeout)
	defer cancel()

	client, safeTransport := h.newSafePreviewClient()
	defer safeTransport.CloseIdleConnections()

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, validatedURL.String(), nil)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": fallback})
		return
	}
	httpReq.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 NraftLinkPreview/1.0")
	httpReq.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	httpReq.Header.Set("Accept-Language", "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7")

	resp, err := client.Do(httpReq)
	if err != nil {
		// 若重導向或連線命中 SSRF 防護，以 400 明確拒絕
		if strings.Contains(err.Error(), "SSRF 防護") {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"error": err.Error()})
			return
		}
		fallback.Error = "無法連線至目標網頁，已使用網址預設顯示"
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": fallback})
		return
	}
	defer resp.Body.Close()

	finalURL := validatedURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL
	}

	if resp.StatusCode >= 400 {
		fallback.Error = fmt.Sprintf("目標網站回傳狀態碼 %d，已使用網址預設顯示", resp.StatusCode)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": fallback})
		return
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "image/") {
		res := buildFallbackLinkPreview(validatedURL)
		res.Image = validatedURL.String()
		res.Fetched = true
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": res})
		return
	}
	if ct != "" && !strings.Contains(ct, "text/html") && !strings.Contains(ct, "application/xhtml") && !strings.Contains(ct, "text/plain") {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		res := buildFallbackLinkPreview(validatedURL)
		res.Fetched = true
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": res})
		return
	}

	bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, linkPreviewMaxBodyBytes))
	if readErr != nil && len(bodyBytes) == 0 {
		fallback.Error = "讀取目標網頁內容失敗"
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 0, "data": fallback})
		return
	}

	parsedMeta := parseHTMLMetadata(string(bodyBytes), finalURL)
	result := LinkPreviewResult{
		URL:         validatedURL.String(),
		Title:       parsedMeta.Title,
		Description: parsedMeta.Description,
		Image:       parsedMeta.Image,
		Favicon:     parsedMeta.Favicon,
		SiteName:    parsedMeta.SiteName,
		Fetched:     true,
	}
	if result.Title == "" {
		result.Title = fallback.Title
	}
	if result.Favicon == "" {
		result.Favicon = fallback.Favicon
	}
	if result.SiteName == "" {
		result.SiteName = fallback.SiteName
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": result,
	})
}

func buildFallbackLinkPreview(u *url.URL) LinkPreviewResult {
	host := u.Hostname()
	displayHost := strings.TrimPrefix(host, "www.")
	title := displayHost
	if trimmedPath := strings.Trim(u.Path, "/"); trimmedPath != "" {
		lastSeg := path.Base(trimmedPath)
		if decoded, err := url.PathUnescape(lastSeg); err == nil && strings.TrimSpace(decoded) != "" {
			lastSeg = decoded
		}
		if len([]rune(lastSeg)) > 2 && len([]rune(lastSeg)) <= 80 && lastSeg != "index.html" {
			title = displayHost + " — " + lastSeg
		}
	}
	favicon := ""
	if u.Scheme != "" && u.Host != "" {
		favicon = fmt.Sprintf("%s://%s/favicon.ico", u.Scheme, u.Host)
	}
	return LinkPreviewResult{
		URL:      u.String(),
		Title:    title,
		SiteName: displayHost,
		Favicon:  favicon,
		Fetched:  false,
	}
}

type parsedHTMLMeta struct {
	Title       string
	Description string
	Image       string
	Favicon     string
	SiteName    string
}

func parseHTMLMetadata(rawHTML string, baseURL *url.URL) parsedHTMLMeta {
	// 優先聚焦於 </head> 之前以提升效能與避免抓到正文雜訊；若無 </head> 則掃描全文（上限已由 MaxBody 保護）
	scope := rawHTML
	if loc := reHeadCloseTag.FindStringIndex(rawHTML); loc != nil && loc[1] > 0 {
		scope = rawHTML[:loc[1]]
	}

	var (
		ogTitle, twTitle, htmlTitle string
		ogDesc, twDesc, metaDesc    string
		ogImage, ogImageSec, twImg  string
		ogSiteName                  string
		appleIcon, iconHref         string
	)

	if m := reTitleTag.FindStringSubmatch(scope); len(m) >= 2 {
		htmlTitle = sanitizePreviewText(m[1], 240)
	}

	for _, tag := range reMetaTag.FindAllString(scope, -1) {
		attrs := parseTagAttrs(tag)
		content := attrs["content"]
		if content == "" {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(attrs["property"]))
		if key == "" {
			key = strings.ToLower(strings.TrimSpace(attrs["name"]))
		}
		switch key {
		case "og:title":
			if ogTitle == "" {
				ogTitle = sanitizePreviewText(content, 240)
			}
		case "twitter:title":
			if twTitle == "" {
				twTitle = sanitizePreviewText(content, 240)
			}
		case "og:description":
			if ogDesc == "" {
				ogDesc = sanitizePreviewText(content, 500)
			}
		case "twitter:description":
			if twDesc == "" {
				twDesc = sanitizePreviewText(content, 500)
			}
		case "description":
			if metaDesc == "" {
				metaDesc = sanitizePreviewText(content, 500)
			}
		case "og:image:secure_url":
			if ogImageSec == "" {
				ogImageSec = resolveSafeAbsoluteHTTPURL(baseURL, content)
			}
		case "og:image", "og:image:url":
			if ogImage == "" {
				ogImage = resolveSafeAbsoluteHTTPURL(baseURL, content)
			}
		case "twitter:image", "twitter:image:src":
			if twImg == "" {
				twImg = resolveSafeAbsoluteHTTPURL(baseURL, content)
			}
		case "og:site_name":
			if ogSiteName == "" {
				ogSiteName = sanitizePreviewText(content, 120)
			}
		}
	}

	for _, tag := range reLinkTag.FindAllString(scope, -1) {
		attrs := parseTagAttrs(tag)
		rel := strings.ToLower(strings.TrimSpace(attrs["rel"]))
		href := strings.TrimSpace(attrs["href"])
		if rel == "" || href == "" {
			continue
		}
		tokens := strings.Fields(rel)
		isApple := false
		isIcon := false
		for _, tok := range tokens {
			if tok == "apple-touch-icon" || tok == "apple-touch-icon-precomposed" {
				isApple = true
			} else if tok == "icon" {
				isIcon = true
			}
		}
		if isApple && appleIcon == "" {
			appleIcon = resolveSafeAbsoluteHTTPURL(baseURL, href)
		} else if isIcon && iconHref == "" {
			iconHref = resolveSafeAbsoluteHTTPURL(baseURL, href)
		}
	}

	title := firstNonEmpty(ogTitle, twTitle, htmlTitle)
	desc := firstNonEmpty(ogDesc, twDesc, metaDesc)
	img := firstNonEmpty(ogImageSec, ogImage, twImg)
	fav := firstNonEmpty(iconHref, appleIcon)
	if fav == "" && baseURL != nil && baseURL.Scheme != "" && baseURL.Host != "" {
		fav = fmt.Sprintf("%s://%s/favicon.ico", baseURL.Scheme, baseURL.Host)
	}

	return parsedHTMLMeta{
		Title:       title,
		Description: desc,
		Image:       img,
		Favicon:     fav,
		SiteName:    ogSiteName,
	}
}

func parseTagAttrs(tag string) map[string]string {
	attrs := make(map[string]string)
	matches := reHTMLAttr.FindAllStringSubmatch(tag, -1)
	for _, m := range matches {
		name := strings.ToLower(strings.TrimSpace(m[1]))
		val := m[2]
		if val == "" && m[3] != "" {
			val = m[3]
		} else if val == "" && m[4] != "" {
			val = m[4]
		}
		if name != "" {
			attrs[name] = html.UnescapeString(strings.TrimSpace(val))
		}
	}
	return attrs
}

func sanitizePreviewText(raw string, maxRunes int) string {
	unescaped := html.UnescapeString(raw)
	collapsed := strings.TrimSpace(reWhitespace.ReplaceAllString(unescaped, " "))
	runes := []rune(collapsed)
	if maxRunes > 0 && len(runes) > maxRunes {
		return string(runes[:maxRunes])
	}
	return collapsed
}

func resolveSafeAbsoluteHTTPURL(baseURL *url.URL, rawRef string) string {
	trimmed := strings.TrimSpace(html.UnescapeString(rawRef))
	if trimmed == "" || len(trimmed) > 4096 {
		return ""
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return ""
		}
	}
	ref, err := url.Parse(trimmed)
	if err != nil {
		return ""
	}
	var resolved *url.URL
	if baseURL != nil {
		resolved = baseURL.ResolveReference(ref)
	} else {
		resolved = ref
	}
	if resolved == nil {
		return ""
	}
	scheme := strings.ToLower(resolved.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	if strings.TrimSpace(resolved.Host) == "" {
		return ""
	}
	return resolved.String()
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
