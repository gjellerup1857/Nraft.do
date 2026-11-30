package handler

import (
	"strings"
	"testing"

	"nraft.do/backend/internal/model"
)

func TestBlocksToMarkdown_IncludesTableAndSkipsBlankParagraphs(t *testing.T) {
	blocks := []model.Block{
		{ID: "b1", Type: "heading", Content: "1. 功能目標", Meta: map[string]interface{}{"level": float64(2)}},
		{ID: "b2", Type: "paragraph", Content: "   "},
		{ID: "b3", Type: "paragraph", Content: "查詢分析資料"},
		{
			ID:   "b4",
			Type: "table",
			Meta: map[string]interface{}{
				"tableHeaders": []interface{}{"項目", "內容"},
				"tableRows": []interface{}{
					[]interface{}{"功能名稱", "自然語言查詢"},
					[]interface{}{"版本", "v0.1\n測試"},
				},
			},
		},
	}

	out := BlocksToMarkdown("自然語言查詢", blocks)

	if strings.Contains(out, "\n\n\n") {
		t.Fatalf("expected no triple newlines from blank paragraphs, got:\n%s", out)
	}
	wantTable := "| 項目 | 內容 |\n| --- | --- |\n| 功能名稱 | 自然語言查詢 |\n| 版本 | v0.1 測試 |"
	if !strings.Contains(out, wantTable) {
		t.Fatalf("expected markdown table in export output, got:\n%s", out)
	}
}
