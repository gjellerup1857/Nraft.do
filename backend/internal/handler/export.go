package handler

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

var (
	filenameSanitizerRegex = regexp.MustCompile(`[\x00-\x1f\x7f\\/:*?"<>|]+`)
	dataImageBase64Regex   = regexp.MustCompile(`(?is)^data:image/([a-z0-9.+-]+);base64,(.+)$`)
)

func safeCellString(v interface{}) string {
	if v == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprintf("%v", v))
}

type kanbanCardData struct {
	ID          string
	Title       string
	Description string
	Tag         string
	Done        bool
}

type kanbanColumnData struct {
	ID    string
	Title string
	Color string
	Cards []kanbanCardData
}

// extractKanbanColumns 從 Block.Meta 安全解析 Kanban 欄位與卡片（供 Markdown 匯出、AI、全文搜尋與公開 HTML 共用）
func extractKanbanColumns(meta map[string]interface{}) []kanbanColumnData {
	if meta == nil {
		return nil
	}
	rawCols, ok := meta["kanbanColumns"].([]interface{})
	if !ok || len(rawCols) == 0 {
		return nil
	}
	cols := make([]kanbanColumnData, 0, len(rawCols))
	for idx, rc := range rawCols {
		colMap, ok := rc.(map[string]interface{})
		if !ok {
			continue
		}
		colID := safeCellString(colMap["id"])
		if colID == "" {
			colID = fmt.Sprintf("col-%d", idx+1)
		}
		colTitle := safeCellString(colMap["title"])
		if colTitle == "" {
			colTitle = fmt.Sprintf("欄位 %d", idx+1)
		}
		colColor := safeCellString(colMap["color"])
		var cards []kanbanCardData
		if rawCards, ok := colMap["cards"].([]interface{}); ok {
			for cIdx, rCard := range rawCards {
				cardMap, ok := rCard.(map[string]interface{})
				if !ok {
					continue
				}
				cardID := safeCellString(cardMap["id"])
				if cardID == "" {
					cardID = fmt.Sprintf("card-%d-%d", idx+1, cIdx+1)
				}
				cardTitle := safeCellString(cardMap["title"])
				cardDesc := safeCellString(cardMap["description"])
				cardTag := safeCellString(cardMap["tag"])
				cardDone, _ := cardMap["done"].(bool)
				if cardTitle == "" && cardDesc == "" {
					continue
				}
				if cardTitle == "" {
					cardTitle = "未命名卡片"
				}
				cards = append(cards, kanbanCardData{
					ID:          cardID,
					Title:       cardTitle,
					Description: cardDesc,
					Tag:         cardTag,
					Done:        cardDone,
				})
			}
		}
		cols = append(cols, kanbanColumnData{
			ID:    colID,
			Title: colTitle,
			Color: colColor,
			Cards: cards,
		})
	}
	return cols
}

func resolveKanbanTitle(blk model.Block) string {
	if blk.Meta != nil {
		if t := safeCellString(blk.Meta["kanbanTitle"]); t != "" {
			return t
		}
	}
	if t := strings.TrimSpace(blk.Content); t != "" {
		return t
	}
	return ""
}

func extractKanbanTextLines(blk model.Block) []string {
	var lines []string
	if title := resolveKanbanTitle(blk); title != "" {
		lines = append(lines, "[看板] "+title)
	}
	cols := extractKanbanColumns(blk.Meta)
	for _, col := range cols {
		if len(col.Cards) == 0 {
			lines = append(lines, fmt.Sprintf("- %s: （無卡片）", col.Title))
			continue
		}
		for _, card := range col.Cards {
			status := "[ ]"
			if card.Done {
				status = "[x]"
			}
			entry := fmt.Sprintf("- [%s] %s %s", col.Title, status, card.Title)
			if card.Tag != "" {
				entry += " #" + strings.TrimPrefix(card.Tag, "#")
			}
			if card.Description != "" {
				entry += " — " + strings.ReplaceAll(card.Description, "\n", " ")
			}
			lines = append(lines, entry)
		}
	}
	return lines
}

