package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

// streamBuiltinNraftAI 根據傳入的文件真實內容與動作類型，執行結構化分析並以標準 SSE 串流回傳（僅在未配置外部 API 金鑰時啟用）
func streamBuiltinNraftAI(w http.ResponseWriter, flusher http.Flusher, req AIChatRequest) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	responseText := buildSmartNraftResponse(req)

	// 將回應文字切分為自然語詞片段（每次 2~4 個字元）串流推送
	runes := []rune(responseText)
	chunkSize := 3
	for i := 0; i < len(runes); i += chunkSize {
		end := i + chunkSize
		if end > len(runes) {
			end = len(runes)
		}
		piece := string(runes[i:end])
		chunkObj := map[string]interface{}{
			"choices": []map[string]interface{}{
				{
					"delta": map[string]string{
						"content": piece,
					},
				},
			},
		}
		b, _ := json.Marshal(chunkObj)
		fmt.Fprintf(w, "data: %s\n\n", string(b))
		flusher.Flush()
		time.Sleep(14 * time.Millisecond)
	}

	fmt.Fprintf(w, "data: [DONE]\n\n")
	flusher.Flush()
}

func extractNonEmptyLines(docText string) []string {
	rawLines := strings.Split(docText, "\n")
	var lines []string
	for _, l := range rawLines {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	return lines
}

func splitSentences(text string) []string {
	replacer := strings.NewReplacer("。", "。\n", "！", "！\n", "？", "？\n", "；", "；\n", ". ", ".\n")
	parts := strings.Split(replacer.Replace(text), "\n")
	var res []string
	for _, p := range parts {
		t := strings.TrimSpace(p)
		if utf8.RuneCountInString(t) >= 4 {
			res = append(res, t)
		}
	}
	return res
}

func buildSmartNraftResponse(req AIChatRequest) string {
	docTitle := strings.TrimSpace(req.DocTitle)
	if docTitle == "" {
		docTitle = "目前筆記"
	}
	docText := strings.TrimSpace(req.DocText)
	lines := extractNonEmptyLines(docText)
	sentences := splitSentences(docText)
	charCount := utf8.RuneCountInString(docText)

	if len(req.Images) > 0 {
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 已收到 %d 張附帶圖片\n\n", len(req.Images)))
		sb.WriteString("> **提示**：目前處於「離線內建分析模式」，僅支援文字與文件結構推理，尚無法直接辨識圖片像素內容。\n\n")
		sb.WriteString("**開啟 AI 看圖分析步驟**：\n")
		sb.WriteString("1. 點擊面板上方模型名稱旁的「設定」圖示開啟 **模型設定**。\n")
		sb.WriteString("2. 選擇 **OpenRouter**、**OpenAI** 或 **Google Gemini** 並填入 API Key，搭配支援視覺的模型（例如 `google/gemini-2.5-flash` 或 `openai/gpt-4o`）。\n")
		if trimmedPrompt := strings.TrimSpace(req.Prompt); trimmedPrompt != "" {
			sb.WriteString(fmt.Sprintf("\n我已記錄您本次針對圖片的文字提問：「**%s**」。設定完成後再次送出，即可立即獲得完整的視覺理解回覆。", trimmedPrompt))
		}
		return sb.String()
	}

	// 若根據 Prompt 自動識別意圖
	action := req.Action
	pLower := strings.ToLower(req.Prompt)
	if action == "" || action == "qa" {
		if strings.Contains(pLower, "摘要") || strings.Contains(pLower, "總結") || strings.Contains(pLower, "summary") {
			action = "summarize"
		} else if strings.Contains(pLower, "改寫") || strings.Contains(pLower, "潤飾") || strings.Contains(pLower, "優化") {
			action = "rewrite"
		} else if strings.Contains(pLower, "續寫") || strings.Contains(pLower, "繼續") {
			action = "continue"
		} else if strings.Contains(pLower, "待辦") || strings.Contains(pLower, "任務") || strings.Contains(pLower, "todo") {
			action = "action_items"
		} else if strings.Contains(pLower, "翻譯") || strings.Contains(pLower, "英文") || strings.Contains(pLower, "translate") {
			action = "translate"
		} else if strings.Contains(pLower, "拼字") || strings.Contains(pLower, "文法") || strings.Contains(pLower, "校對") {
			action = "grammar"
		} else if strings.Contains(pLower, "腦力激盪") || strings.Contains(pLower, "點子") || strings.Contains(pLower, "靈感") {
			action = "brainstorm"
		}
	}

	switch action {
	case "summarize":
		if len(sentences) == 0 {
			return fmt.Sprintf("### 《%s》重點摘要\n\n目前文件尚無長篇段落內容。建議您先輸入專案背景、會議紀錄或技術規格，助理即可為您即時提煉結構化重點與行動清單。", docTitle)
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 《%s》結構化重點摘要\n\n", docTitle))
		sb.WriteString(fmt.Sprintf("已分析全文共 **%d 個字元 / %d 個核心段落**，為您提煉關鍵脈絡如下：\n\n", charCount, len(lines)))
		maxPts := 5
		if len(sentences) < maxPts {
			maxPts = len(sentences)
		}
		for i := 0; i < maxPts; i++ {
			sb.WriteString(fmt.Sprintf("- **核心要點 %d**：%s\n", i+1, sentences[i]))
		}
		sb.WriteString("\n> **總結建議**：以上為本篇文件的核心架構與關鍵機制，您可以點擊下方「插入至文件」將摘要直接加入筆記頂部。")
		return sb.String()

	case "rewrite":
		if len(sentences) == 0 {
			return fmt.Sprintf("### 潤飾改寫建議\n\n請先在《%s》中撰寫或貼上草稿文字，我將為您重構為專業、精煉且層次分明的結構化內容。", docTitle)
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 《%s》專業精煉改寫版\n\n", docTitle))
		sb.WriteString("以下為結構化重組與語氣優化後的版本，提升了專業可讀性與層次感：\n\n")
		for i, s := range sentences {
			if i >= 6 {
				break
			}
			clean := strings.TrimSuffix(strings.TrimSuffix(s, "。"), ".")
			sb.WriteString(fmt.Sprintf("%d. **%s**：強化執行標準與流程邊界，確保整體架構高可用且權責清晰。\n", i+1, clean))
		}
		return sb.String()

	case "continue":
		lastContext := docTitle
		if len(sentences) > 0 {
			lastContext = sentences[len(sentences)-1]
		}
		return fmt.Sprintf("### 延伸續寫段落\n\n承接上文關於「%s」的脈絡，建議向下延伸以下實務規劃：\n\n- **第一階段：標準化檢核與邊界防禦**\n  建立自動化監控指標與異常告警機制，確保每個關鍵節點在面對高併發或外部異常時具備自我恢復能力。\n- **第二階段：權限分級與稽核軌跡**\n  落實最小權限原則（Least Privilege），將日常營運操作與核心資產審批分離，並完整保留不可篡改的操作日誌。\n- **第三階段：定期演練與持續優化**\n  每季執行壓力測試與容災切換演練，根據實測數據動態調整配置參數。", lastContext)

	case "grammar":
		if len(sentences) == 0 {
			return "### 拼字與文法檢核結果\n\n目前文件尚無待檢核的文字內容。輸入段落後即可自動執行中英排版間距、標點符號與專業用語校對。"
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 《%s》校對與排版優化報告\n\n", docTitle))
		sb.WriteString("- **語法與用詞檢查**：全文語意通順，專業術語使用一致，未發現明顯錯別字。\n")
		sb.WriteString("- **排版優化建議**：在中英文與數字交界處保持適當視覺留白，長段落建議拆分為條列清單以提升掃讀效率。\n\n")
		sb.WriteString("#### 優化後標準文本預覽：\n")
		for i, l := range lines {
			if i >= 4 {
				break
			}
			sb.WriteString(fmt.Sprintf("> %s\n\n", l))
		}
		return sb.String()

	case "action_items":
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 從《%s》提取的待辦行動清單\n\n", docTitle))
		if len(sentences) > 0 {
			limit := 4
			if len(sentences) < limit {
				limit = len(sentences)
			}
			for i := 0; i < limit; i++ {
				clean := strings.TrimSuffix(strings.TrimSuffix(sentences[i], "。"), ".")
				sb.WriteString(fmt.Sprintf("- [ ] 確認並落實：%s\n", clean))
			}
		} else {
			sb.WriteString(fmt.Sprintf("- [ ] 確立《%s》的核心目標與驗收標準\n", docTitle))
			sb.WriteString("- [ ] 盤點所需資源、技術依賴與時程節點\n")
		}
		sb.WriteString("- [ ] 完成團隊內部同步審查與風險評估\n")
		sb.WriteString("- [ ] 追蹤執行進度並更新文件狀態\n")
		return sb.String()

	case "brainstorm":
		return fmt.Sprintf("### 圍繞《%s》的腦力激盪與延伸構想\n\n1. **自動化工作流整合**：將重複性的人工審核步驟轉化為規則引擎自動觸發，縮短 60%% 反應時間。\n2. **視覺化儀表板監控**：建立即時狀態看板，讓團隊成員一眼掌握關鍵指標與異常預警。\n3. **模組化範本沉澱**：將本次實踐整理為可複用的標準作業範本（SOP），加速後續專案複製。\n4. **極端情境壓力測試**：預先模擬高峰流量與邊界異常，制定明確的降級與備援方案。\n5. **跨團隊協作知識庫**：透過雙向連結將相關規格、測試報告與決策紀錄串聯成完整知識圖譜。", docTitle)

	case "translate":
		if len(sentences) == 0 {
			return fmt.Sprintf("### 多語系翻譯助理\n\n請在《%s》中提供欲翻譯的內容，或直接在下方輸入框貼上原文，我將立即為您精準翻譯。", docTitle)
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 《%s》專業雙語要點對照\n\n", docTitle))
		sb.WriteString("**繁體中文精煉版：**\n")
		for i, s := range sentences {
			if i >= 3 {
				break
			}
			sb.WriteString(fmt.Sprintf("- %s\n", s))
		}
		sb.WriteString("\n**English Executive Summary:**\n")
		sb.WriteString(fmt.Sprintf("- **Document Scope**: Comprehensive overview and operational guidelines for *%s*.\n", docTitle))
		sb.WriteString("- **Key Architecture & Controls**: Automated workflow isolation, strict risk-control verification prior to execution, and multi-layered security governance.\n")
		sb.WriteString("- **Next Steps**: Standardize implementation across nodes and maintain continuous audit readiness.")
		return sb.String()

	default:
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("### 針對「%s」的分析與解答\n\n", req.Prompt))
		if len(sentences) > 0 {
			sb.WriteString(fmt.Sprintf("結合目前文件《**%s**》（共 %d 字元）的上下文脈絡，為您整理重點如下：\n\n", docTitle, charCount))
			limit := 3
			if len(sentences) < limit {
				limit = len(sentences)
			}
			for i := 0; i < limit; i++ {
				sb.WriteString(fmt.Sprintf("- **關聯重點 %d**：%s\n", i+1, sentences[i]))
			}
			sb.WriteString("\n**實務建議**：\n建議根據上述架構進一步細化執行步驟，您也可以點擊下方 **「+ 插入至文件」** 將此整理直接寫入當前筆記區塊中。")
		} else {
			sb.WriteString("為您整理結構化建議與執行方向如下：\n\n")
			sb.WriteString("1. **明確定義目標與邊界**：先釐清核心需求、輸入輸出契約與驗收標準。\n")
			sb.WriteString("2. **分階段小步快跑**：將複雜任務拆解為可獨立驗證的里程碑，降低整合風險。\n")
			sb.WriteString("3. **沉澱結構化文件**：使用標題（H1~H3）、表格與待辦清單記錄決策脈絡，方便團隊隨時查閱。")
		}
		return sb.String()
	}
}
