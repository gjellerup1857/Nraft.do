package handler

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"nraft.do/backend/internal/auth"
	"nraft.do/backend/internal/model"
	"nraft.do/backend/internal/storage"
)

type GraphHandler struct {
	DataDir string
}

// loadVisibleTopLevelMeta 依使用者權限讀取工作區 meta.json，並收集活躍頂層文件與被引用之舊子頁集合
func (h *GraphHandler) loadVisibleTopLevelMeta(r *http.Request, wsID string) (model.WorkspaceMeta, map[string]model.DocSummary, bool) {
	userID := auth.GetUserID(r)
	var wsRole, userEmail string
	if userID != "" {
		wsRole, userEmail, _ = GetWorkspaceUserRole(h.DataDir, userID, wsID)
	}

	rUnlock := rLockWorkspace(h.DataDir, wsID)
	defer rUnlock()

	metaPath := filepath.Join(h.DataDir, "workspaces", wsID, "meta.json")
	var meta model.WorkspaceMeta
	_ = storage.ReadJSON(metaPath, &meta)

	if userID != "" {
		filtered, allowed := FilterMetaForUser(h.DataDir, wsID, wsRole, userEmail, meta)
		if !allowed {
			return model.WorkspaceMeta{}, nil, false
		}
		meta = filtered
	}

	// 建立活躍有效資料夾集合（排除軟刪除與歷史遺留根目錄實體）
	activeFolderSet := make(map[string]bool, len(meta.Folders))
	for _, f := range meta.Folders {
		if f.DeletedAt > 0 || f.ID == "" || f.ID == "folder-root" || f.ID == "root" || f.Name == "根目錄" {
			continue
		}
		activeFolderSet[f.ID] = true
	}

	// 改讀嵌入式 index.sqlite 的 doc_graph_meta 索引與權威 meta.json，徹底消除每次請求全掃磁碟 docs/*.json
	referencedSubIDs := make(map[string]bool)
	excludedByIndex := make(map[string]bool)
	if idx, idxErr := storage.GetWorkspaceIndex(h.DataDir, wsID); idxErr == nil {
		if graphMetaMap, qErr := idx.QueryDocGraphMeta(); qErr == nil {
			for docID, summary := range meta.DocMeta {
				if !isSafeDocID(docID) || summary.DeletedAt > 0 || summary.IsTask {
					continue
				}
				if row, ok := graphMetaMap[docID]; ok {
					if row.DeletedAt > 0 || row.IsTask || row.IsSubDoc || strings.TrimSpace(row.ParentDocID) != "" {
						excludedByIndex[docID] = true
						continue
					}
					for _, subID := range row.SubDocIDs {
						referencedSubIDs[subID] = true
					}
				}
			}
		}
	}

	activeTopLevel := make(map[string]model.DocSummary)
	for docID, summary := range meta.DocMeta {
		if summary.DeletedAt > 0 || summary.IsTask || summary.IsSubDoc || strings.TrimSpace(summary.ParentDocID) != "" || referencedSubIDs[docID] || excludedByIndex[docID] {
			continue
		}
		if summary.ID == "" {
			summary.ID = docID
		}
		if summary.FolderID == "folder-root" || summary.FolderID == "root" || (summary.FolderID != "" && !activeFolderSet[summary.FolderID]) {
			summary.FolderID = ""
		}
		activeTopLevel[docID] = summary
	}

	return meta, activeTopLevel, true
}

// GetGraph 取得力導向圖資料（節點與有向邊），僅包含依權限可見之活躍頂層文件，支援依 folderId 篩選
func (h *GraphHandler) GetGraph(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	folderFilter := strings.TrimSpace(r.URL.Query().Get("folderId"))

	_, activeTopLevel, allowed := h.loadVisibleTopLevelMeta(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區知識圖譜的檢視權限"}`, http.StatusForbidden)
		return
	}

	graphPath := filepath.Join(h.DataDir, "workspaces", wsID, "graph.json")
	var rawGraph model.GraphData
	_ = storage.ReadJSON(graphPath, &rawGraph)

	// 以 graph.json 的現有節點摘要為輔，meta.json 活躍頂層文件為唯一權威來源
	existingNodeMap := make(map[string]model.GraphNode, len(rawGraph.Nodes))
	for _, n := range rawGraph.Nodes {
		if n.ID != "" {
			existingNodeMap[n.ID] = n
		}
	}

	nodes := make([]model.GraphNode, 0, len(activeTopLevel))
	activeNodeIDSet := make(map[string]bool, len(activeTopLevel))
	for docID, summary := range activeTopLevel {
		if folderFilter != "" {
			if folderFilter == "__uncategorized__" {
				if summary.FolderID != "" {
					continue
				}
			} else if summary.FolderID != folderFilter {
				continue
			}
		}

		title := strings.TrimSpace(summary.Title)
		if title == "" {
			title = "未命名文件"
		}
		excerpt := strings.TrimSpace(summary.Excerpt)
		if excerpt == "" {
			if existing, ok := existingNodeMap[docID]; ok {
				excerpt = strings.TrimSpace(existing.Excerpt)
			}
		}

		nodes = append(nodes, model.GraphNode{
			ID:       docID,
			Title:    title,
			FolderID: summary.FolderID,
			Excerpt:  excerpt,
		})
		activeNodeIDSet[docID] = true
	}

	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].Title != nodes[j].Title {
			return nodes[i].Title < nodes[j].Title
		}
		return nodes[i].ID < nodes[j].ID
	})

	// 僅保留兩端皆為可見活躍頂層文件的有效連線（去重且排除自連）
	links := make([]model.GraphLink, 0)
	seenLinks := make(map[string]bool)
	backlinks := make(map[string][]string)
	for _, l := range rawGraph.Links {
		if l.Source == "" || l.Target == "" || l.Source == l.Target {
			continue
		}
		if !activeNodeIDSet[l.Source] || !activeNodeIDSet[l.Target] {
			continue
		}
		linkKey := l.Source + "->" + l.Target
		if seenLinks[linkKey] {
			continue
		}
		seenLinks[linkKey] = true
		links = append(links, l)
		backlinks[l.Target] = append(backlinks[l.Target], l.Source)
	}

	graph := model.GraphData{
		Nodes:     nodes,
		Links:     links,
		Backlinks: backlinks,
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": graph,
	})
}

