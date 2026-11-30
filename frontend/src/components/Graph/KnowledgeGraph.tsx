import { h } from 'preact';
import { useEffect, useMemo, useRef, useState, useCallback } from 'preact/hooks';
import * as d3 from 'd3';
import { GraphData, GraphNode, Folder } from '../../types';

interface KnowledgeGraphProps {
  data: GraphData;
  folders: Folder[];
  currentDocId?: string;
  onNodeClick: (nodeId: string) => void;
}

/**
 * 依中英文視覺字寬截斷超長節點標題，防止長英文字串橫跨整個知識圖譜畫布
 */
export function truncateGraphLabel(raw?: string, maxUnits = 24): string {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '未命名';
  let units = 0;
  let out = '';
  for (const ch of Array.from(clean)) {
    const chUnits = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.8 : 1;
    if (units + chUnits > maxUnits) {
      return `${out.trimEnd()}…`;
    }
    out += ch;
    units += chUnits;
  }
  return out;
}

export function KnowledgeGraph({ data, folders, currentDocId, onNodeClick }: KnowledgeGraphProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const fitViewRef = useRef<((animate?: boolean) => void) | null>(null);
  const onNodeClickRef = useRef(onNodeClick);
  onNodeClickRef.current = onNodeClick;

  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [hoverNode, setHoverNode] = useState<{ node: GraphNode; x: number; y: number } | null>(null);
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const viewportRef = useRef<{ width: number; height: number }>({ width: 960, height: 640 });
  const hasFittedRealSizeRef = useRef<boolean>(false);

  // 排除軟刪除與歷史遺留根目錄資料夾
  const activeFolders = useMemo(
    () =>
      (folders || []).filter(
        (f) => f && (!f.deletedAt || f.deletedAt === 0) && f.id !== 'folder-root' && f.name !== '根目錄'
      ),
    [folders]
  );

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    activeFolders.forEach((f) => map.set(f.id, f.name));
    return map;
  }, [activeFolders]);

  const rawNodes = useMemo(() => data?.nodes || [], [data?.nodes]);

  const folderNodeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const n of rawNodes) {
      const fId = n.folderId && n.folderId !== 'folder-root' && n.folderId !== 'root' ? n.folderId : '';
      if (!fId || !folderNameMap.has(fId)) {
        uncategorized += 1;
      } else {
        counts.set(fId, (counts.get(fId) || 0) + 1);
      }
    }
    return { counts, uncategorized };
  }, [rawNodes, folderNameMap]);

  // 若目前選取的資料夾已被刪除，自動切回全部
  useEffect(() => {
    if (
      selectedFolder !== 'all' &&
      selectedFolder !== '__uncategorized__' &&
      !activeFolders.some((f) => f.id === selectedFolder)
    ) {
      setSelectedFolder('all');
    }
  }, [selectedFolder, activeFolders]);

  // ResizeObserver 動態適配滿版容器尺寸（僅更新 viewBox 與首次置中，不銷毀模擬或重置拖曳結果）
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const rawW = Math.round(rect.width || el.clientWidth || 0);
      const rawH = Math.round(rect.height || el.clientHeight || 0);
      const nextW = Math.max(320, rawW || 960);
      const nextH = Math.max(260, rawH || 640);
      const changed = viewportRef.current.width !== nextW || viewportRef.current.height !== nextH;
      viewportRef.current = { width: nextW, height: nextH };
      if (svgRef.current) {
        const svgSel = d3.select(svgRef.current);
        svgSel.attr('viewBox', `0 0 ${nextW} ${nextH}`);
        svgSel.select('.nraft-graph-empty-text').attr('x', nextW / 2).attr('y', nextH / 2);
      }
      if (rawW > 0 && rawH > 0 && (!hasFittedRealSizeRef.current || changed && !hasFittedRealSizeRef.current)) {
        hasFittedRealSizeRef.current = true;
        fitViewRef.current?.(false);
      }
    };

    updateSize();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => updateSize());
      ro.observe(el);
    }
    window.addEventListener('resize', updateSize, { passive: true });
    return () => {
      window.removeEventListener('resize', updateSize);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!svgRef.current || !canvasRef.current) return;
    setHoverNode(null);

    const rect = canvasRef.current.getBoundingClientRect();
    const rawW = Math.round(rect.width || canvasRef.current.clientWidth || 0);
    const rawH = Math.round(rect.height || canvasRef.current.clientHeight || 0);
    if (rawW > 0 && rawH > 0) {
      viewportRef.current = { width: Math.max(320, rawW), height: Math.max(260, rawH) };
      hasFittedRealSizeRef.current = true;
    }
    const width = viewportRef.current.width;
    const height = viewportRef.current.height;

    const svgSelection = d3.select(svgRef.current);
    svgSelection.selectAll('*').remove();
    svgSelection.attr('viewBox', `0 0 ${width} ${height}`);

    // 1. 依資料夾篩選節點（指向非活躍資料夾的節點歸入未分類，與下拉計數一致）
    const filteredNodes: GraphNode[] = (
      selectedFolder === 'all'
        ? rawNodes
        : selectedFolder === '__uncategorized__'
          ? rawNodes.filter(
              (n) =>
                !n.folderId ||
                n.folderId === 'folder-root' ||
                n.folderId === 'root' ||
                !folderNameMap.has(n.folderId)
            )
          : rawNodes.filter((n) => n.folderId === selectedFolder)
    ).map((n) => ({ ...n }));

    if (filteredNodes.length === 0) {
      fitViewRef.current = null;
      svgSelection
        .append('text')
        .attr('class', 'nraft-graph-empty-text')
        .attr('x', width / 2)
        .attr('y', height / 2)
        .attr('text-anchor', 'middle')
        .attr('font-size', '14px')
        .text('目前尚無筆記節點，點擊左側「+ 新增文件」開始建立關聯');
      return;
    }

    // 2. 嚴格防護孤兒連線，防禦 d3.forceLink 崩潰破圖
    const validNodeIdSet = new Set(filteredNodes.map((n) => n.id));
    const validLinks = (data.links || [])
      .filter((l) => {
        const sId = typeof l.source === 'object' ? (l.source as any).id : l.source;
        const tId = typeof l.target === 'object' ? (l.target as any).id : l.target;
        return sId !== tId && validNodeIdSet.has(sId) && validNodeIdSet.has(tId);
      })
      .map((l) => ({
        source: typeof l.source === 'object' ? (l.source as any).id : l.source,
        target: typeof l.target === 'object' ? (l.target as any).id : l.target,
        label: l.label,
      }));

    const g = svgSelection.append('g').attr('class', 'nraft-graph-viewport');

    // Zoom 平移縮放
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.25, 4])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
        setZoomPercent(Math.round((event.transform?.k || 1) * 100));
      });
    zoomBehaviorRef.current = zoom;
    svgSelection.call(zoom);

    // 力導向模擬配置（含柔和向心引力防止無連線節點漂出畫面）
    const simulation = d3
      .forceSimulation(filteredNodes as any)
      .force('link', d3.forceLink(validLinks).id((d: any) => d.id).distance(130))
      .force('charge', d3.forceManyBody().strength(-320))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('x', d3.forceX(width / 2).strength(0.06))
      .force('y', d3.forceY(height / 2).strength(0.06))
      .force('collide', d3.forceCollide().radius(46));

    // 箭頭 marker
    svgSelection
      .append('defs')
      .append('marker')
      .attr('id', 'graph-arrow')
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('class', 'nraft-graph-arrow-path')
      .attr('d', 'M0,-5L10,0L0,5');

    // 繪製連線
    const link = g
      .append('g')
      .attr('class', 'links')
      .selectAll('line')
      .data(validLinks)
      .enter()
      .append('line')
      .attr('class', 'nraft-graph-link')
      .attr('stroke-width', 1.8)
      .attr('marker-end', 'url(#graph-arrow)');

    // 繪製節點群組
    const node = g
      .append('g')
      .attr('class', 'nodes')
      .selectAll('g')
      .data(filteredNodes)
      .enter()
      .append('g')
      .attr('class', (d: any) =>
        `nraft-graph-node ${d.id === currentDocId ? 'nraft-graph-node--current' : ''}`
      )
      .style('cursor', 'pointer')
      .on('click', (_, d: any) => {
        onNodeClickRef.current(d.id);
      })
      .on('mouseenter', (event, d: any) => {
        if (!canvasRef.current) return;
        const [x, y] = d3.pointer(event, canvasRef.current);
        const curW = viewportRef.current.width;
        const curH = viewportRef.current.height;
        const clampedX = Math.min(Math.max(12, x + 16), Math.max(12, curW - 270));
        const clampedY = Math.min(Math.max(12, y + 16), Math.max(12, curH - 110));
        setHoverNode({ node: d, x: clampedX, y: clampedY });
      })
      .on('mouseleave', () => setHoverNode(null))
      .call(
        d3
          .drag<any, any>()
          .on('start', (event, d) => {
            if (!event.active) simulation.alphaTarget(0.3).restart();
            d.fx = d.x;
            d.fy = d.y;
          })
          .on('drag', (event, d) => {
            d.fx = event.x;
            d.fy = event.y;
          })
          .on('end', (event, d) => {
            if (!event.active) simulation.alphaTarget(0);
            d.fx = null;
            d.fy = null;
          })
      );

    // 原生無障礙完整標題 Tooltip
    node.append('title').text((d: any) => d.title || '未命名');

    // 節點圓形
    node
      .append('circle')
      .attr('class', (d: any) =>
        `nraft-graph-node-circle ${d.id === currentDocId ? 'nraft-graph-node-circle--current' : ''}`
      )
      .attr('r', (d: any) => (d.id === currentDocId ? 11 : 8.5))
      .attr('stroke-width', 2.5);

    // 節點截斷文字標籤（完整標題由 Hover Tooltip 與 <title> 顯示）
    node
      .append('text')
      .attr('class', (d: any) =>
        `nraft-graph-node-label ${d.id === currentDocId ? 'nraft-graph-node-label--current' : ''}`
      )
      .text((d: any) => truncateGraphLabel(d.title, 22))
      .attr('x', 14)
      .attr('y', 4)
      .attr('font-size', '12.5px')
      .attr('font-weight', (d: any) => (d.id === currentDocId ? 600 : 500));

    const updatePositions = () => {
      link
        .attr('x1', (d: any) => d.source.x)
        .attr('y1', (d: any) => d.source.y)
        .attr('x2', (d: any) => d.target.x)
        .attr('y2', (d: any) => d.target.y);

      node.attr('transform', (d: any) => `translate(${d.x},${d.y})`);
    };

    const fitToView = (animate = false) => {
      const xs = filteredNodes.map((n: any) => n.x).filter((v) => typeof v === 'number' && !isNaN(v));
      const ys = filteredNodes.map((n: any) => n.y).filter((v) => typeof v === 'number' && !isNaN(v));
      if (xs.length === 0 || ys.length === 0) return;

      const curW = viewportRef.current.width;
      const curH = viewportRef.current.height;
      const minX = Math.min(...xs) - 70;
      const maxX = Math.max(...xs) + 170;
      const minY = Math.min(...ys) - 60;
      const maxY = Math.max(...ys) + 60;

      const contentW = Math.max(120, maxX - minX);
      const contentH = Math.max(120, maxY - minY);
      const scale = Math.min(1.25, Math.max(0.45, Math.min((curW - 64) / contentW, (curH - 64) / contentH)));
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      const tx = curW / 2 - midX * scale;
      const ty = curH / 2 - midY * scale;
      const targetTransform = d3.zoomIdentity.translate(tx, ty).scale(scale);

      if (animate) {
        svgSelection.transition().duration(280).call(zoom.transform as any, targetTransform);
      } else {
        svgSelection.call(zoom.transform as any, targetTransform);
      }
    };

    fitViewRef.current = fitToView;

    // 預熱模擬若干步，讓初始呈現立即居中且不晃動
    if (filteredNodes.length === 1) {
      filteredNodes[0].x = width / 2;
      filteredNodes[0].y = height / 2;
      updatePositions();
      fitToView(false);
    } else {
      for (let i = 0; i < 90; i++) {
        simulation.tick();
      }
      updatePositions();
      fitToView(false);
    }

    simulation.on('tick', updatePositions);

    return () => {
      simulation.stop();
    };
  }, [rawNodes, data?.links, selectedFolder, currentDocId, folderNameMap]);

  const handleZoomBy = useCallback((factor: number) => {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    d3.select(svgRef.current).transition().duration(180).call(zoomBehaviorRef.current.scaleBy as any, factor);
  }, []);

  const handleFitView = useCallback(() => {
    fitViewRef.current?.(true);
  }, []);

  return (
    <div class="nraft-visual-container" data-testid="knowledge-graph-view">
      <div class="nraft-visual-container__toolbar">
        <div class="nraft-visual-container__toolbar-left">
          <span class="nraft-visual-container__title">知識圖譜</span>
          <label class="nraft-visual-container__filter">
            <span class="nraft-visual-container__filter-label">篩選：</span>
            <select
              class="nraft-visual-container__select"
              value={selectedFolder}
              aria-label="依資料夾篩選知識圖譜節點"
              onChange={(e) => setSelectedFolder((e.target as HTMLSelectElement).value)}
            >
              <option value="all">全工作區筆記 ({rawNodes.length})</option>
              {folderNodeCounts.uncategorized > 0 && (
                <option value="__uncategorized__">未分類 ({folderNodeCounts.uncategorized})</option>
              )}
              {activeFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({folderNodeCounts.counts.get(f.id) || 0})
                </option>
              ))}
            </select>
          </label>
          <span class="nraft-visual-container__hint">
            點擊任一節點可直接切換至該文件
          </span>
        </div>

        <div class="nraft-visual-container__controls">
          <button
            type="button"
            class="nraft-visual-container__ctrl-btn"
            onClick={() => handleZoomBy(0.8)}
            title="縮小視圖"
            aria-label="縮小視圖"
          >
            −
          </button>
          <span class="nraft-visual-container__zoom-badge">{zoomPercent}%</span>
          <button
            type="button"
            class="nraft-visual-container__ctrl-btn"
            onClick={() => handleZoomBy(1.25)}
            title="放大視圖"
            aria-label="放大視圖"
          >
            +
          </button>
          <button
            type="button"
            class="nraft-visual-container__ctrl-btn nraft-visual-container__ctrl-btn--text"
            onClick={handleFitView}
            title="自動置中並適應視窗大小"
          >
            適應畫面
          </button>
        </div>
      </div>

      <div ref={canvasRef} class="nraft-visual-container__canvas">
        <svg ref={svgRef} class="nraft-visual-container__svg" width="100%" height="100%" />

        {hoverNode && (
          <div
            class="nraft-visual-container__tooltip"
            style={{
              left: `${hoverNode.x}px`,
              top: `${hoverNode.y}px`,
            }}
          >
            <strong class="nraft-visual-container__tooltip-title">
              {hoverNode.node.title || '未命名'}
            </strong>
            {hoverNode.node.folderId && folderNameMap.has(hoverNode.node.folderId) && (
              <div class="nraft-visual-container__tooltip-meta">
                資料夾：{folderNameMap.get(hoverNode.node.folderId)}
              </div>
            )}
            {hoverNode.node.excerpt ? (
              <span class="nraft-visual-container__tooltip-excerpt">
                {hoverNode.node.excerpt}
              </span>
            ) : (
              <span class="nraft-visual-container__tooltip-hint">點擊查看完整內容</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