func isSafeExportMediaURL(raw string) bool {
	u := strings.TrimSpace(raw)
	if u == "" {
		return false
	}
	lower := strings.ToLower(u)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return true
	}
	if strings.HasPrefix(u, "/") || strings.HasPrefix(u, "./") || strings.HasPrefix(u, "../") || strings.HasPrefix(u, "assets/") {
		return true
	}
	return dataImageBase64Regex.MatchString(u)
}

func buildContentDisposition(filename string) string {
	encoded := url.PathEscape(filename)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, filename, encoded)
}

func sanitizeFilename(name, fallback string) string {
	clean := filenameSanitizerRegex.ReplaceAllString(strings.TrimSpace(name), "_")
	clean = strings.Trim(clean, " ._")
	if clean == "" {
		return fallback
	}
	return clean
}

// BlocksToMarkdown 將 Nraft 區塊陣列轉換為標準 Markdown 格式文本
func BlocksToMarkdown(title string, blocks []model.Block) string {
	var sb strings.Builder

	hasTitleHeading := false
	if len(blocks) > 0 && blocks[0].Type == "heading" && strings.TrimSpace(blocks[0].Content) == strings.TrimSpace(title) {
		hasTitleHeading = true
	}

	if !hasTitleHeading && strings.TrimSpace(title) != "" {
		sb.WriteString("# " + strings.TrimSpace(title) + "\n\n")
	}

	orderedSeq := 0

	for _, blk := range blocks {
		if blk.Type == "list" {
			isOrdered := false
			if blk.Meta != nil {
				if ordBool, ok := blk.Meta["ordered"].(bool); ok && ordBool {
					isOrdered = true
				}
				if ordNum, ok := blk.Meta["orderIndex"].(float64); ok && ordNum > 0 {
					isOrdered = true
				}
			}
			if !isOrdered {
				orderedSeq = 0
			}
		} else {
			orderedSeq = 0
		}

		switch blk.Type {
		case "heading":
			level := 1
			if blk.Meta != nil {
				if lvl, ok := blk.Meta["level"].(float64); ok && lvl >= 1 && lvl <= 6 {
					level = int(lvl)
				} else if lvl, ok := blk.Meta["level"].(int); ok && lvl >= 1 && lvl <= 6 {
					level = lvl
				}
			}
			sb.WriteString(strings.Repeat("#", level) + " " + blk.Content + "\n\n")

		case "paragraph":
			trimmed := strings.TrimSpace(blk.Content)
			if trimmed != "" {
				sb.WriteString(strings.TrimRight(blk.Content, " \t\r\n") + "\n\n")
			}

		case "table":
			var headers []string
			var rows [][]string
			if blk.Meta != nil {
				if rawHeaders, ok := blk.Meta["tableHeaders"].([]interface{}); ok {
					for _, h := range rawHeaders {
						headers = append(headers, safeCellString(h))
					}
				}
				if rawRows, ok := blk.Meta["tableRows"].([]interface{}); ok {
					for _, r := range rawRows {
						if rowSlice, ok := r.([]interface{}); ok {
							var cells []string
							for _, c := range rowSlice {
								cellStr := safeCellString(c)
								cellStr = strings.ReplaceAll(cellStr, "\r\n", " ")
								cellStr = strings.ReplaceAll(cellStr, "\n", " ")
								cellStr = strings.ReplaceAll(cellStr, "|", "\\|")
								cells = append(cells, cellStr)
							}
							rows = append(rows, cells)
						}
					}
				}
				// 相容舊版 tableData 格式（首列為表頭，其餘為資料列）
				if len(headers) == 0 && len(rows) == 0 {
					if rawData, ok := blk.Meta["tableData"].([]interface{}); ok && len(rawData) > 0 {
						if firstRow, ok := rawData[0].([]interface{}); ok {
							for _, h := range firstRow {
								headers = append(headers, safeCellString(h))
							}
						}
						for _, r := range rawData[1:] {
							if rowSlice, ok := r.([]interface{}); ok {
								var cells []string
								for _, c := range rowSlice {
									cellStr := safeCellString(c)
									cellStr = strings.ReplaceAll(cellStr, "\r\n", " ")
									cellStr = strings.ReplaceAll(cellStr, "\n", " ")
									cellStr = strings.ReplaceAll(cellStr, "|", "\\|")
									cells = append(cells, cellStr)
								}
								rows = append(rows, cells)
							}
						}
					}
				}
			}
			colCount := len(headers)
			for _, r := range rows {
				if len(r) > colCount {
					colCount = len(r)
				}
			}
			if colCount > 0 {
				for len(headers) < colCount {
					headers = append(headers, fmt.Sprintf("欄 %d", len(headers)+1))
				}
				for i, h := range headers {
					cleanH := strings.ReplaceAll(strings.ReplaceAll(h, "\n", " "), "|", "\\|")
					if strings.TrimSpace(cleanH) == "" {
						cleanH = fmt.Sprintf("欄 %d", i+1)
					}
					headers[i] = cleanH
				}
				seps := make([]string, colCount)
				for i := range seps {
					seps[i] = "---"
				}
				sb.WriteString("| " + strings.Join(headers, " | ") + " |\n")
				sb.WriteString("| " + strings.Join(seps, " | ") + " |\n")
				for _, r := range rows {
					for len(r) < colCount {
						r = append(r, "")
					}
					sb.WriteString("| " + strings.Join(r[:colCount], " | ") + " |\n")
				}
				sb.WriteString("\n")
			}

		case "todo":
			checked := false
			if blk.Meta != nil {
				if c, ok := blk.Meta["checked"].(bool); ok {
					checked = c
				}
			}
			box := "[ ]"
			if checked {
				box = "[x]"
			}
			sb.WriteString(fmt.Sprintf("- %s %s\n", box, blk.Content))

		case "list":
			indent := 0
			isOrdered := false
			orderIdx := 0
			if blk.Meta != nil {
				if ind, ok := blk.Meta["indent"].(float64); ok && !math.IsNaN(ind) && !math.IsInf(ind, 0) && ind > 0 {
					if ind > 16 {
						indent = 16
					} else {
						indent = int(ind)
					}
				}
				if ordBool, ok := blk.Meta["ordered"].(bool); ok && ordBool {
					isOrdered = true
				}
				if ord, ok := blk.Meta["orderIndex"].(float64); ok && !math.IsNaN(ord) && !math.IsInf(ord, 0) && ord > 0 && ord <= 1e9 {
					orderIdx = int(ord)
					isOrdered = true
				}
			}
			prefixSpaces := strings.Repeat("  ", indent)

			if isOrdered {
				if orderIdx > 0 {
					orderedSeq = orderIdx
				} else {
					orderedSeq++
				}
				sb.WriteString(fmt.Sprintf("%s%d. %s\n", prefixSpaces, orderedSeq, blk.Content))
			} else {
				sb.WriteString(fmt.Sprintf("%s- %s\n", prefixSpaces, blk.Content))
			}

		case "code":
			lang := ""
			if blk.Meta != nil {
				if l, ok := blk.Meta["language"].(string); ok {
					lang = l
				}
			}
			sb.WriteString("```" + lang + "\n" + blk.Content + "\n```\n\n")

		case "mermaid":
			diagram := strings.TrimSpace(blk.Content)
			if diagram != "" {
				sb.WriteString("```mermaid\n" + diagram + "\n```\n\n")
			}

		case "math":
			formula := strings.TrimSpace(blk.Content)
			if formula != "" {
				sb.WriteString("$$\n" + formula + "\n$$\n\n")
			}

		case "attachment":
			if blk.Meta != nil {
				if fn, ok := blk.Meta["fileName"].(string); ok && strings.TrimSpace(fn) != "" && fn != "文件附件.pdf" {
					sb.WriteString("📎 " + strings.TrimSpace(fn) + "\n\n")
				}
			}

		case "whiteboard":
			wbTitle := strings.TrimSpace(blk.Content)
			if wbTitle == "" {
				wbTitle = "自由塗鴉白板"
			}
			sb.WriteString("[白板] " + wbTitle + "\n\n")

		case "quote":
			lines := strings.Split(blk.Content, "\n")
			for _, l := range lines {
				sb.WriteString("> " + l + "\n")
			}
			sb.WriteString("\n")

		case "divider":
			sb.WriteString("---\n\n")

		case "image":
			imgURL := strings.TrimSpace(blk.Content)
			if isSafeExportMediaURL(imgURL) {
				alt := "圖片"
				if blk.Meta != nil {
					if a, ok := blk.Meta["alt"].(string); ok && strings.TrimSpace(a) != "" {
						alt = strings.TrimSpace(a)
					}
				}
				sb.WriteString(fmt.Sprintf("![%s](%s)\n\n", alt, imgURL))
			}

		case "card", "page":
			subDocID := ""
			cardTitle := strings.TrimSpace(blk.Content)
			if blk.Meta != nil {
				if sid, ok := blk.Meta["subDocId"].(string); ok {
					subDocID = sid
				}
				if ct, ok := blk.Meta["cardTitle"].(string); ok && strings.TrimSpace(ct) != "" {
					cardTitle = strings.TrimSpace(ct)
				}
			}
			if cardTitle == "" {
				cardTitle = "無標題頁面"
			}
			sb.WriteString(fmt.Sprintf("[📄 %s](%s)\n\n", cardTitle, subDocID))

		case "link":
			linkURL := strings.TrimSpace(blk.Content)
			linkTitle := ""
			linkDesc := ""
			if blk.Meta != nil {
				if u, ok := blk.Meta["url"].(string); ok && strings.TrimSpace(u) != "" {
					linkURL = strings.TrimSpace(u)
				}
				if t, ok := blk.Meta["linkTitle"].(string); ok && strings.TrimSpace(t) != "" {
					linkTitle = strings.TrimSpace(t)
				}
				if d, ok := blk.Meta["linkDescription"].(string); ok && strings.TrimSpace(d) != "" {
					linkDesc = strings.TrimSpace(d)
				}
			}
			if linkURL != "" {
				if linkTitle == "" {
					linkTitle = linkURL
				}
				if linkDesc != "" {
					sb.WriteString(fmt.Sprintf("[%s](%s) — %s\n\n", linkTitle, linkURL, linkDesc))
				} else {
					sb.WriteString(fmt.Sprintf("[%s](%s)\n\n", linkTitle, linkURL))
				}
			}

		case "callout":
			sb.WriteString("> 💡 " + blk.Content + "\n\n")

		case "toggle":
			sb.WriteString("<details>\n<summary>" + blk.Content + "</summary>\n\n</details>\n\n")

		case "kanban":
			cols := extractKanbanColumns(blk.Meta)
			boardTitle := resolveKanbanTitle(blk)
			if boardTitle != "" {
				sb.WriteString("### " + boardTitle + "\n\n")
			}
			for _, col := range cols {
				sb.WriteString("#### " + col.Title + "\n")
				if len(col.Cards) == 0 {
					sb.WriteString("- （空）\n")
				} else {
					for _, card := range col.Cards {
						box := "[ ]"
						if card.Done {
							box = "[x]"
						}
						line := fmt.Sprintf("- %s %s", box, card.Title)
						if card.Tag != "" {
							line += fmt.Sprintf(" (`%s`)", card.Tag)
						}
						if card.Description != "" {
							cleanDesc := strings.ReplaceAll(strings.ReplaceAll(card.Description, "\r\n", " "), "\n", " ")
							line += " — " + cleanDesc
						}
						sb.WriteString(line + "\n")
					}
				}
				sb.WriteString("\n")
			}

		default:
			if strings.TrimSpace(blk.Content) != "" {
				sb.WriteString(blk.Content + "\n\n")
			}
		}
	}

	return strings.TrimRight(sb.String(), "\n") + "\n"
}

