import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChartDataPoint,
  ChartInteractiveMetadata,
  ChartPlotArea,
  ReportChart,
  ReportTable,
} from '../types';

interface RenderedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ActiveInspection {
  points: ChartDataPoint[];
  primary: ChartDataPoint;
  anchorPx: { x: number; y: number };
  deltaPercent?: number | null;
  isInferred?: boolean;
}

interface InteractiveChartProps {
  chart: ReportChart;
  tables?: ReportTable[];
  className?: string;
  imageClassName?: string;
  isZoomed?: boolean;
}

const STOP_WORDS = new Set([
  'by', 'of', 'the', 'and', 'in', 'to', 'for', 'chart', 'png', 'csv', 'plot', 'graph',
]);

function tokenize(text: string): Set<string> {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const tokens = cleaned.split(/\s+/).filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  return new Set(tokens);
}

function formatCell(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === '') return 'N/A';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return 'N/A';
    if (Number.isInteger(val)) return val.toLocaleString();
    return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return String(val);
}

function toNumber(val: string | number | null | undefined): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,%\s,]/g, '');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function synthesizeMetadataFromTables(
  chart: ReportChart,
  tables?: ReportTable[],
): ChartInteractiveMetadata | null {
  if (!tables || tables.length === 0) return null;

  const fileStem = (chart.file || '').split('/').pop()?.replace(/\.[^.]+$/, '') || '';
  const chartTokens = tokenize(`${fileStem} ${chart.title || ''}`);

  let bestTable: ReportTable | null = null;
  let bestScore = 0;

  for (const table of tables) {
    if (!table.rows || table.rows.length === 0 || !table.columns || table.columns.length < 2) {
      continue;
    }
    const tableTokens = tokenize(table.title || '');
    let score = 0;
    for (const tok of chartTokens) {
      if (tableTokens.has(tok)) score += 2;
    }
    for (const col of table.columns) {
      const colTokens = tokenize(col);
      for (const tok of chartTokens) {
        if (colTokens.has(tok)) score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTable = table;
    }
  }

  if (!bestTable && tables.length === 1 && tables[0].rows.length > 0 && tables[0].columns.length >= 2) {
    bestTable = tables[0];
  }
  if (!bestTable) return null;

  const labelIdx = 0;
  let valueIdx = -1;
  for (let i = 1; i < bestTable.columns.length; i++) {
    const hasNum = bestTable.rows.slice(0, 8).some((row) => toNumber(row[i]) !== null);
    if (hasNum) {
      valueIdx = i;
      break;
    }
  }
  if (valueIdx === -1) valueIdx = 1;

  const plotArea: ChartPlotArea = { x: 0.12, y: 0.14, width: 0.82, height: 0.70 };
  const rows = bestTable.rows.slice(0, 50);
  const n = rows.length;
  const xLabel = bestTable.columns[labelIdx];
  const yLabel = bestTable.columns[valueIdx];

  const points: ChartDataPoint[] = rows.map((row, idx) => {
    const frac = n > 0 ? (idx + 0.5) / n : 0.5;
    const extra: Record<string, string | number | null> = {};
    let extraCount = 0;
    for (let c = 0; c < bestTable!.columns.length; c++) {
      if (c === labelIdx || c === valueIdx) continue;
      const cell = row[c];
      if (cell !== null && cell !== undefined && cell !== '') {
        extra[bestTable!.columns[c]] = formatCell(cell);
        extraCount++;
        if (extraCount >= 4) break;
      }
    }
    return {
      kind: 'point',
      x: Number((plotArea.x + frac * plotArea.width).toFixed(5)),
      y: 0.5,
      label: formatCell(row[labelIdx]),
      value: formatCell(row[valueIdx]),
      rawValue: toNumber(row[valueIdx]),
      xLabel,
      yLabel,
      extra: extraCount > 0 ? extra : undefined,
    };
  });

  if (points.length === 0) return null;

  return {
    type: chart.type || 'bar',
    xLabel,
    yLabel,
    plotArea,
    points,
    coordinateMode: 'inferred',
  };
}

function getRenderedImageBox(img: HTMLImageElement, container: HTMLElement): RenderedBox | null {
  const imgRect = img.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (!natW || !natH || !imgRect.width || !imgRect.height) {
    return null;
  }

  const boxRatio = imgRect.width / imgRect.height;
  const imageRatio = natW / natH;
  let renderedW = imgRect.width;
  let renderedH = imgRect.height;
  let innerOffsetX = 0;
  let innerOffsetY = 0;

  if (imageRatio > boxRatio) {
    renderedH = imgRect.width / imageRatio;
    innerOffsetY = (imgRect.height - renderedH) / 2;
  } else {
    renderedW = imgRect.height * imageRatio;
    innerOffsetX = (imgRect.width - renderedW) / 2;
  }

  return {
    left: imgRect.left - containerRect.left + innerOffsetX,
    top: imgRect.top - containerRect.top + innerOffsetY,
    width: renderedW,
    height: renderedH,
  };
}

function angleInWedge(angleDeg: number, startAngle: number, endAngle: number): boolean {
  const normalize = (a: number) => ((a % 360) + 360) % 360;
  const span = endAngle - startAngle;
  if (span >= 360) return true;
  const rel = normalize(angleDeg - startAngle);
  return rel >= 0 && rel <= span + 0.5;
}

function buildWedgeSvgPath(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngleDeg: number,
  endAngleDeg: number,
): string {
  const span = endAngleDeg - startAngleDeg;
  if (span >= 359.9) {
    return `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
  }
  const rad1 = (startAngleDeg * Math.PI) / 180;
  const rad2 = (endAngleDeg * Math.PI) / 180;
  // Matplotlib angles go CCW with +Y up; SVG screen Y goes down, so negate sin and sweep=0 (CCW on screen).
  const x1 = cx + rx * Math.cos(rad1);
  const y1 = cy - ry * Math.sin(rad1);
  const x2 = cx + rx * Math.cos(rad2);
  const y2 = cy - ry * Math.sin(rad2);
  const largeArc = span > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${x1} ${y1} A ${rx} ${ry} 0 ${largeArc} 0 ${x2} ${y2} Z`;
}

function isInsidePlotArea(nx: number, ny: number, plotArea?: ChartPlotArea, pad = 0.025): boolean {
  if (!plotArea) return nx >= 0.04 && nx <= 0.96 && ny >= 0.04 && ny <= 0.96;
  return (
    nx >= plotArea.x - pad &&
    nx <= plotArea.x + plotArea.width + pad &&
    ny >= plotArea.y - pad &&
    ny <= plotArea.y + plotArea.height + pad
  );
}

interface LineSlot {
  x: number;
  label: string;
  points: ChartDataPoint[];
}

export const InteractiveChart: React.FC<InteractiveChartProps> = ({
  chart,
  tables,
  className = '',
  imageClassName = '',
  isZoomed = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgError, setImgError] = useState(false);
  const [renderedBox, setRenderedBox] = useState<RenderedBox | null>(null);
  const [active, setActive] = useState<ActiveInspection | null>(null);

  useEffect(() => {
    setImgError(false);
    setActive(null);
  }, [chart.image]);

  const metadata = useMemo<ChartInteractiveMetadata | null>(() => {
    if (chart.interactive && Array.isArray(chart.interactive.points) && chart.interactive.points.length > 0) {
      return chart.interactive;
    }
    return synthesizeMetadataFromTables(chart, tables);
  }, [chart, tables]);

  const lineSlots = useMemo<LineSlot[]>(() => {
    if (!metadata || metadata.type !== 'line' || metadata.coordinateMode === 'inferred') return [];
    const grouped: LineSlot[] = [];
    const sorted = [...metadata.points].sort((a, b) => a.x - b.x);
    for (const pt of sorted) {
      const existing = grouped.find(
        (slot) => Math.abs(slot.x - pt.x) < 0.006 && slot.label === pt.label,
      );
      if (existing) {
        existing.points.push(pt);
      } else {
        grouped.push({ x: pt.x, label: pt.label, points: [pt] });
      }
    }
    return grouped;
  }, [metadata]);

  const updateBox = useCallback(() => {
    if (!imgRef.current || !containerRef.current) return;
    const box = getRenderedImageBox(imgRef.current, containerRef.current);
    if (box) setRenderedBox(box);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img) return;
    updateBox();
    const ro = new ResizeObserver(() => updateBox());
    ro.observe(container);
    ro.observe(img);
    return () => ro.disconnect();
  }, [updateBox, chart.image]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!metadata || !renderedBox || !containerRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const relX = e.clientX - containerRect.left;
      const relY = e.clientY - containerRect.top;

      const nx = (relX - renderedBox.left) / renderedBox.width;
      const ny = (relY - renderedBox.top) / renderedBox.height;

      if (nx < -0.02 || nx > 1.02 || ny < -0.02 || ny > 1.02) {
        setActive(null);
        return;
      }

      const points = metadata.points;
      const isInferred = metadata.coordinateMode === 'inferred';

      // Inferred table-backed mode: horizontal scan across plot area
      if (isInferred) {
        if (!isInsidePlotArea(nx, ny, metadata.plotArea, 0.03)) {
          setActive(null);
          return;
        }
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < points.length; i++) {
          const d = Math.abs(points[i].x - nx);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        const pt = points[bestIdx];
        setActive({
          points: [pt],
          primary: pt,
          anchorPx: {
            x: renderedBox.left + pt.x * renderedBox.width,
            y: Math.max(
              renderedBox.top + 16,
              Math.min(renderedBox.top + renderedBox.height - 16, relY),
            ),
          },
          isInferred: true,
        });
        return;
      }

      // Exact mode by chart type
      if (metadata.type === 'bar') {
        let hit: ChartDataPoint | null = null;
        for (const pt of points) {
          if (
            pt.bx !== undefined &&
            pt.by !== undefined &&
            pt.bw !== undefined &&
            pt.bh !== undefined
          ) {
            const padX = Math.max(pt.bw * 0.12, 0.004);
            if (
              nx >= pt.bx - padX &&
              nx <= pt.bx + pt.bw + padX &&
              ny >= pt.by - 0.015 &&
              ny <= pt.by + pt.bh + 0.015
            ) {
              hit = pt;
              break;
            }
          }
        }
        // Band snap inside plot area so even tiny bars are effortless to inspect
        if (!hit && isInsidePlotArea(nx, ny, metadata.plotArea, 0.02)) {
          let bestDist = Infinity;
          for (const pt of points) {
            const centerX = pt.bx !== undefined && pt.bw !== undefined ? pt.bx + pt.bw / 2 : pt.x;
            const maxSpan = pt.bw !== undefined ? Math.max(pt.bw * 0.9, 0.025) : 0.04;
            const d = Math.abs(nx - centerX);
            if (d <= maxSpan && d < bestDist) {
              bestDist = d;
              hit = pt;
            }
          }
        }
        if (hit) {
          setActive({
            points: [hit],
            primary: hit,
            anchorPx: {
              x: renderedBox.left + hit.x * renderedBox.width,
              y: renderedBox.top + hit.y * renderedBox.height,
            },
          });
        } else {
          setActive(null);
        }
        return;
      }

      if (metadata.type === 'barh') {
        let hit: ChartDataPoint | null = null;
        for (const pt of points) {
          if (
            pt.bx !== undefined &&
            pt.by !== undefined &&
            pt.bw !== undefined &&
            pt.bh !== undefined
          ) {
            const padY = Math.max(pt.bh * 0.12, 0.004);
            if (
              nx >= pt.bx - 0.015 &&
              nx <= pt.bx + pt.bw + 0.015 &&
              ny >= pt.by - padY &&
              ny <= pt.by + pt.bh + padY
            ) {
              hit = pt;
              break;
            }
          }
        }
        if (!hit && isInsidePlotArea(nx, ny, metadata.plotArea, 0.02)) {
          let bestDist = Infinity;
          for (const pt of points) {
            const centerY = pt.by !== undefined && pt.bh !== undefined ? pt.by + pt.bh / 2 : pt.y;
            const maxSpan = pt.bh !== undefined ? Math.max(pt.bh * 0.9, 0.025) : 0.04;
            const d = Math.abs(ny - centerY);
            if (d <= maxSpan && d < bestDist) {
              bestDist = d;
              hit = pt;
            }
          }
        }
        if (hit) {
          setActive({
            points: [hit],
            primary: hit,
            anchorPx: {
              x: renderedBox.left + hit.x * renderedBox.width,
              y: renderedBox.top + hit.y * renderedBox.height,
            },
          });
        } else {
          setActive(null);
        }
        return;
      }

      if (metadata.type === 'line' && lineSlots.length > 0) {
        if (!isInsidePlotArea(nx, ny, metadata.plotArea, 0.035)) {
          setActive(null);
          return;
        }
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < lineSlots.length; i++) {
          const d = Math.abs(lineSlots[i].x - nx);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        const slot = lineSlots[bestIdx];
        // Pick the series point closest vertically to the cursor as the primary anchor
        let primary = slot.points[0];
        let bestYDist = Infinity;
        for (const pt of slot.points) {
          const dy = Math.abs(pt.y - ny);
          if (dy < bestYDist) {
            bestYDist = dy;
            primary = pt;
          }
        }

        // Compute sequential percentage delta vs previous slot for single-series or primary series
        let deltaPercent: number | null = null;
        if (bestIdx > 0 && primary.rawValue !== null && primary.rawValue !== undefined) {
          const prevSlot = lineSlots[bestIdx - 1];
          const prevMatch = prevSlot.points.find((p) => p.series === primary.series) || prevSlot.points[0];
          if (prevMatch?.rawValue !== null && prevMatch?.rawValue !== undefined && prevMatch.rawValue !== 0) {
            deltaPercent = ((primary.rawValue - prevMatch.rawValue) / Math.abs(prevMatch.rawValue)) * 100;
          }
        }

        setActive({
          points: slot.points,
          primary,
          deltaPercent,
          anchorPx: {
            x: renderedBox.left + primary.x * renderedBox.width,
            y: renderedBox.top + primary.y * renderedBox.height,
          },
        });
        return;
      }

      if (metadata.type === 'pie') {
        let hit: ChartDataPoint | null = null;
        for (const pt of points) {
          if (
            pt.cx === undefined ||
            pt.cy === undefined ||
            pt.rx === undefined ||
            pt.ry === undefined ||
            pt.startAngle === undefined ||
            pt.endAngle === undefined ||
            pt.rx <= 0 ||
            pt.ry <= 0
          ) {
            continue;
          }
          const ux = (nx - pt.cx) / pt.rx;
          const uy = -(ny - pt.cy) / pt.ry; // flip Y back to math +Y up
          const dist = Math.hypot(ux, uy);
          if (dist <= 1.04) {
            const deg = ((Math.atan2(uy, ux) * 180) / Math.PI + 360) % 360;
            if (angleInWedge(deg, pt.startAngle, pt.endAngle)) {
              hit = pt;
              break;
            }
          }
        }
        if (hit) {
          setActive({
            points: [hit],
            primary: hit,
            anchorPx: {
              x: renderedBox.left + hit.x * renderedBox.width,
              y: renderedBox.top + hit.y * renderedBox.height,
            },
          });
        } else {
          setActive(null);
        }
        return;
      }

      if (metadata.type === 'heatmap') {
        let hit: ChartDataPoint | null = null;
        for (const pt of points) {
          if (
            pt.bx !== undefined &&
            pt.by !== undefined &&
            pt.bw !== undefined &&
            pt.bh !== undefined &&
            nx >= pt.bx &&
            nx <= pt.bx + pt.bw &&
            ny >= pt.by &&
            ny <= pt.by + pt.bh
          ) {
            hit = pt;
            break;
          }
        }
        if (hit) {
          setActive({
            points: [hit],
            primary: hit,
            anchorPx: {
              x: renderedBox.left + hit.x * renderedBox.width,
              y: renderedBox.top + hit.y * renderedBox.height,
            },
          });
        } else {
          setActive(null);
        }
        return;
      }

      // Scatter / generic nearest-point hit test
      let nearest: ChartDataPoint | null = null;
      let bestPxDist = Infinity;
      const maxRadiusPx = isZoomed ? 44 : 34;
      for (const pt of points) {
        const dx = (pt.x - nx) * renderedBox.width;
        const dy = (pt.y - ny) * renderedBox.height;
        const dist = Math.hypot(dx, dy);
        if (dist < bestPxDist && dist <= maxRadiusPx) {
          bestPxDist = dist;
          nearest = pt;
        }
      }
      if (nearest) {
        setActive({
          points: [nearest],
          primary: nearest,
          anchorPx: {
            x: renderedBox.left + nearest.x * renderedBox.width,
            y: renderedBox.top + nearest.y * renderedBox.height,
          },
        });
      } else {
        setActive(null);
      }
    },
    [metadata, renderedBox, lineSlots, isZoomed],
  );

  const handlePointerLeave = useCallback(() => {
    setActive(null);
  }, []);

  const extraEntries = useMemo(() => {
    if (!active?.primary.extra) return [];
    const primaryKey = (active.primary.series || active.primary.yLabel || '').toLowerCase();
    return Object.entries(active.primary.extra).filter(
      ([key]) => key.toLowerCase() !== primaryKey,
    );
  }, [active]);

  // Compute smart clamped tooltip position inside the container so it never overflows edges
  const tooltipStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!active || !containerRef.current) return undefined;
    const cw = containerRef.current.clientWidth || 320;
    const ch = containerRef.current.clientHeight || 220;
    const estWidth = active.points.length > 2 ? 235 : 210;
    const estHeight = 62 + Math.max(active.points.length, 1) * 22 + extraEntries.length * 18;
    const gap = 14;
    const edgePad = 8;

    const preferLeft = active.anchorPx.x > cw * 0.56;
    let left = preferLeft ? active.anchorPx.x - estWidth - gap : active.anchorPx.x + gap;
    left = Math.max(edgePad, Math.min(cw - estWidth - edgePad, left));

    let top = active.anchorPx.y - estHeight / 2;
    top = Math.max(edgePad, Math.min(ch - estHeight - edgePad, top));

    return { left, top };
  }, [active, extraEntries.length]);

  if (imgError || !chart.image) {
    return (
      <div
        className={`flex flex-col items-center justify-center p-6 bg-neutral-50 rounded-xl border border-dashed border-neutral-300 text-neutral-400 text-xs text-center min-h-[140px] w-full ${className}`}
      >
        <span>Chart image expired or unavailable</span>
      </div>
    );
  }

  const plotArea = metadata?.plotArea;
  const hasInteractive = Boolean(metadata && metadata.points.length > 0);

  return (
    <div
      ref={containerRef}
      onPointerMove={hasInteractive ? handlePointerMove : undefined}
      onPointerLeave={hasInteractive ? handlePointerLeave : undefined}
      className={`relative select-none flex items-center justify-center w-full h-full ${
        hasInteractive ? 'cursor-crosshair' : ''
      } ${className}`}
    >
      <img
        ref={imgRef}
        src={chart.image}
        alt={chart.title}
        draggable={false}
        onLoad={updateBox}
        onError={() => setImgError(true)}
        className={imageClassName}
      />

      {/* Precision SVG highlight overlay aligned 1:1 with the rendered image content box */}
      {renderedBox && active && metadata && (
        <svg
          className="pointer-events-none absolute z-10 overflow-visible"
          style={{
            left: renderedBox.left,
            top: renderedBox.top,
            width: renderedBox.width,
            height: renderedBox.height,
          }}
          width={renderedBox.width}
          height={renderedBox.height}
        >
          {/* Inferred scanline crosshair */}
          {active.isInferred && (
            <>
              <line
                x1={active.primary.x * renderedBox.width}
                x2={active.primary.x * renderedBox.width}
                y1={(plotArea?.y ?? 0.12) * renderedBox.height}
                y2={((plotArea?.y ?? 0.12) + (plotArea?.height ?? 0.72)) * renderedBox.height}
                stroke="#4285f4"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                strokeOpacity={0.75}
              />
              <circle
                cx={active.primary.x * renderedBox.width}
                cy={(plotArea?.y ?? 0.12) * renderedBox.height}
                r={4}
                fill="#4285f4"
                stroke="#ffffff"
                strokeWidth={1.5}
              />
            </>
          )}

          {/* Bar / Horizontal Bar highlight */}
          {!active.isInferred &&
            (metadata.type === 'bar' || metadata.type === 'barh') &&
            active.primary.bx !== undefined &&
            active.primary.by !== undefined &&
            active.primary.bw !== undefined &&
            active.primary.bh !== undefined && (
              <>
                {plotArea && metadata.type === 'bar' && (
                  <line
                    x1={plotArea.x * renderedBox.width}
                    x2={active.primary.x * renderedBox.width}
                    y1={active.primary.y * renderedBox.height}
                    y2={active.primary.y * renderedBox.height}
                    stroke={active.primary.color || '#4F46E5'}
                    strokeWidth={1.25}
                    strokeDasharray="3 3"
                    strokeOpacity={0.65}
                  />
                )}
                {plotArea && metadata.type === 'barh' && (
                  <line
                    x1={active.primary.x * renderedBox.width}
                    x2={active.primary.x * renderedBox.width}
                    y1={active.primary.y * renderedBox.height}
                    y2={(plotArea.y + plotArea.height) * renderedBox.height}
                    stroke={active.primary.color || '#06B6D4'}
                    strokeWidth={1.25}
                    strokeDasharray="3 3"
                    strokeOpacity={0.65}
                  />
                )}
                <rect
                  x={active.primary.bx * renderedBox.width}
                  y={active.primary.by * renderedBox.height}
                  width={Math.max(active.primary.bw * renderedBox.width, 2)}
                  height={Math.max(active.primary.bh * renderedBox.height, 2)}
                  fill="#ffffff"
                  fillOpacity={0.18}
                  stroke="#171717"
                  strokeWidth={2}
                  rx={2}
                />
                <circle
                  cx={active.primary.x * renderedBox.width}
                  cy={active.primary.y * renderedBox.height}
                  r={4.5}
                  fill={active.primary.color || '#4F46E5'}
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              </>
            )}

          {/* Line chart vertical crosshair + multi-series focus dots */}
          {!active.isInferred && metadata.type === 'line' && (
            <>
              <line
                x1={active.primary.x * renderedBox.width}
                x2={active.primary.x * renderedBox.width}
                y1={(plotArea?.y ?? 0.08) * renderedBox.height}
                y2={((plotArea?.y ?? 0.08) + (plotArea?.height ?? 0.78)) * renderedBox.height}
                stroke="#525252"
                strokeWidth={1.25}
                strokeDasharray="4 3"
                strokeOpacity={0.7}
              />
              {active.points.map((pt, idx) => (
                <g key={idx}>
                  <circle
                    cx={pt.x * renderedBox.width}
                    cy={pt.y * renderedBox.height}
                    r={9}
                    fill={pt.color || '#4F46E5'}
                    fillOpacity={0.22}
                  />
                  <circle
                    cx={pt.x * renderedBox.width}
                    cy={pt.y * renderedBox.height}
                    r={4.5}
                    fill={pt.color || '#4F46E5'}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                </g>
              ))}
            </>
          )}

          {/* Scatter plot crosshair + focus ring */}
          {!active.isInferred && metadata.type === 'scatter' && (
            <>
              {plotArea && (
                <>
                  <line
                    x1={plotArea.x * renderedBox.width}
                    x2={(plotArea.x + plotArea.width) * renderedBox.width}
                    y1={active.primary.y * renderedBox.height}
                    y2={active.primary.y * renderedBox.height}
                    stroke="#737373"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    strokeOpacity={0.55}
                  />
                  <line
                    x1={active.primary.x * renderedBox.width}
                    x2={active.primary.x * renderedBox.width}
                    y1={plotArea.y * renderedBox.height}
                    y2={(plotArea.y + plotArea.height) * renderedBox.height}
                    stroke="#737373"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    strokeOpacity={0.55}
                  />
                </>
              )}
              <circle
                cx={active.primary.x * renderedBox.width}
                cy={active.primary.y * renderedBox.height}
                r={10}
                fill={active.primary.color || '#8B5CF6'}
                fillOpacity={0.22}
              />
              <circle
                cx={active.primary.x * renderedBox.width}
                cy={active.primary.y * renderedBox.height}
                r={5}
                fill={active.primary.color || '#8B5CF6'}
                stroke="#ffffff"
                strokeWidth={2}
              />
            </>
          )}

          {/* Pie wedge highlight */}
          {!active.isInferred &&
            metadata.type === 'pie' &&
            active.primary.cx !== undefined &&
            active.primary.cy !== undefined &&
            active.primary.rx !== undefined &&
            active.primary.ry !== undefined &&
            active.primary.startAngle !== undefined &&
            active.primary.endAngle !== undefined && (
              <>
                <path
                  d={buildWedgeSvgPath(
                    active.primary.cx * renderedBox.width,
                    active.primary.cy * renderedBox.height,
                    active.primary.rx * renderedBox.width,
                    active.primary.ry * renderedBox.height,
                    active.primary.startAngle,
                    active.primary.endAngle,
                  )}
                  fill="#ffffff"
                  fillOpacity={0.22}
                  stroke="#171717"
                  strokeWidth={2.2}
                  strokeLinejoin="round"
                />
                <circle
                  cx={active.primary.x * renderedBox.width}
                  cy={active.primary.y * renderedBox.height}
                  r={4}
                  fill="#171717"
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              </>
            )}

          {/* Heatmap cell double-stroke focus highlight */}
          {!active.isInferred &&
            metadata.type === 'heatmap' &&
            active.primary.bx !== undefined &&
            active.primary.by !== undefined &&
            active.primary.bw !== undefined &&
            active.primary.bh !== undefined && (
              <>
                <rect
                  x={active.primary.bx * renderedBox.width}
                  y={active.primary.by * renderedBox.height}
                  width={active.primary.bw * renderedBox.width}
                  height={active.primary.bh * renderedBox.height}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={3.5}
                />
                <rect
                  x={active.primary.bx * renderedBox.width}
                  y={active.primary.by * renderedBox.height}
                  width={active.primary.bw * renderedBox.width}
                  height={active.primary.bh * renderedBox.height}
                  fill="none"
                  stroke="#171717"
                  strokeWidth={1.75}
                />
              </>
            )}
        </svg>
      )}

      {/* Floating data-point inspection tooltip */}
      {active && tooltipStyle && (
        <div
          style={tooltipStyle}
          className="pointer-events-none absolute z-30 min-w-[178px] max-w-[260px] rounded-xl border border-white/15 bg-neutral-900/95 px-3.5 py-2.5 text-white shadow-xl backdrop-blur-md transition-[left,top] duration-75 ease-out"
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-1.5 mb-1.5">
            <div className="min-w-0">
              {metadata?.type === 'heatmap' && active.primary.rowLabel && active.primary.colLabel ? (
                <>
                  <p className="text-[11px] font-bold text-white leading-tight truncate">
                    {active.primary.rowLabel}
                  </p>
                  <p className="text-[10px] text-neutral-400 truncate mt-0.5">
                    × {active.primary.colLabel}
                  </p>
                </>
              ) : (
                <>
                  {active.primary.xLabel && metadata?.type !== 'scatter' && (
                    <p className="text-[9px] font-semibold uppercase tracking-wider text-neutral-400 truncate">
                      {active.primary.xLabel}
                    </p>
                  )}
                  <p className="text-xs font-bold text-white leading-snug break-words">
                    {active.primary.label}
                  </p>
                </>
              )}
            </div>
            {active.isInferred && (
              <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-medium text-neutral-300">
                Table
              </span>
            )}
          </div>

          {/* Series / Primary Metric Values */}
          {metadata?.type === 'line' && active.points.length > 1 ? (
            <div className="space-y-1.5">
              {active.points.map((pt, idx) => (
                <div key={idx} className="flex items-center justify-between gap-3 text-xs">
                  <span className="flex items-center gap-1.5 min-w-0 text-neutral-300">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: pt.color || '#4F46E5' }}
                    />
                    <span className="truncate">{pt.series || pt.yLabel || 'Value'}</span>
                  </span>
                  <span className="font-mono font-bold tabular-nums text-white shrink-0">
                    {pt.value}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-center gap-1.5 text-[11px] text-neutral-300 truncate">
                {active.primary.color && (
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: active.primary.color }}
                  />
                )}
                <span className="truncate">
                  {active.primary.series || active.primary.yLabel || 'Value'}
                </span>
              </span>
              <span className="font-mono text-sm font-bold tabular-nums text-white shrink-0">
                {active.primary.value}
              </span>
            </div>
          )}

          {/* Share percentage or sequential delta */}
          {(active.primary.percent !== undefined && active.primary.percent !== null) && (
            <div className="mt-1 flex items-center justify-between text-[11px] text-neutral-300">
              <span>Share of total</span>
              <span className="font-mono font-semibold tabular-nums text-blue-300">
                {active.primary.percent.toFixed(1)}%
              </span>
            </div>
          )}

          {active.deltaPercent !== undefined && active.deltaPercent !== null && (
            <div className="mt-1 flex items-center justify-between text-[11px] text-neutral-300">
              <span>vs. previous</span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  active.deltaPercent > 0
                    ? 'text-emerald-400'
                    : active.deltaPercent < 0
                      ? 'text-rose-400'
                      : 'text-neutral-300'
                }`}
              >
                {active.deltaPercent > 0 ? '+' : ''}
                {active.deltaPercent.toFixed(1)}%
              </span>
            </div>
          )}

          {/* Additional row columns from the underlying CSV */}
          {extraEntries.length > 0 && (
            <div className="mt-2 pt-1.5 border-t border-white/10 space-y-1">
              {extraEntries.map(([key, val]) => (
                <div key={key} className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="text-neutral-400 truncate">{key}</span>
                  <span className="font-mono tabular-nums text-neutral-100 shrink-0">
                    {val === null ? '—' : String(val)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
