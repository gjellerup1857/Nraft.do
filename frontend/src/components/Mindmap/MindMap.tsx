import { h } from 'preact';
import { useEffect, useRef, useState, useCallback } from 'preact/hooks';
import * as d3 from 'd3';
import { MindmapNode } from '../../types';
import { truncateGraphLabel } from '../Graph/KnowledgeGraph';

interface MindMapProps {
  data: MindmapNode | null;
  onDocClick: (docId: string) => void;
}

export function MindMap({ data, onDocClick }: MindMapProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const fitViewRef = useRef<((animate?: boolean) => void) | null>(null);
  const expandAllRef = useRef<(() => void) | null>(null);
  const onDocClickRef = useRef(onDocClick);
  onDocClickRef.current = onDocClick;

  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [hoverInfo, setHoverInfo] = useState<{ name: string; type: 'folder' | 'doc'; x: number; y: number } | null>(
    null
  );
  const viewportRef = useRef<{ width: number; height: number }>({ width: 960, height: 640 });
  const hasFittedRealSizeRef = useRef<boolean>(false);

  // ResizeObserver 動態適配滿版容器尺寸（僅更新 viewBox，絕不銷毀樹狀折疊狀態與手動縮放）
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const rawW = Math.round(rect.width || el.clientWidth || 0);
      const rawH = Math.round(rect.height || el.clientHeight || 0);
      const nextW = Math.max(320, rawW || 960);
      const nextH = Math.max(260, rawH || 640);
      viewportRef.current = { width: nextW, height: nextH };
      if (svgRef.current) {
        const svgSel = d3.select(svgRef.current);
        svgSel.attr('viewBox', `0 0 ${nextW} ${nextH}`);
        svgSel.select('.nraft-graph-empty-text').attr('x', nextW / 2).attr('y', nextH / 2);
      }
      if (rawW > 0 && rawH > 0 && !hasFittedRealSizeRef.current) {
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
    setHoverInfo(null);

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

    if (!data) {
      fitViewRef.current = null;
      expandAllRef.current = null;
      svgSelection
        .append('text')
        .attr('class', 'nraft-graph-empty-text')
        .attr('x', width / 2)
        .attr('y', height / 2)
        .attr('text-anchor', 'middle')
        .attr('font-size', '14px')
        .text('載入心智圖資料中...');
      return;
    }

    const g = svgSelection.append('g').attr('class', 'nraft-mindmap-viewport');

    // 平移縮放支援（改由 zoom.transform 驅動，徹底消除初始偏移與拖曳跳動）
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.25, 3])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
        setZoomPercent(Math.round((event.transform?.k || 1) * 100));
      });
    zoomBehaviorRef.current = zoom;
    svgSelection.call(zoom);

    const root = d3.hierarchy<any>(data);
    const treeLayout = d3.tree<any>().nodeSize([44, 210]);

    const fitTreeToView = (animate = false) => {
      const descendants = root.descendants();
      if (descendants.length === 0) return;

      const curW = viewportRef.current.width;
      const curH = viewportRef.current.height;
      // 水平樹狀圖中 d.y 為橫座標 X，d.x 為縱座標 Y
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const d of descendants) {
        const px = d.y || 0;
        const py = d.x || 0;
        const hasKids = Boolean(d.children || (d as any)._children);
        const leftPad = hasKids ? 150 : 28;
        const rightPad = hasKids ? 36 : 200;
        minX = Math.min(minX, px - leftPad);
        maxX = Math.max(maxX, px + rightPad);
        minY = Math.min(minY, py - 28);
        maxY = Math.max(maxY, py + 28);
      }

      const contentW = Math.max(180, maxX - minX);
      const contentH = Math.max(120, maxY - minY);
      const pad = 48;
      const scale = Math.min(1.15, Math.max(0.38, Math.min((curW - pad * 2) / contentW, (curH - pad * 2) / contentH)));
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      const tx = curW / 2 - midX * scale;
      const ty = curH / 2 - midY * scale;
      const targetTransform = d3.zoomIdentity.translate(tx, ty).scale(scale);

      if (animate) {
        svgSelection.transition().duration(260).call(zoom.transform as any, targetTransform);
      } else {
        svgSelection.call(zoom.transform as any, targetTransform);
      }
    };

    const getNodeKey = (d: any): string => {
      if (d._stableKey) return d._stableKey;
      const rawId = d.data?.id;
      d._stableKey = rawId ? `${d.data?.type || 'folder'}:${rawId}` : 'mindmap-root';
      return d._stableKey;
    };

    const getNodeDisplayLabel = (d: any) => {
      const base = truncateGraphLabel(d.data.name || '未命名', 24);
      if (d._children && d._children.length > 0) {
        return `${base} (+${d._children.length})`;
      }
      return base;
    };

    const update = () => {
      treeLayout(root);

      const nodes = root.descendants();
      const links = root.links();

      // 繪製樹狀水平貝茲曲線
      const link = g
        .selectAll<SVGPathElement, any>('path.link')
        .data(links, (d: any) => getNodeKey(d.target));

      link
        .enter()
        .append('path')
        .attr('class', 'link nraft-mindmap-link')
        .attr('fill', 'none')
        .attr('stroke-width', 2)
        .merge(link as any)
        .attr('d', d3.linkHorizontal<any, any>().x((d) => d.y).y((d) => d.x));

      link.exit().remove();

      // 繪製節點群組
      const node = g
        .selectAll<SVGGElement, any>('g.node')
        .data(nodes, (d: any) => getNodeKey(d));

      const nodeEnter = node
        .enter()
        .append('g')
        .attr('class', (d: any) => `node nraft-mindmap-node nraft-mindmap-node--${d.data.type || 'folder'}`)
        .attr('transform', (d) => `translate(${d.y},${d.x})`)
        .style('cursor', 'pointer')
        .on('click', (_, d: any) => {
          if (d.data.type === 'doc') {
            onDocClickRef.current(d.data.id);
            return;
          }
          if (d.children) {
            d._children = d.children;
            d.children = null;
          } else if (d._children) {
            d.children = d._children;
            d._children = null;
          }
          update();
        })
        .on('mouseenter', (event, d: any) => {
          if (!canvasRef.current) return;
          const [x, y] = d3.pointer(event, canvasRef.current);
          const curW = viewportRef.current.width;
          const curH = viewportRef.current.height;
          const clampedX = Math.min(Math.max(12, x + 16), Math.max(12, curW - 260));
          const clampedY = Math.min(Math.max(12, y + 16), Math.max(12, curH - 80));
          setHoverInfo({
            name: d.data.name || '未命名',
            type: d.data.type === 'doc' ? 'doc' : 'folder',
            x: clampedX,
            y: clampedY,
          });
        })
        .on('mouseleave', () => setHoverInfo(null));

      nodeEnter.append('title').text((d: any) => d.data.name || '未命名');

      nodeEnter
        .append('circle')
        .attr('class', 'nraft-mindmap-circle')
        .attr('r', 7)
        .attr('stroke-width', 2.2);

      nodeEnter
        .append('text')
        .attr('class', 'nraft-mindmap-label')
        .attr('dy', '0.32em')
        .attr('font-size', '13px');

      const nodeMerged = nodeEnter.merge(node as any);
      nodeMerged.attr('transform', (d: any) => `translate(${d.y},${d.x})`);

      nodeMerged
        .select('circle')
        .attr('class', (d: any) => {
          if (d.data.type === 'doc') return 'nraft-mindmap-circle nraft-mindmap-circle--doc';
          return d._children
            ? 'nraft-mindmap-circle nraft-mindmap-circle--collapsed'
            : 'nraft-mindmap-circle nraft-mindmap-circle--folder';
        });

      nodeMerged
        .select('text')
        .attr('x', (d: any) => (d.children || d._children ? -13 : 13))
        .attr('text-anchor', (d: any) => (d.children || d._children ? 'end' : 'start'))
        .attr('font-weight', (d: any) => (d.depth <= 1 ? 600 : 500))
        .text((d: any) => getNodeDisplayLabel(d));

      node.exit().remove();
    };

    fitViewRef.current = fitTreeToView;
    expandAllRef.current = () => {
      const expandRecursive = (n: any) => {
        if (n._children) {
          n.children = n._children;
          n._children = null;
        }
        if (n.children) {
          n.children.forEach(expandRecursive);
        }
      };
      expandRecursive(root);
      update();
      fitTreeToView(true);
    };

    update();
    fitTreeToView(false);
  }, [data]);

  const handleZoomBy = useCallback((factor: number) => {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    d3.select(svgRef.current).transition().duration(180).call(zoomBehaviorRef.current.scaleBy as any, factor);
  }, []);

  const handleFitView = useCallback(() => {
    fitViewRef.current?.(true);
  }, []);

  const handleExpandAll = useCallback(() => {
    expandAllRef.current?.();
  }, []);

  return (
    <div class="nraft-visual-container" data-testid="mindmap-view">
      <div class="nraft-visual-container__toolbar">
        <div class="nraft-visual-container__toolbar-left">
          <span class="nraft-visual-container__title">層級心智導圖</span>
          <span class="nraft-visual-container__hint">
            點擊資料夾可折疊／展開，點擊筆記可直接開啟編輯
          </span>
        </div>

        <div class="nraft-visual-container__controls">
          <button
            type="button"
            class="nraft-visual-container__ctrl-btn nraft-visual-container__ctrl-btn--text"
            onClick={handleExpandAll}
            title="展開所有資料夾分支"
          >
            全部展開
          </button>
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

        {hoverInfo && (
          <div
            class="nraft-visual-container__tooltip"
            style={{
              left: `${hoverInfo.x}px`,
              top: `${hoverInfo.y}px`,
            }}
          >
            <strong class="nraft-visual-container__tooltip-title">{hoverInfo.name}</strong>
            <span class="nraft-visual-container__tooltip-hint">
              {hoverInfo.type === 'doc' ? '點擊開啟此筆記' : '點擊折疊或展開此資料夾'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