type embeddedAsset struct {
	path string
	data []byte
}

func extractEmbeddedImagesFromBlocks(blocks []model.Block, assetSubDir, namePrefix string) ([]model.Block, []embeddedAsset) {
	var assets []embeddedAsset
	rewrittenBlocks := make([]model.Block, len(blocks))
	assetIdx := 0
	for i, blk := range blocks {
		rewrittenBlocks[i] = blk
		if blk.Type == "image" {
			if m := dataImageBase64Regex.FindStringSubmatch(strings.TrimSpace(blk.Content)); len(m) == 3 {
				cleanB64 := strings.Join(strings.Fields(m[2]), "")
				if decoded, err := base64.StdEncoding.DecodeString(cleanB64); err == nil && len(decoded) > 0 {
					assetIdx++
					subtype := strings.ToLower(m[1])
					ext := subtype
					switch subtype {
					case "jpeg":
						ext = "jpg"
					case "svg+xml":
						ext = "svg"
					}
					fileName := fmt.Sprintf("%simage-%d.%s", namePrefix, assetIdx, ext)
					relLink := path.Join("assets", fileName)
					zipEntry := relLink
					if assetSubDir != "" {
						zipEntry = path.Join(assetSubDir, "assets", fileName)
					}
					assets = append(assets, embeddedAsset{path: zipEntry, data: decoded})
					rewrittenBlocks[i].Content = relLink
				}
			}
		}
	}
	return rewrittenBlocks, assets
}

