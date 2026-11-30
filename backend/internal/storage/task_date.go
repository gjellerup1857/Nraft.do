package storage

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"nraft.do/backend/internal/model"
)

var (
	reISODate        = regexp.MustCompile(`\b(\d{4})-(\d{2})-(\d{2})\b`)
	reSlashDate      = regexp.MustCompile(`\b(\d{4})/(\d{1,2})/(\d{1,2})\b`)
	reChineseMonthDay = regexp.MustCompile(`(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日號]`)
	reChineseWeekday = regexp.MustCompile(`(下)?(?:星期|禮拜|礼拜|週|周)([一二三四五六日天])`)
)

// NormalizeTimestampMs 統一將秒級或毫秒級 Unix 時間戳正規化為毫秒。
func NormalizeTimestampMs(ts, fallbackMs int64) int64 {
	if ts <= 0 {
		return fallbackMs
	}
	if ts < 1_000_000_000_000 {
		return ts * 1000
	}
	return ts
}

// IsValidISODate 檢查字串是否為嚴格 YYYY-MM-DD 合法日曆日期。
func IsValidISODate(s string) bool {
	trimmed := strings.TrimSpace(s)
	if len(trimmed) != 10 {
		return false
	}
	t, err := time.Parse("2006-01-02", trimmed)
	if err != nil {
		return false
	}
	return t.Format("2006-01-02") == trimmed
}

func makeValidISO(year, month, day int) string {
	if year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 {
		return ""
	}
	t := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	if t.Year() != year || int(t.Month()) != month || t.Day() != day {
		return ""
	}
	return t.Format("2006-01-02")
}

// ResolveDeterministicISO 以確定性基準日 baseMs（doc.CreatedAt，fallback doc.UpdatedAt）
// 將標準 ISO、中文日期（如 "11月26日 星期四"）、相對日期（"今天"、"明天"）
// 或模糊中文星期字串（如 "星期四"、"週二"、"下週一"）換算為固定 YYYY-MM-DD，絕不隨系統當前日期飄移。
func ResolveDeterministicISO(raw string, baseMs int64) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}

	// 1. 優先匹配標準 YYYY-MM-DD
	if m := reISODate.FindStringSubmatch(s); len(m) == 4 {
		y, _ := strconv.Atoi(m[1])
		mo, _ := strconv.Atoi(m[2])
		d, _ := strconv.Atoi(m[3])
		if iso := makeValidISO(y, mo, d); iso != "" {
			return iso
		}
	}

	// 2. 匹配 YYYY/MM/DD
	if m := reSlashDate.FindStringSubmatch(s); len(m) == 4 {
		y, _ := strconv.Atoi(m[1])
		mo, _ := strconv.Atoi(m[2])
		d, _ := strconv.Atoi(m[3])
		if iso := makeValidISO(y, mo, d); iso != "" {
			return iso
		}
	}

	normBaseMs := NormalizeTimestampMs(baseMs, 0)
	var baseDate time.Time
	if normBaseMs > 0 {
		t := time.UnixMilli(normBaseMs).UTC()
		baseDate = time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
	} else {
		// 僅在無任何時間戳時退回固定基準日（不隨系統時間飄移）
		baseDate = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	}

	// 3. 匹配中文「[YYYY年]M月D日」
	if m := reChineseMonthDay.FindStringSubmatch(s); len(m) == 4 {
		y := baseDate.Year()
		if m[1] != "" {
			y, _ = strconv.Atoi(m[1])
		}
		mo, _ := strconv.Atoi(m[2])
		d, _ := strconv.Atoi(m[3])
		if iso := makeValidISO(y, mo, d); iso != "" {
			return iso
		}
	}

	// 4. 相對中文/英文關鍵字（以 baseDate 為基準，確定性不飄移）
	lower := strings.ToLower(s)
	switch {
	case s == "今天" || s == "今日" || lower == "today":
		return baseDate.Format("2006-01-02")
	case s == "明天" || s == "明日" || lower == "tomorrow":
		return baseDate.AddDate(0, 0, 1).Format("2006-01-02")
	case s == "後天" || s == "后天":
		return baseDate.AddDate(0, 0, 2).Format("2006-01-02")
	case s == "昨天" || s == "昨日" || lower == "yesterday":
		return baseDate.AddDate(0, 0, -1).Format("2006-01-02")
	}

	// 5. 模糊中文星期（如「星期四」、「週三」、「下週一」）：自 baseDate 往後找最近一個該星期幾
	if m := reChineseWeekday.FindStringSubmatch(s); len(m) == 3 {
		isNext := m[1] == "下"
		var targetWD time.Weekday
		switch m[2] {
		case "日", "天":
			targetWD = time.Sunday
		case "一":
			targetWD = time.Monday
		case "二":
			targetWD = time.Tuesday
		case "三":
			targetWD = time.Wednesday
		case "四":
			targetWD = time.Thursday
		case "五":
			targetWD = time.Friday
		case "六":
			targetWD = time.Saturday
		default:
			return ""
		}
		delta := (int(targetWD) - int(baseDate.Weekday()) + 7) % 7
		if isNext {
			// 「下週X」固定往後順延至下一週的對應星期幾
			daysSinceMonday := (int(baseDate.Weekday()) + 6) % 7
			nextMonday := baseDate.AddDate(0, 0, 7-daysSinceMonday)
			targetOffsetFromMonday := (int(targetWD) + 6) % 7
			return nextMonday.AddDate(0, 0, targetOffsetFromMonday).Format("2006-01-02")
		}
		return baseDate.AddDate(0, 0, delta).Format("2006-01-02")
	}

	return ""
}

