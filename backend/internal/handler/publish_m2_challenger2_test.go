package handler

import (
	"strings"
	"testing"

	"nraft.do/backend/internal/model"
)

// TestChallenger2_M2_F12_PublishListRender 針對 Milestone M2 後端發布渲染進行獨立對抗挑戰
func TestChallenger2_M2_F12_PublishListRender(t *testing.T) {
	tests := []struct {
		name           string
		block          model.Block
		expectedTag    string
		expectedBullet string
		expectedStyle  string
		expectedText   string
	}{
		{
			name: "無縮排無序清單 (bullet, indent 0)",
			block: model.Block{
				ID:      "b-bullet-0",
				Type:    "list",
				Content: "無序列表第一項",
				Meta: map[string]interface{}{
					"ordered": false,
					"indent":  0,
				},
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style=""`,
			expectedText:   `<span>無序列表第一項</span>`,
		},
		{
			name: "帶縮排無序清單 (bullet, indent 2)",
			block: model.Block{
				ID:      "b-bullet-2",
				Type:    "list",
				Content: "縮排 2 級無序清單",
				Meta: map[string]interface{}{
					"ordered": false,
					"indent":  2,
				},
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style="padding-left: 48px;"`,
			expectedText:   `<span>縮排 2 級無序清單</span>`,
		},
		{
			name: "最大縮排無序清單 (bullet, indent 5)",
			block: model.Block{
				ID:      "b-bullet-5",
				Type:    "list",
				Content: "最大縮排 5 級",
				Meta: map[string]interface{}{
					"ordered": false,
					"indent":  5,
				},
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style="padding-left: 120px;"`,
			expectedText:   `<span>最大縮排 5 級</span>`,
		},
		{
			name: "標準有序清單 (ordered, orderIndex 1)",
			block: model.Block{
				ID:      "b-ordered-1",
				Type:    "list",
				Content: "第一步驟項目",
				Meta: map[string]interface{}{
					"ordered":    true,
					"orderIndex": 1,
					"indent":     0,
				},
			},
			expectedTag:    `class="list-item-ordered"`,
			expectedBullet: `<span>1.</span>`,
			expectedStyle:  `style=""`,
			expectedText:   `<span>第一步驟項目</span>`,
		},
		{
			name: "帶縮排有序清單 (ordered, orderIndex 3, indent 1)",
			block: model.Block{
				ID:      "b-ordered-3-indent-1",
				Type:    "list",
				Content: "子步驟第 3 項",
				Meta: map[string]interface{}{
					"ordered":    true,
					"orderIndex": 3,
					"indent":     1,
				},
			},
			expectedTag:    `class="list-item-ordered"`,
			expectedBullet: `<span>3.</span>`,
			expectedStyle:  `style="padding-left: 24px;"`,
			expectedText:   `<span>子步驟第 3 項</span>`,
		},
		{
			name: "float64 型別相容性 (JSON Unmarshal 預設型態)",
			block: model.Block{
				ID:      "b-float64",
				Type:    "list",
				Content: "JSON 浮點數型態測試",
				Meta: map[string]interface{}{
					"ordered":    true,
					"orderIndex": float64(4),
					"indent":     float64(3),
				},
			},
			expectedTag:    `class="list-item-ordered"`,
			expectedBullet: `<span>4.</span>`,
			expectedStyle:  `style="padding-left: 72px;"`,
			expectedText:   `<span>JSON 浮點數型態測試</span>`,
		},
		{
			name: "int64 與 int32 型別相容性",
			block: model.Block{
				ID:      "b-int-types",
				Type:    "list",
				Content: "整數型態測試",
				Meta: map[string]interface{}{
					"ordered":    true,
					"orderIndex": int32(7),
					"indent":     int64(4),
				},
			},
			expectedTag:    `class="list-item-ordered"`,
			expectedBullet: `<span>7.</span>`,
			expectedStyle:  `style="padding-left: 96px;"`,
			expectedText:   `<span>整數型態測試</span>`,
		},
		{
			name: "Meta 為 nil 之邊界防禦",
			block: model.Block{
				ID:      "b-nil-meta",
				Type:    "list",
				Content: "無 Meta 之列表項",
				Meta:    nil,
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style=""`,
			expectedText:   `<span>無 Meta 之列表項</span>`,
		},
		{
			name: "orderIndex 負數或 0 邊界修正 (強制大於等於 1)",
			block: model.Block{
				ID:      "b-negative-idx",
				Type:    "list",
				Content: "負序號自動校正",
				Meta: map[string]interface{}{
					"ordered":    true,
					"orderIndex": -2,
				},
			},
			expectedTag:    `class="list-item-ordered"`,
			expectedBullet: `<span>1.</span>`,
			expectedStyle:  `style=""`,
			expectedText:   `<span>負序號自動校正</span>`,
		},
		{
			name: "indent 負數邊界 (不產生負 padding)",
			block: model.Block{
				ID:      "b-negative-indent",
				Type:    "list",
				Content: "負縮排不應輸出 padding",
				Meta: map[string]interface{}{
					"ordered": false,
					"indent":  -1,
				},
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style=""`,
			expectedText:   `<span>負縮排不應輸出 padding</span>`,
		},
		{
			name: "HTML 特殊字元跳脫 (XSS 防護)",
			block: model.Block{
				ID:      "b-xss",
				Type:    "list",
				Content: `<script>alert("xss")</script> & "quotes"`,
				Meta: map[string]interface{}{
					"ordered": false,
					"indent":  1,
				},
			},
			expectedTag:    `class="list-item-bullet"`,
			expectedBullet: `<span>•</span>`,
			expectedStyle:  `style="padding-left: 24px;"`,
			expectedText:   `<span>&lt;script&gt;alert(&#34;xss&#34;)&lt;/script&gt; &amp; &#34;quotes&#34;</span>`,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rendered := renderBlock(tc.block)

			if !strings.Contains(rendered, tc.expectedTag) {
				t.Errorf("期望標籤包含 %s, 實際得到: %s", tc.expectedTag, rendered)
			}
			if !strings.Contains(rendered, tc.expectedBullet) {
				t.Errorf("期望序號/符號包含 %s, 實際得到: %s", tc.expectedBullet, rendered)
			}
			if !strings.Contains(rendered, tc.expectedStyle) {
				t.Errorf("期望樣式包含 %s, 實際得到: %s", tc.expectedStyle, rendered)
			}
			if !strings.Contains(rendered, tc.expectedText) {
				t.Errorf("期望文字包含 %s, 實際得到: %s", tc.expectedText, rendered)
			}
		})
	}
}

// TestChallenger2_M2_F12_DocumentPublishFullHTML 測試整篇包含不同清單階層與縮排的文件端到端發布 HTML
func TestChallenger2_M2_F12_DocumentPublishFullHTML(t *testing.T) {
	doc := model.Document{
		ID:    "doc-m2-full-challenge",
		Title: "M2 清單與縮排階梯測試",
		Blocks: []model.Block{
			{ID: "h1", Type: "heading", Content: "階梯清單文件", Meta: map[string]interface{}{"level": 1}},
			{ID: "p1", Type: "paragraph", Content: "介紹說明段落"},
			{ID: "l1", Type: "list", Content: "第一層無序 A", Meta: map[string]interface{}{"ordered": false, "indent": 0}},
			{ID: "l2", Type: "list", Content: "第二層無序 B (indent 1)", Meta: map[string]interface{}{"ordered": false, "indent": 1}},
			{ID: "l3", Type: "list", Content: "第三層有序 C.1 (indent 2)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 1, "indent": 2}},
			{ID: "l4", Type: "list", Content: "第三層有序 C.2 (indent 2)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 2, "indent": 2}},
			{ID: "l5", Type: "list", Content: "第一層有序 1 (indent 0)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 1, "indent": 0}},
			{ID: "l6", Type: "list", Content: "第一層有序 2 (indent 0)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 2, "indent": 0}},
		},
	}

	htmlContent := RenderSingleHTML(doc)

	// 驗證生成的 HTML 是否包含預期的清單結構與樣式
	expectedSnippets := []string{
		`<div class="list-item-bullet" style=""><span>•</span> <span>第一層無序 A</span></div>`,
		`<div class="list-item-bullet" style="padding-left: 24px;"><span>•</span> <span>第二層無序 B (indent 1)</span></div>`,
		`<div class="list-item-ordered" style="padding-left: 48px;"><span>1.</span> <span>第三層有序 C.1 (indent 2)</span></div>`,
		`<div class="list-item-ordered" style="padding-left: 48px;"><span>2.</span> <span>第三層有序 C.2 (indent 2)</span></div>`,
		`<div class="list-item-ordered" style=""><span>1.</span> <span>第一層有序 1 (indent 0)</span></div>`,
		`<div class="list-item-ordered" style=""><span>2.</span> <span>第一層有序 2 (indent 0)</span></div>`,
	}

	for _, snippet := range expectedSnippets {
		if !strings.Contains(htmlContent, snippet) {
			t.Errorf("完整發布 HTML 缺少預期結構: %s\n完整內容為:\n%s", snippet, htmlContent)
		}
	}
}

// TestHierarchicalOrderedListRenderSingleHTML 驗證發布 HTML 正確渲染 2 -> 2.1 -> 2.1.1 階層有序清單編號
func TestHierarchicalOrderedListRenderSingleHTML(t *testing.T) {
	doc := model.Document{
		ID:    "doc-hierarchical-ordered-list",
		Title: "多層有序清單發布測試",
		Blocks: []model.Block{
			{ID: "o1", Type: "list", Content: "頂層項目一", Meta: map[string]interface{}{"ordered": true, "orderIndex": 1, "indent": 0}},
			{ID: "o2", Type: "list", Content: "頂層項目二", Meta: map[string]interface{}{"ordered": true, "orderIndex": 2, "indent": 0}},
			{ID: "o2-1", Type: "list", Content: "探索 (Explore)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 1, "indent": 1}},
			{ID: "o2-2", Type: "list", Content: "規劃 (Plan)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 2, "indent": 1}},
			{ID: "o2-2-1", Type: "list", Content: "細項 (Detail)", Meta: map[string]interface{}{"ordered": true, "orderIndex": 1, "indent": 2}},
			{ID: "o3", Type: "list", Content: "頂層項目三", Meta: map[string]interface{}{"ordered": true, "orderIndex": 3, "indent": 0}},
		},
	}

	htmlContent := RenderSingleHTML(doc)
	expected := []string{
		`<div class="list-item-ordered" style=""><span>1.</span> <span>頂層項目一</span></div>`,
		`<div class="list-item-ordered" style=""><span>2.</span> <span>頂層項目二</span></div>`,
		`<div class="list-item-ordered" style="padding-left: 24px;"><span>2.1</span> <span>探索 (Explore)</span></div>`,
		`<div class="list-item-ordered" style="padding-left: 24px;"><span>2.2</span> <span>規劃 (Plan)</span></div>`,
		`<div class="list-item-ordered" style="padding-left: 48px;"><span>2.2.1</span> <span>細項 (Detail)</span></div>`,
		`<div class="list-item-ordered" style=""><span>3.</span> <span>頂層項目三</span></div>`,
	}

	for _, s := range expected {
		if !strings.Contains(htmlContent, s) {
			t.Errorf("階層有序清單 HTML 缺少: %s\n輸出:\n%s", s, htmlContent)
		}
	}
}

func TestInlineHighlightAndTextColorRenderSingleHTML(t *testing.T) {
	doc := model.Document{
		ID:    "doc-inline-hl-color",
		Title: "多色螢光與行內文字色發布測試",
		Blocks: []model.Block{
			{
				ID:      "p1",
				Type:    "paragraph",
				Content: "一般文字 ==[hl:green]萊姆綠底== 與 [c:#ef4444]紅色局部字[/c] 以及 [c:#2563eb]藍色局部字[/c]",
			},
			{
				ID:      "c1",
				Type:    "code",
				Content: "[c:#ef4444]程式碼區塊保持原樣[/c]",
			},
		},
	}

	htmlContent := RenderSingleHTML(doc)
	if !strings.Contains(htmlContent, `<mark style="background:#d9f99d;color:#18181b;padding:0.06em 0.22em;border-radius:3px;">萊姆綠底</mark>`) {
		t.Errorf("公開發布 HTML 未正確渲染多色螢光標示:\n%s", htmlContent)
	}
	if !strings.Contains(htmlContent, `<span style="color:#ef4444;">紅色局部字</span>`) ||
		!strings.Contains(htmlContent, `<span style="color:#2563eb;">藍色局部字</span>`) {
		t.Errorf("公開發布 HTML 未正確渲染同一區塊內多種行內文字顏色:\n%s", htmlContent)
	}
	if !strings.Contains(htmlContent, `[c:#ef4444]程式碼區塊保持原樣[/c]`) {
		t.Errorf("程式碼區塊不應轉譯行內文字顏色:\n%s", htmlContent)
	}
}