// ExportDoc 匯出指定文件為標準 Markdown 檔案或打包之 ZIP 封裝
func (h *DocHandler) ExportDoc(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	docID := chi.URLParam(r, "id")
	if !isSafeDocID(wsID) || !isSafeDocID(docID) {
		http.Error(w, `{"error":"Invalid workspace or document ID"}`, http.StatusBadRequest)
		return
	}

	rUnlock := h.rLockWorkspace(wsID)
	docPath := h.getDocPath(wsID, docID)
	var doc model.Document
	readErr := storage.ReadJSON(docPath, &doc)
	var meta model.WorkspaceMeta
	metaLoaded := storage.ReadJSON(h.getMetaPath(wsID), &meta) == nil
	rUnlock()

	if readErr != nil || doc.DeletedAt > 0 {
		http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
		return
	}
	if metaLoaded {
		if summary, ok := meta.DocMeta[docID]; ok && summary.DeletedAt > 0 {
			http.Error(w, `{"error":"Document not found"}`, http.StatusNotFound)
			return
		}
	}

	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "markdown"
	}

	safeName := sanitizeFilename(doc.Title, docID)
	mdContent := BlocksToMarkdown(doc.Title, doc.Blocks)

	switch format {
	case "textbundle", "textpack":
		rewrittenBlocks, assets := extractEmbeddedImagesFromBlocks(doc.Blocks, "", "")
		tbMarkdown := BlocksToMarkdown(doc.Title, rewrittenBlocks)

		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)
		infoBytes, err := json.MarshalIndent(map[string]interface{}{
			"version":           2,
			"type":              "net.daringfireball.markdown",
			"transient":         false,
			"creatorIdentifier": "do.nraft.app",
			"creatorURL":        "https://nraft.do",
			"do.nraft.meta": map[string]interface{}{
				"id":        doc.ID,
				"title":     doc.Title,
				"tags":      doc.Tags,
				"updatedAt": doc.UpdatedAt,
			},
		}, "", "  ")
		if err != nil {
			http.Error(w, `{"error":"Failed to encode textbundle metadata"}`, http.StatusInternalServerError)
			return
		}
		infoWriter, err := zw.Create("info.json")
		if err != nil {
			http.Error(w, `{"error":"Failed to create info.json entry"}`, http.StatusInternalServerError)
			return
		}
		if _, err := infoWriter.Write(infoBytes); err != nil {
			http.Error(w, `{"error":"Failed to write info.json"}`, http.StatusInternalServerError)
			return
		}
		mdWriter, err := zw.Create("text.markdown")
		if err != nil {
			http.Error(w, `{"error":"Failed to create text.markdown entry"}`, http.StatusInternalServerError)
			return
		}
		if _, err := mdWriter.Write([]byte(tbMarkdown)); err != nil {
			http.Error(w, `{"error":"Failed to write text.markdown"}`, http.StatusInternalServerError)
			return
		}
		for _, a := range assets {
			assetWriter, err := zw.Create(a.path)
			if err != nil {
				http.Error(w, `{"error":"Failed to create asset entry"}`, http.StatusInternalServerError)
				return
			}
			if _, err := assetWriter.Write(a.data); err != nil {
				http.Error(w, `{"error":"Failed to write asset data"}`, http.StatusInternalServerError)
				return
			}
		}
		if err := zw.Close(); err != nil {
			http.Error(w, `{"error":"Failed to finalize textpack archive"}`, http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", buildContentDisposition(safeName+".textpack"))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(buf.Bytes())

	case "zip":
		var buf bytes.Buffer
		zw := zip.NewWriter(&buf)

		// 1. 寫入 markdown 檔案
		mdWriter, err := zw.Create(safeName + ".md")
		if err != nil {
			http.Error(w, `{"error":"Failed to create zip entry"}`, http.StatusInternalServerError)
			return
		}
		if _, err := mdWriter.Write([]byte(mdContent)); err != nil {
			http.Error(w, `{"error":"Failed to write markdown to zip"}`, http.StatusInternalServerError)
			return
		}

		// 2. 寫入 meta.json 封裝文檔元資料
		metaWriter, err := zw.Create("meta.json")
		if err != nil {
			http.Error(w, `{"error":"Failed to create meta.json entry"}`, http.StatusInternalServerError)
			return
		}
		metaBytes, err := json.MarshalIndent(map[string]interface{}{
			"id":         doc.ID,
			"title":      doc.Title,
			"coverImage": doc.CoverImage,
			"icon":       doc.Icon,
			"pageStyle":  doc.PageStyle,
			"tags":       doc.Tags,
			"createdAt":  doc.CreatedAt,
			"updatedAt":  doc.UpdatedAt,
			"order":      doc.Order,
		}, "", "  ")
		if err != nil {
			http.Error(w, `{"error":"Failed to encode document metadata"}`, http.StatusInternalServerError)
			return
		}
		if _, err := metaWriter.Write(metaBytes); err != nil {
			http.Error(w, `{"error":"Failed to write meta.json to zip"}`, http.StatusInternalServerError)
			return
		}
		if err := zw.Close(); err != nil {
			http.Error(w, `{"error":"Failed to finalize zip archive"}`, http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", buildContentDisposition(safeName+".zip"))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(buf.Bytes())

	case "markdown", "md":
		fallthrough
	default:
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		w.Header().Set("Content-Disposition", buildContentDisposition(safeName+".md"))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(mdContent))
	}
}

func dedupeZipEntryPath(used map[string]bool, dir, baseName, ext string) string {
	candidate := path.Join(dir, baseName+ext)
	if !used[candidate] {
		used[candidate] = true
		return candidate
	}
	for i := 2; ; i++ {
		next := path.Join(dir, fmt.Sprintf("%s (%d)%s", baseName, i, ext))
		if !used[next] {
			used[next] = true
			return next
		}
	}
}

// ExportFolder 將資料夾及其子資料夾樹內的所有活躍文件打包匯出為 ZIP（保持階層目錄與 Markdown / 圖片資產）
func (h *DocHandler) ExportFolder(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	folderID := chi.URLParam(r, "id")
	if folderID == "" {
		http.Error(w, `{"error":"Invalid folder ID"}`, http.StatusBadRequest)
		return
	}

	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	rUnlock := h.rLockWorkspace(wsID)
	metaPath := h.getMetaPath(wsID)
	var meta model.WorkspaceMeta
	if err := storage.ReadJSON(metaPath, &meta); err != nil {
		rUnlock()
		http.Error(w, `{"error":"Workspace meta not found"}`, http.StatusNotFound)
		return
	}
	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			rUnlock()
			http.Error(w, `{"error":"Forbidden"}`, http.StatusForbidden)
			return
		}
		meta = filtered
	}

	isUncategorized := folderID == "folder-root" || folderID == "root"
	var rootName string
	folderDirMap := make(map[string]string) // folderID -> ZIP 內安全相對目錄路徑
	targetFolderSet := make(map[string]bool)

	if isUncategorized {
		rootName = "未分類"
		folderDirMap[""] = sanitizeFilename(rootName, "uncategorized")
		targetFolderSet[""] = true
	} else {
		var rootFolder *model.Folder
		activeByID := make(map[string]model.Folder)
		childrenByParent := make(map[string][]model.Folder)
		for _, f := range meta.Folders {
			if f.ID == "" || f.ID == "folder-root" || f.Name == "根目錄" || f.DeletedAt > 0 {
				continue
			}
			activeByID[f.ID] = f
			pid := normalizeFolderID(f.ParentID)
			if pid != "" {
				childrenByParent[pid] = append(childrenByParent[pid], f)
			}
			if f.ID == folderID {
				fCopy := f
				rootFolder = &fCopy
			}
		}
		if rootFolder == nil {
			rUnlock()
			http.Error(w, `{"error":"Folder not found"}`, http.StatusNotFound)
			return
		}
		rootName = rootFolder.Name
		rootSafeDir := sanitizeFilename(rootFolder.Name, folderID)
		folderDirMap[folderID] = rootSafeDir
		targetFolderSet[folderID] = true

		usedDirs := map[string]bool{rootSafeDir: true}
		var walkFolders func(parentID, parentDir string)
		walkFolders = func(parentID, parentDir string) {
			children := childrenByParent[parentID]
			sort.Slice(children, func(i, j int) bool {
				if children[i].Order != children[j].Order {
					return children[i].Order < children[j].Order
				}
				if children[i].Name != children[j].Name {
					return children[i].Name < children[j].Name
				}
				return children[i].ID < children[j].ID
			})
			for _, child := range children {
				if targetFolderSet[child.ID] {
					continue
				}
				targetFolderSet[child.ID] = true
				childBase := sanitizeFilename(child.Name, child.ID)
				childDir := dedupeZipEntryPath(usedDirs, parentDir, childBase, "")
				folderDirMap[child.ID] = childDir
				walkFolders(child.ID, childDir)
			}
		}
		walkFolders(folderID, rootSafeDir)
	}

	type exportItem struct {
		zipDir string
		doc    model.Document
	}
	var items []exportItem
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 || summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "" {
			continue
		}
		normFolder := normalizeFolderID(summary.FolderID)
		if !targetFolderSet[normFolder] {
			continue
		}
		var doc model.Document
		if err := storage.ReadJSON(h.getDocPath(wsID, docID), &doc); err != nil || doc.DeletedAt > 0 {
			continue
		}
		items = append(items, exportItem{
			zipDir: folderDirMap[normFolder],
			doc:    doc,
		})
	}
	rUnlock()

	sort.Slice(items, func(i, j int) bool {
		if items[i].zipDir != items[j].zipDir {
			return items[i].zipDir < items[j].zipDir
		}
		if items[i].doc.Order != items[j].doc.Order {
			return items[i].doc.Order < items[j].doc.Order
		}
		if items[i].doc.Title != items[j].doc.Title {
			return items[i].doc.Title < items[j].doc.Title
		}
		return items[i].doc.ID < items[j].doc.ID
	})

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	usedFiles := make(map[string]bool)
	type manifestEntry struct {
		ID   string `json:"id"`
		Path string `json:"path"`
	}
	exportedManifest := make([]manifestEntry, 0, len(items))

	for _, item := range items {
		safeDocBase := sanitizeFilename(item.doc.Title, item.doc.ID)
		mdEntryPath := dedupeZipEntryPath(usedFiles, item.zipDir, safeDocBase, ".md")

		rewrittenBlocks, assets := extractEmbeddedImagesFromBlocks(item.doc.Blocks, item.zipDir, item.doc.ID+"-")
		mdText := BlocksToMarkdown(item.doc.Title, rewrittenBlocks)

		if mw, err := zw.Create(mdEntryPath); err == nil {
			_, _ = mw.Write([]byte(mdText))
			exportedManifest = append(exportedManifest, manifestEntry{
				ID:   item.doc.ID,
				Path: mdEntryPath,
			})
		}
		for _, a := range assets {
			if usedFiles[a.path] {
				continue
			}
			usedFiles[a.path] = true
			if aw, err := zw.Create(a.path); err == nil {
				_, _ = aw.Write(a.data)
			}
		}
	}

	rootZipDir := folderDirMap[folderID]
	if isUncategorized {
		rootZipDir = folderDirMap[""]
	}
	if len(exportedManifest) == 0 {
		if rw, err := zw.Create(path.Join(rootZipDir, "README.md")); err == nil {
			_, _ = rw.Write([]byte(fmt.Sprintf("# %s\n\n此資料夾目前尚無可匯出的文件。\n", rootName)))
		}
	}
	if mw, err := zw.Create(path.Join(rootZipDir, "manifest.json")); err == nil {
		manifestBytes, _ := json.MarshalIndent(map[string]interface{}{
			"folderId":   folderID,
			"folderName": rootName,
			"docCount":   len(exportedManifest),
			"files":      exportedManifest,
		}, "", "  ")
		_, _ = mw.Write(manifestBytes)
	}
	if err := zw.Close(); err != nil {
		http.Error(w, `{"error":"Failed to archive folder"}`, http.StatusInternalServerError)
		return
	}

	safeZipName := sanitizeFilename(rootName, folderID) + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", buildContentDisposition(safeZipName))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