// MindmapNode 供 d3-hierarchy 使用的樹狀資料節點
type MindmapNode struct {
	ID       string        `json:"id"`
	Name     string        `json:"name"`
	Type     string        `json:"type"` // "folder" 或 "doc"
	Children []MindmapNode `json:"children,omitempty"`
}

// GetMindmap 產生資料夾與文件的層級樹狀圖
func (h *GraphHandler) GetMindmap(w http.ResponseWriter, r *http.Request) {
	wsID := chi.URLParam(r, "ws")
	rootFolderID := r.URL.Query().Get("rootFolderId")

	meta, activeTopLevel, allowed := h.loadVisibleTopLevelMeta(r, wsID)
	if !allowed {
		http.Error(w, `{"error":"Forbidden: 您沒有此工作區心智圖的檢視權限"}`, http.StatusForbidden)
		return
	}

	// 依 parentID 建立資料夾樹（排除軟刪除與歷史遺留根目錄實體，並正規化指向舊根目錄的 ParentID）
	folderChildrenMap := make(map[string][]model.Folder)
	for _, f := range meta.Folders {
		if f.DeletedAt > 0 || f.ID == "folder-root" || f.Name == "根目錄" {
			continue
		}
		parentID := f.ParentID
		if parentID == "folder-root" || parentID == "root" {
			parentID = ""
		}
		folderChildrenMap[parentID] = append(folderChildrenMap[parentID], f)
	}
	for pID := range folderChildrenMap {
		sort.Slice(folderChildrenMap[pID], func(i, j int) bool {
			if folderChildrenMap[pID][i].Name != folderChildrenMap[pID][j].Name {
				return folderChildrenMap[pID][i].Name < folderChildrenMap[pID][j].Name
			}
			return folderChildrenMap[pID][i].ID < folderChildrenMap[pID][j].ID
		})
	}

	// 依 folderID 分組頂層活躍文件（已排除軟刪除、任務、子頁及被引用之舊子頁）
	docFolderMap := make(map[string][]model.DocSummary)
	for _, d := range activeTopLevel {
		docFolderMap[d.FolderID] = append(docFolderMap[d.FolderID], d)
	}
	for fID := range docFolderMap {
		sort.Slice(docFolderMap[fID], func(i, j int) bool {
			if docFolderMap[fID][i].Title != docFolderMap[fID][j].Title {
				return docFolderMap[fID][i].Title < docFolderMap[fID][j].Title
			}
			return docFolderMap[fID][i].ID < docFolderMap[fID][j].ID
		})
	}

	visitedFolders := make(map[string]bool)
	var buildTree func(folderID, folderName string) MindmapNode
	buildTree = func(fID, fName string) MindmapNode {
		node := MindmapNode{
			ID:       fID,
			Name:     fName,
			Type:     "folder",
			Children: []MindmapNode{},
		}
		if visitedFolders[fID] {
			return node
		}
		visitedFolders[fID] = true

		// 加入子資料夾（循環保護）
		for _, sub := range folderChildrenMap[fID] {
			if visitedFolders[sub.ID] {
				continue
			}
			node.Children = append(node.Children, buildTree(sub.ID, sub.Name))
		}

		// 加入所屬文檔
		for _, doc := range docFolderMap[fID] {
			node.Children = append(node.Children, MindmapNode{
				ID:   doc.ID,
				Name: doc.Title,
				Type: "doc",
			})
		}
		return node
	}

	var rootNode MindmapNode
	if rootFolderID != "" && rootFolderID != "root" && rootFolderID != "folder-root" {
		targetName := ""
		for _, f := range meta.Folders {
			if f.ID == rootFolderID && f.DeletedAt == 0 {
				targetName = f.Name
				break
			}
		}
		if targetName != "" {
			rootNode = buildTree(rootFolderID, targetName)
		} else {
			rootNode = buildTree("", strings.TrimSpace(meta.Name))
			if rootNode.Name == "" {
				rootNode.Name = "知識庫"
			}
		}
	} else {
		rootNode = buildTree("", strings.TrimSpace(meta.Name))
		if rootNode.Name == "" {
			rootNode.Name = "知識庫"
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"code": 0,
		"data": rootNode,
	})
}