// ParseReminderTimestampMs 嘗試將舊版 TaskReminder 字串解析為 UTC Unix ms。
func ParseReminderTimestampMs(raw string) int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	if n, err := strconv.ParseInt(s, 10, 64); err == nil && n > 0 {
		return NormalizeTimestampMs(n, 0)
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05",
		"2006-01-02T15:04",
		"2006-01-02 15:04:05",
		"2006-01-02 15:04",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

// DocBaseTimestampMs 取得確定性基準時間戳：優先 doc.CreatedAt，否則 fallback doc.UpdatedAt。
func DocBaseTimestampMs(doc model.Document) int64 {
	if doc.CreatedAt > 0 {
		return NormalizeTimestampMs(doc.CreatedAt, 0)
	}
	if doc.UpdatedAt > 0 {
		return NormalizeTimestampMs(doc.UpdatedAt, 0)
	}
	return 0
}

// InferDailyDateFromDoc 從 DailyDate 或標題推算每日筆記標準 YYYY-MM-DD 日期。
func InferDailyDateFromDoc(doc model.Document) string {
	if IsValidISODate(doc.DailyDate) {
		return strings.TrimSpace(doc.DailyDate)
	}
	if doc.IsTask || doc.IsSubDoc {
		return ""
	}
	title := strings.TrimSpace(doc.Title)
	if title == "" {
		return ""
	}
	// 僅當標題明確包含完整日期格式（YYYY-MM-DD 或 M月D日）才推斷為每日筆記
	if reISODate.MatchString(title) || reChineseMonthDay.MatchString(title) {
		return ResolveDeterministicISO(title, DocBaseTimestampMs(doc))
	}
	return ""
}

// DateMentionRow 代表文檔區塊內提及的日期索引紀錄
type DateMentionRow struct {
	TargetDate  string
	SourceDocID string
	BlockID     string
	Snippet     string
}

// ExtractDateMentions 從文件區塊萃取 YYYY-MM-DD 日期提及。
func ExtractDateMentions(doc model.Document) []DateMentionRow {
	var rows []DateMentionRow
	seen := make(map[string]bool)
	for _, blk := range doc.Blocks {
		if strings.TrimSpace(blk.Content) == "" || blk.ID == "" {
			continue
		}
		matches := reISODate.FindAllString(blk.Content, -1)
		if len(matches) == 0 {
			continue
		}
		snippet := strings.TrimSpace(blk.Content)
		if runes := []rune(snippet); len(runes) > 120 {
			snippet = string(runes[:120]) + "..."
		}
		for _, m := range matches {
			if !IsValidISODate(m) {
				continue
			}
			k := fmt.Sprintf("%s::%s", m, blk.ID)
			if seen[k] {
				continue
			}
			seen[k] = true
			rows = append(rows, DateMentionRow{
				TargetDate:  m,
				SourceDocID: doc.ID,
				BlockID:     blk.ID,
				Snippet:     snippet,
			})
		}
	}
	return rows
}
