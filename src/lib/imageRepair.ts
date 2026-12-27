import { isDocumentLine } from './documentLines';
import { removeEdgeStreaks } from './edgeStreaks';
import type { ManualRegionEdit, RepairOptions } from '../types/pdfRepair';

export interface ImageRepairStats {
  leftBordersRemoved: number;
  rightBordersRemoved: number;
  edgeStreaksRemoved: number;
  outerSpecksRemoved: number;
  tableBoxesProtected: number;
  stampRegionsDetected: number;
  purpleLinesRemoved: number;
  whiteStampStreaksFixed: number;
  darkStampStreaksFixed: number;
  documentInkSpecksRemoved: number;
  manualEditsApplied: number;
  modified: boolean;
}

export interface RawRgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function getLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isRedInk(r: number, g: number, b: number, sensitivity: number): boolean {
  const minDiff = Math.max(16, 32 - sensitivity); // sensitivity 6 => 26
  const minRatio = Math.max(1.12, 1.30 - sensitivity * 0.012);
  const maxGB = g > b ? g : b;
  return r > 95 && r - g > minDiff && r - b > minDiff && r > maxGB * minRatio;
}

function isNeutralDark(r: number, g: number, b: number, lumaThresh: number): boolean {
  const luma = getLuma(r, g, b);
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  return luma < lumaThresh && maxC - minC < 42;
}

function isPurpleLinePixel(r: number, g: number, b: number, sensitivity: number): boolean {
  // Purple/violet-magenta scanner artifact: R and B are higher than G, NOT red stamp ink (R >> B),
  // and either light/mid luminance or visibly chromatic purple (even over dark background).
  const avgRB = (r + b) * 0.5;
  const minDip = Math.max(2.5, 5.0 - sensitivity * 0.25); // sensitivity 6 => 3.5
  const luma = getLuma(r, g, b);
  if (r - b >= 18) return false; // Exclude red/orange stamp ink
  if (luma < 120 && avgRB - g < 18) return false; // Protect black printed text & dark neutral table lines
  return avgRB - g >= minDip && b >= g + 1.5;
}

interface TableBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Explicitly detects document content table bounding boxes from stacked horizontal dark neutral table lines.
 * Used as a hard safety boundary so table borders and column dividers are NEVER deleted.
 */
function detectContentTableBoxes(
  data: Uint8ClampedArray,
  width: number,
  height: number
): TableBox[] {
  if (width < 160 || height < 80) return [];
  const minSpan = Math.max(80, Math.round(width * 0.25));
  const horizLines: Array<{ y: number; x0: number; x1: number }> = [];

  for (let y = 2; y < height - 2; y += 2) {
    let runStart = -1;
    let gap = 0;
    let bestStart = -1;
    let bestEnd = -1;

    for (let x = 0; x < width; x++) {
      // Check 5px vertical neighborhood to accommodate slight scan skew on 1px top/bottom borders
      let darkHit = false;
      for (let dy = -2; dy <= 2; dy++) {
        const idx = ((y + dy) * width + x) * 4;
        if (isNeutralDark(data[idx], data[idx + 1], data[idx + 2], 185)) {
          darkHit = true;
          break;
        }
      }
      if (darkHit) {
        if (runStart === -1) runStart = x;
        gap = 0;
      } else if (runStart !== -1) {
        gap++;
        if (gap > 5) {
          const runEnd = x - gap;
          if (runEnd - runStart + 1 > bestEnd - bestStart + 1) {
            bestStart = runStart;
            bestEnd = runEnd;
          }
          runStart = -1;
        }
      }
    }
    if (runStart !== -1) {
      const runEnd = width - 1 - gap;
      if (runEnd - runStart + 1 > bestEnd - bestStart + 1) {
        bestStart = runStart;
        bestEnd = runEnd;
      }
    }

    if (bestEnd - bestStart + 1 >= minSpan) {
      horizLines.push({ y, x0: bestStart, x1: bestEnd });
    }
  }

  if (horizLines.length < 2) return [];

  // Group horizontal table lines with overlapping X intervals into content table boxes
  interface RawTableBox {
    x0s: number[];
    x1s: number[];
    y0: number;
    y1: number;
  }
  const boxes: RawTableBox[] = [];
  for (const line of horizLines) {
    let matched = false;
    for (const box of boxes) {
      const curX0 = box.x0s[Math.floor(box.x0s.length / 2)];
      const curX1 = box.x1s[Math.floor(box.x1s.length / 2)];
      const overlap = Math.min(curX1, line.x1) - Math.max(curX0, line.x0);
      const minW = Math.min(curX1 - curX0, line.x1 - line.x0);
      if (overlap >= minW * 0.5 && line.y - box.y1 <= Math.max(90, height * 0.28)) {
        box.x0s.push(line.x0);
        box.x1s.push(line.x1);
        box.y1 = Math.max(box.y1, line.y);
        matched = true;
        break;
      }
    }
    if (!matched) {
      boxes.push({ x0s: [line.x0], x1s: [line.x1], y0: line.y, y1: line.y });
    }
  }

  // Keep only true multi-line tables (height >= 20px) and compute robust x0/x1 medians over full-width rows
  // so partial internal dividers or 1-2 outlier black ink blots stuck to the table edge do not skew tb.x0 / tb.x1
  return boxes
    .filter((b) => b.y1 - b.y0 >= 20)
    .map((b) => {
      const spans = b.x0s.map((x0, idx) => b.x1s[idx] - x0 + 1);
      const sortedSpans = [...spans].sort((a, c) => a - c);
      const p80Span = sortedSpans[Math.min(sortedSpans.length - 1, Math.floor(sortedSpans.length * 0.8))];
      const fullX0: number[] = [];
      const fullX1: number[] = [];
      for (let i = 0; i < b.x0s.length; i++) {
        if (spans[i] >= p80Span * 0.88) {
          fullX0.push(b.x0s[i]);
          fullX1.push(b.x1s[i]);
        }
      }
      const s0 = (fullX0.length >= 2 ? fullX0 : [...b.x0s]).sort((a, c) => a - c);
      const s1 = (fullX1.length >= 2 ? fullX1 : [...b.x1s]).sort((a, c) => a - c);
      const idx0 = Math.min(s0.length - 1, Math.floor(s0.length * 0.2));
      const idx1 = Math.min(s1.length - 1, Math.floor(s1.length * 0.8));
      return {
        x0: s0[idx0],
        y0: b.y0,
        x1: s1[idx1],
        y1: b.y1,
      };
    });
}

/**
 * Rotate RGBA pixels from raw PDF XObject orientation into visual upright orientation
 * according to the PDF page /Rotate value (clockwise 0, 90, 180, 270).
 */
export function rotatePixelsToUpright(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rotation: number
): RawRgbaImage {
  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 0) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }

  if (rot === 180) {
    const out = new Uint8ClampedArray(data.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const srcIdx = (y * width + x) * 4;
        const dstX = width - 1 - x;
        const dstY = height - 1 - y;
        const dstIdx = (dstY * width + dstX) * 4;
        out[dstIdx] = data[srcIdx];
        out[dstIdx + 1] = data[srcIdx + 1];
        out[dstIdx + 2] = data[srcIdx + 2];
        out[dstIdx + 3] = data[srcIdx + 3];
      }
    }
    return { width, height, data: out };
  }

  if (rot === 90) {
    const outW = height;
    const outH = width;
    const out = new Uint8ClampedArray(data.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const srcIdx = (y * width + x) * 4;
        const dstX = height - 1 - y;
        const dstY = x;
        const dstIdx = (dstY * outW + dstX) * 4;
        out[dstIdx] = data[srcIdx];
        out[dstIdx + 1] = data[srcIdx + 1];
        out[dstIdx + 2] = data[srcIdx + 2];
        out[dstIdx + 3] = data[srcIdx + 3];
      }
    }
    return { width: outW, height: outH, data: out };
  }

  // rot === 270
  const outW = height;
  const outH = width;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 4;
      const dstX = y;
      const dstY = width - 1 - x;
      const dstIdx = (dstY * outW + dstX) * 4;
      out[dstIdx] = data[srcIdx];
      out[dstIdx + 1] = data[srcIdx + 1];
      out[dstIdx + 2] = data[srcIdx + 2];
      out[dstIdx + 3] = data[srcIdx + 3];
    }
  }
  return { width: outW, height: outH, data: out };
}

/**
 * Inverse rotation back to original PDF XObject orientation.
 */
export function unrotatePixelsFromUpright(
  data: Uint8ClampedArray,
  uprightW: number,
  uprightH: number,
  rotation: number
): RawRgbaImage {
  const rot = ((rotation % 360) + 360) % 360;
  const inverseRot = (360 - rot) % 360;
  return rotatePixelsToUpright(data, uprightW, uprightH, inverseRot);
}

function estimatePaperColor(data: Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  const stepY = Math.max(1, Math.floor(height / 80));
  const bands = [
    [Math.floor(width * 0.08), Math.floor(width * 0.16)],
    [Math.floor(width * 0.84), Math.floor(width * 0.92)],
  ];

  for (let y = Math.floor(height * 0.05); y < Math.floor(height * 0.95); y += stepY) {
    for (const [xStart, xEnd] of bands) {
      const stepX = Math.max(1, Math.floor((xEnd - xStart) / 10));
      for (let x = xStart; x < xEnd; x += stepX) {
        const idx = (y * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const luma = getLuma(r, g, b);
        if (luma > 210 && Math.max(r, g, b) - Math.min(r, g, b) < 25) {
          rs.push(r);
          gs.push(g);
          bs.push(b);
        }
      }
    }
  }

  if (rs.length < 10) return [255, 255, 255];
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  return [rs[mid], gs[mid], bs[mid]];
}

function sampleRowPaperColor(
  data: Uint8ClampedArray,
  width: number,
  y: number,
  xFrom: number,
  xTo: number,
  fallback: [number, number, number]
): [number, number, number] {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const clampedFrom = Math.max(0, xFrom);
  const clampedTo = Math.min(width - 1, xTo);
  for (let x = clampedFrom; x <= clampedTo; x++) {
    const idx = (y * width + x) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    if (getLuma(r, g, b) > 218 && Math.max(r, g, b) - Math.min(r, g, b) < 25) {
      sumR += r;
      sumG += g;
      sumB += b;
      count++;
    }
  }
  if (count >= 3) {
    return [Math.round(sumR / count), Math.round(sumG / count), Math.round(sumB / count)];
  }
  return fallback;
}

/**
 * Algorithm 1: Detect & erase thick black vertical stripes right next to the left & right edges of the page (Hình 1).
 * Automatically locates outer uniform padding (if any) so it targets the actual scanned page edges accurately
 * without touching interior table borders or text.
 */
function removeEdgeBorders(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: RepairOptions,
  paperBg: [number, number, number],
  tableBoxes: TableBox[]
): { leftRemoved: number; rightRemoved: number; specksRemoved: number } {
  const maxPadSearch = Math.min(Math.floor(width * 0.65), 360);
  const scanBandPx = Math.max(
    14,
    Math.min(Math.floor(width * 0.35), Math.round(width * (options.borderMarginPercent / 100)))
  );
  const darkThresh = options.borderDarkThreshold;

  // Detect uniform blank/gray outer padding before the scanned page content starts
  const detectPageEdge = (side: 'left' | 'right'): number => {
    const startX = side === 'left' ? 0 : width - 1;
    const step = side === 'left' ? 1 : -1;
    const yStep = Math.max(1, Math.floor(height / 150));
    let firstInkX = -1;

    for (let s = 0; s < maxPadSearch; s++) {
      const x = startX + s * step;
      let darkInCol = 0;
      let redInCol = 0;
      let samples = 0;
      for (let y = Math.floor(height * 0.05); y < Math.floor(height * 0.95); y += yStep) {
        samples++;
        const idx = (y * width + x) * 4;
        if (isRedInk(data[idx], data[idx + 1], data[idx + 2], options.stampSensitivity)) {
          redInCol++;
        } else if (getLuma(data[idx], data[idx + 1], data[idx + 2]) < darkThresh) {
          darkInCol++;
        }
      }
      if (firstInkX === -1 && (darkInCol > 0 || redInCol > 0)) {
        firstInkX = x;
      }
      if (darkInCol / Math.max(1, samples) >= 0.16) {
        const anchor = firstInkX !== -1 ? firstInkX : x;
        return Math.max(0, Math.min(width - 1, anchor - step * 2));
      }
      // If we hit normal text/table well inside the padding search, anchor at firstInkX
      if (firstInkX !== -1 && Math.abs(x - firstInkX) > 20) {
        return Math.max(0, Math.min(width - 1, firstInkX - step * 2));
      }
    }
    return startX;
  };

  // Bản gốc lấy nét mực đầu tiên làm mép trang, nên trang có mép sạch thì viền bảng, khung, số trang bị coi là sọc.
  // Chỉ dời mép vào trong khi tại đó đúng là sọc ở mép giấy.
  const confirmPageEdge = (side: 'left' | 'right', edge: number): number => {
    const outer = side === 'left' ? 0 : width - 1;
    if (!options.cleanEdgeStreaks || Math.abs(edge - outer) <= scanBandPx * 0.15) return edge;
    const step = side === 'left' ? 1 : -1;
    const reach = Math.max(12, Math.round(width * 0.015));
    const yStep = Math.max(1, Math.floor(height / 300));
    let rows = 0;
    let darkRows = 0;
    for (let y = 0; y < height; y += yStep) {
      rows++;
      for (let i = 0; i < reach; i++) {
        const x = edge + i * step;
        if (x < 0 || x >= width) break;
        const idx = (y * width + x) * 4;
        if (getLuma(data[idx], data[idx + 1], data[idx + 2]) < darkThresh) {
          darkRows++;
          break;
        }
      }
    }
    if (darkRows >= rows * 0.85) return edge;
    // Sọc đứt quãng vẫn là mép trang nếu phía ngoài nó là nền khác màu giấy
    const medianLuma = (from: number, to: number): number => {
      const values: number[] = [];
      for (let y = 0; y < height; y += yStep * 3) {
        for (let x = Math.max(0, from); x <= Math.min(width - 1, to); x += 3) {
          const idx = (y * width + x) * 4;
          values.push(getLuma(data[idx], data[idx + 1], data[idx + 2]));
        }
      }
      return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 255;
    };
    const outside = side === 'left' ? medianLuma(0, edge - 3) : medianLuma(edge + 3, width - 1);
    const inside = medianLuma(Math.round(width * 0.3), Math.round(width * 0.7));
    return darkRows >= rows * 0.5 && Math.abs(outside - inside) >= 5 ? edge : outer;
  };

  const pageLeftEdge = confirmPageEdge('left', detectPageEdge('left'));
  const pageRightEdge = confirmPageEdge('right', detectPageEdge('right'));

  let leftRemoved = 0;
  let rightRemoved = 0;
  let specksRemoved = 0;

  const processSide = (side: 'left' | 'right') => {
    const xMin = side === 'left' ? pageLeftEdge : Math.max(0, pageRightEdge - scanBandPx + 1);
    const xMax = side === 'left' ? Math.min(width - 1, pageLeftEdge + scanBandPx - 1) : pageRightEdge;
    const zoneW = xMax - xMin + 1;
    if (zoneW <= 2) return 0;

    const isInsideAnyTableBox = (x: number, y: number): boolean => {
      for (const tb of tableBoxes) {
        if (x >= tb.x0 && x <= tb.x1 && y >= tb.y0 - 2 && y <= tb.y1 + 2) {
          return true;
        }
      }
      return false;
    };

    // 1. Raw dark pixel mask inside the outer edge zone (skip table interior so blots stuck outside tb.x0/tb.x1 separate cleanly)
    const rawDark = new Uint8Array(zoneW * height);
    for (let y = 0; y < height; y++) {
      for (let lx = 0; lx < zoneW; lx++) {
        const x = xMin + lx;
        if (isInsideAnyTableBox(x, y)) continue;
        const idx = (y * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        if (!isRedInk(r, g, b, options.stampSensitivity) && getLuma(r, g, b) < darkThresh) {
          rawDark[y * zoneW + lx] = 1;
        }
      }
    }

    // 1b. Suppress horizontal table-line runs inside zoneW unless a pixel also sits on a tall vertical stripe,
    // so horizontal table grid lines cannot bridge separate table columns or text into a single component.
    const colVerticalCount = new Int32Array(zoneW);
    for (let lx = 0; lx < zoneW; lx++) {
      let c = 0;
      for (let y = 0; y < height; y++) {
        if (rawDark[y * zoneW + lx]) c++;
      }
      colVerticalCount[lx] = c;
    }

    const minHorizLineRun = Math.max(18, Math.round(width * 0.03));
    for (let y = 0; y < height; y++) {
      let lx = 0;
      while (lx < zoneW) {
        if (!rawDark[y * zoneW + lx]) {
          lx++;
          continue;
        }
        let endLx = lx;
        while (endLx + 1 < zoneW && rawDark[y * zoneW + endLx + 1]) {
          endLx++;
        }
        const runLen = endLx - lx + 1;
        if (runLen >= minHorizLineRun) {
          for (let k = lx; k <= endLx; k++) {
            // Keep pixel only if this column itself has very dense solid vertical stripe (>50% height)
            if (colVerticalCount[k] < height * 0.5) {
              rawDark[y * zoneW + k] = 0;
            }
          }
        }
        lx = endLx + 1;
      }
    }

    // 2. Vertically bridged mask (close small 1-3px vertical gaps for vertical bar grouping; do not bridge horizontally across columns)
    const bridged = new Uint8Array(zoneW * height);
    for (let y = 0; y < height; y++) {
      for (let lx = 0; lx < zoneW; lx++) {
        if (!rawDark[y * zoneW + lx]) continue;
        const y0 = Math.max(0, y - 3);
        const y1 = Math.min(height - 1, y + 3);
        for (let yy = y0; yy <= y1; yy++) {
          bridged[yy * zoneW + lx] = 1;
        }
      }
    }

    // Helper: checks if a vertical component is part of a detected content table or intersects interior horizontal table lines
    const isProtectedTableVertical = (
      globalMinX: number,
      globalMaxX: number,
      minY: number,
      maxY: number,
      compW: number,
      touchesOuter: boolean,
      isSolidBlot: boolean,
      medianRowW: number,
      fillRatio: number
    ): boolean => {
      // Thick solid ink blots lying strictly outside the table's outer boundary are NEVER table borders
      const strictlyOutsideTable =
        tableBoxes.length > 0 &&
        tableBoxes.some(
          (tb) =>
            maxY >= tb.y0 - 4 &&
            minY <= tb.y1 + 4 &&
            ((side === 'left' && globalMaxX < tb.x0) || (side === 'right' && globalMinX > tb.x1))
        );
      if (strictlyOutsideTable && (isSolidBlot || (medianRowW >= 3 && fillRatio >= 0.55))) {
        return false;
      }

      // Check 1: Inside or overlapping a detected content table box
      for (const tb of tableBoxes) {
        const xInsideTable = globalMaxX >= tb.x0 && globalMinX <= tb.x1;
        const yOverlapsTable = maxY >= tb.y0 - 4 && minY <= tb.y1 + 4;
        if (xInsideTable && yOverlapsTable) {
          const spansOutsideTableHeight =
            minY < tb.y0 - Math.max(20, height * 0.08) ||
            maxY > tb.y1 + Math.max(20, height * 0.08);
          if (!(touchesOuter && medianRowW >= 3 && fillRatio >= 0.55 && spansOutsideTableHeight)) {
            return true;
          }
        }
      }

      // Check 2: Count distinct horizontal dark lines extending into the page interior from this vertical component
      const checkLimit = Math.max(32, Math.round(width * 0.065));
      const scanStepY = Math.max(1, Math.floor((maxY - minY + 1) / 45));
      let crossingRows = 0;
      let lastHitY = -999;

      for (let ry = minY; ry <= maxY; ry += scanStepY) {
        if (ry - lastHitY < 6) continue;
        let continuousRun = 0;
        for (let step = 1; step <= checkLimit; step++) {
          const gx = side === 'left' ? globalMaxX + step : globalMinX - step;
          if (gx < 0 || gx >= width) break;
          let anyDarkVert = false;
          for (let oy = -2; oy <= 2; oy++) {
            const sy = ry + oy;
            if (sy < 0 || sy >= height) continue;
            const sIdx = (sy * width + gx) * 4;
            if (getLuma(data[sIdx], data[sIdx + 1], data[sIdx + 2]) < darkThresh + 30) {
              anyDarkVert = true;
              break;
            }
          }
          if (anyDarkVert) continuousRun++;
          else break;
        }
        if (continuousRun >= checkLimit * 0.72) {
          crossingRows++;
          lastHitY = ry;
          if (crossingRows >= 2) return true;
        }
      }

      return false;
    };

    // 3. Connected components on bridged mask
    const visited = new Uint8Array(zoneW * height);
    const queue = new Int32Array(zoneW * height);
    let barsRemoved = 0;

    for (let y = 0; y < height; y++) {
      for (let lx = 0; lx < zoneW; lx++) {
        const startPos = y * zoneW + lx;
        if (!bridged[startPos] || visited[startPos]) continue;

        let head = 0;
        let tail = 0;
        queue[tail++] = startPos;
        visited[startPos] = 1;

        let minLx = lx;
        let maxLx = lx;
        let minY = y;
        let maxY = y;
        let rawCount = 0;
        const compCells: number[] = [];

        while (head < tail) {
          const cur = queue[head++];
          compCells.push(cur);
          const cy = Math.floor(cur / zoneW);
          const clx = cur - cy * zoneW;
          if (rawDark[cur]) rawCount++;
          if (clx < minLx) minLx = clx;
          if (clx > maxLx) maxLx = clx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nlx = clx + dx;
              if (nlx < 0 || nlx >= zoneW) continue;
              const nPos = ny * zoneW + nlx;
              if (bridged[nPos] && !visited[nPos]) {
                visited[nPos] = 1;
                queue[tail++] = nPos;
              }
            }
          }
        }

        const spanY = (maxY - minY + 1) / height;
        const compW = maxLx - minLx + 1;
        const compH = maxY - minY + 1;
        const globalMinX = xMin + minLx;
        const globalMaxX = xMin + maxLx;
        const touchesOuter =
          side === 'left'
            ? globalMinX <= pageLeftEdge + 6
            : globalMaxX >= pageRightEdge - 6;

        // Measure per-row horizontal thickness & vertical coverage so text columns near edges are never misclassified as solid bars
        const rowCounts = new Map<number, number>();
        for (const cur of compCells) {
          if (!rawDark[cur]) continue;
          const cy = Math.floor(cur / zoneW);
          rowCounts.set(cy, (rowCounts.get(cy) || 0) + 1);
        }
        const rowWidths = Array.from(rowCounts.values()).sort((a, b) => a - b);
        const medianRowW = rowWidths.length > 0 ? rowWidths[Math.floor(rowWidths.length / 2)] : 0;
        const verticalFill = rowCounts.size / Math.max(1, compH);

        // Thick/tall black edge stripe OR solid dark ink blot stuck in the outer margin
        const fillRatio = rawCount / Math.max(1, compW * compH);
        const isSolidEdgeBlot =
          touchesOuter && compW >= 3 && compH >= 10 && rawCount >= 24 && fillRatio >= 0.45;
        const isDenseVerticalBar =
          verticalFill >= 0.65 && compW <= Math.max(28, Math.round(width * 0.035));
        const isTallBar =
          isSolidEdgeBlot ||
          (isDenseVerticalBar &&
            ((spanY >= 0.28 && rawCount >= Math.max(30, height * 0.15)) ||
              (touchesOuter && spanY >= 0.12 && rawCount >= 24)));

        if (isTallBar) {
          if (
            !isProtectedTableVertical(
              globalMinX,
              globalMaxX,
              minY,
              maxY,
              compW,
              touchesOuter,
              isSolidEdgeBlot,
              medianRowW,
              fillRatio
            )
          ) {
            barsRemoved++;
            for (const cur of compCells) {
              const cy = Math.floor(cur / zoneW);
              const clx = cur - cy * zoneW;
              const gx = xMin + clx;
              if (isInsideAnyTableBox(gx, cy)) continue;

              const sampleStart = side === 'left' ? globalMaxX + 6 : Math.max(0, globalMinX - 24);
              const sampleEnd = side === 'left' ? Math.min(width - 1, globalMaxX + 24) : globalMinX - 6;
              const bg = sampleRowPaperColor(data, width, cy, sampleStart, sampleEnd, paperBg);

              for (let fx = -1; fx <= 1; fx++) {
                const tx = gx + fx;
                if (tx < 0 || tx >= width || isInsideAnyTableBox(tx, cy)) continue;
                const tIdx = (cy * width + tx) * 4;
                const tr = data[tIdx];
                const tg = data[tIdx + 1];
                const tb = data[tIdx + 2];
                const isPinkOrRed =
                  isRedInk(tr, tg, tb, options.stampSensitivity) ||
                  (tr > 130 && tr - tg > 12 && tr - tb > 12);
                if (!isPinkOrRed && getLuma(tr, tg, tb) < 228) {
                  data[tIdx] = bg[0];
                  data[tIdx + 1] = bg[1];
                  data[tIdx + 2] = bg[2];
                }
              }
            }
          }
        } else if (options.cleanOuterSpecks) {
          const outerLimit = Math.max(8, Math.round(width * 0.035));
          const inOuterSpeckZone =
            side === 'left'
              ? globalMaxX < pageLeftEdge + outerLimit
              : globalMinX > pageRightEdge - outerLimit;
          // Only erase tiny isolated dust specks (<=8x8, <=28px) that have no adjacent text characters on the same horizontal line
          if (
            inOuterSpeckZone &&
            compW <= 8 &&
            compH <= 8 &&
            rawCount <= 28 &&
            !isInsideAnyTableBox(globalMinX, minY) &&
            !isInsideAnyTableBox(globalMaxX, maxY)
          ) {
            let hasAdjacentText = false;
            const textRadX = Math.max(10, Math.round(width * 0.014));
            for (let sy = Math.max(0, minY - 2); sy <= Math.min(height - 1, maxY + 2) && !hasAdjacentText; sy++) {
              for (
                let sx = Math.max(0, globalMinX - textRadX);
                sx <= Math.min(width - 1, globalMaxX + textRadX);
                sx++
              ) {
                if (sx >= globalMinX - 1 && sx <= globalMaxX + 1 && sy >= minY - 1 && sy <= maxY + 1) {
                  continue;
                }
                const sIdx = (sy * width + sx) * 4;
                if (getLuma(data[sIdx], data[sIdx + 1], data[sIdx + 2]) < darkThresh + 20) {
                  hasAdjacentText = true;
                  break;
                }
              }
            }
            if (!hasAdjacentText) {
              specksRemoved++;
              for (const cur of compCells) {
                const cy = Math.floor(cur / zoneW);
                const clx = cur - cy * zoneW;
                const gx = xMin + clx;
                if (isInsideAnyTableBox(gx, cy)) continue;
                const tIdx = (cy * width + gx) * 4;
                const tr = data[tIdx];
                const tg = data[tIdx + 1];
                const tb = data[tIdx + 2];
                const isPinkOrRed =
                  isRedInk(tr, tg, tb, options.stampSensitivity) ||
                  (tr > 130 && tr - tg > 12 && tr - tb > 12);
                if (!isPinkOrRed && getLuma(tr, tg, tb) < 225) {
                  data[tIdx] = paperBg[0];
                  data[tIdx + 1] = paperBg[1];
                  data[tIdx + 2] = paperBg[2];
                }
              }
            }
          }
        }
      }
    }

    return barsRemoved;
  };

  leftRemoved = processSide('left');
  rightRemoved = processSide('right');

  return { leftRemoved, rightRemoved, specksRemoved };
}

interface StampBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  coreY0: number;
  coreY1: number;
  redCount: number;
}

function detectRedStampRegions(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sensitivity: number
): { boxes: StampBox[]; redMask: Uint8Array } {
  const redMask = new Uint8Array(width * height);
  const cellSize = Math.max(6, Math.round(Math.min(width, height) / 140));
  const gridW = Math.ceil(width / cellSize);
  const gridH = Math.ceil(height / cellSize);
  const cellCounts = new Int32Array(gridW * gridH);

  for (let y = 0; y < height; y++) {
    const gy = Math.floor(y / cellSize);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (isRedInk(data[idx], data[idx + 1], data[idx + 2], sensitivity)) {
        redMask[y * width + x] = 1;
        const gx = Math.floor(x / cellSize);
        cellCounts[gy * gridW + gx]++;
      }
    }
  }

  // Dilate active grid cells by 1 cell so words/rings inside the same stamp merge cleanly without pulling in distant noise
  const activeGrid = new Uint8Array(gridW * gridH);
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      if (cellCounts[gy * gridW + gx] >= 3) {
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= gridH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= gridW) continue;
            activeGrid[ny * gridW + nx] = 1;
          }
        }
      }
    }
  }

  const visited = new Uint8Array(gridW * gridH);
  const queue = new Int32Array(gridW * gridH);
  const boxes: StampBox[] = [];
  const pad = Math.max(10, Math.round(width * 0.012));

  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      const start = gy * gridW + gx;
      if (!activeGrid[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minGx = gx;
      let maxGx = gx;
      let minGy = gy;
      let maxGy = gy;
      let totalRed = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cy = Math.floor(cur / gridW);
        const cx = cur - cy * gridW;
        totalRed += cellCounts[cur];
        if (cx < minGx) minGx = cx;
        if (cx > maxGx) maxGx = cx;
        if (cy < minGy) minGy = cy;
        if (cy > maxGy) maxGy = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= gridH) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= gridW) continue;
            const nPos = ny * gridW + nx;
            if (activeGrid[nPos] && !visited[nPos]) {
              visited[nPos] = 1;
              queue[tail++] = nPos;
            }
          }
        }
      }

      const x0 = Math.max(0, minGx * cellSize - pad);
      const y0 = Math.max(0, minGy * cellSize - pad);
      const x1 = Math.min(width - 1, (maxGx + 1) * cellSize + pad);
      const y1 = Math.min(height - 1, (maxGy + 1) * cellSize + pad);
      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;

      if (totalRed >= 80 && bw >= 24 && bh >= 24) {
        // Measure tight vertical core of red pixels inside this box (excluding outer pad)
        let coreY0 = y1;
        let coreY1 = y0;
        for (let yy = y0; yy <= y1; yy++) {
          let rowReds = 0;
          for (let xx = x0; xx <= x1; xx++) {
            if (redMask[yy * width + xx]) rowReds++;
          }
          if (rowReds >= 3) {
            if (yy < coreY0) coreY0 = yy;
            if (yy > coreY1) coreY1 = yy;
          }
        }
        if (coreY1 > coreY0 + 12) {
          boxes.push({ x0, y0, x1, y1, coreY0, coreY1, redCount: totalRed });
        }
      }
    }
  }

  return { boxes, redMask };
}

function isAnyInkPixel(
  data: Uint8ClampedArray,
  redMask: Uint8Array,
  width: number,
  x: number,
  y: number
): boolean {
  if (redMask[y * width + x]) return true;
  const idx = (y * width + x) * 4;
  return getLuma(data[idx], data[idx + 1], data[idx + 2]) < 195;
}

/**
 * Directional vertical interpolation between row topY and botY across [xStart .. xEnd].
 * Connects diagonal red stamp arcs & black signature strokes smoothly without staircase breaks.
 */
function bridgeHorizontalBand(
  data: Uint8ClampedArray,
  redMask: Uint8Array,
  width: number,
  height: number,
  xStart: number,
  xEnd: number,
  y0: number,
  y1: number
): void {
  const topY = Math.max(0, y0 - 1);
  const botY = Math.min(height - 1, y1 + 1);
  if (botY <= topY + 1) return;
  const span = botY - topY;

  const wLen = xEnd - xStart + 1;
  const topSnap = new Uint8ClampedArray(wLen * 3);
  const botSnap = new Uint8ClampedArray(wLen * 3);
  const topInk = new Uint8Array(wLen);
  const botInk = new Uint8Array(wLen);

  for (let i = 0; i < wLen; i++) {
    const x = xStart + i;
    const tIdx = (topY * width + x) * 4;
    const bIdx = (botY * width + x) * 4;
    topSnap[i * 3] = data[tIdx];
    topSnap[i * 3 + 1] = data[tIdx + 1];
    topSnap[i * 3 + 2] = data[tIdx + 2];
    botSnap[i * 3] = data[bIdx];
    botSnap[i * 3 + 1] = data[bIdx + 1];
    botSnap[i * 3 + 2] = data[bIdx + 2];
    topInk[i] = isAnyInkPixel(data, redMask, width, x, topY) ? 1 : 0;
    botInk[i] = isAnyInkPixel(data, redMask, width, x, botY) ? 1 : 0;
  }

  for (let i = 0; i < wLen; i++) {
    const x = xStart + i;
    for (let y = y0; y <= y1; y++) {
      const t = (y - topY) / span;
      const idx = (y * width + x) * 4;
      data[idx] = Math.round(topSnap[i * 3] * (1 - t) + botSnap[i * 3] * t);
      data[idx + 1] = Math.round(topSnap[i * 3 + 1] * (1 - t) + botSnap[i * 3 + 1] * t);
      data[idx + 2] = Math.round(topSnap[i * 3 + 2] * (1 - t) + botSnap[i * 3 + 2] * t);
    }
  }

  const offsets = [0, -1, 1, -2, 2];
  for (let i = 0; i < wLen; i++) {
    if (!topInk[i]) continue;
    let bestDx: number | null = null;
    for (const dx of offsets) {
      const j = i + dx;
      if (j >= 0 && j < wLen && botInk[j]) {
        bestDx = dx;
        break;
      }
    }
    if (bestDx === null) continue;

    const j = i + bestDx;
    for (let y = y0; y <= y1; y++) {
      const t = (y - topY) / span;
      const interpX = Math.max(xStart, Math.min(xEnd, Math.round(xStart + i + bestDx * t)));
      const idx = (y * width + interpX) * 4;
      data[idx] = Math.round(topSnap[i * 3] * (1 - t) + botSnap[j * 3] * t);
      data[idx + 1] = Math.round(topSnap[i * 3 + 1] * (1 - t) + botSnap[j * 3 + 1] * t);
      data[idx + 2] = Math.round(topSnap[i * 3 + 2] * (1 - t) + botSnap[j * 3 + 2] * t);
    }
  }
}

/**
 * Algorithm 2: Detect & repair 1 thin fine horizontal line passing across a red stamp (Hình 2),
 * handling thin faint/dark/sloped horizontal lines AND white dropout lines across red stamps.
 */
function repairHorizontalStampStreaks(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: RepairOptions
): {
  stampRegionsDetected: number;
  whiteStreaksFixed: number;
  darkStreaksFixed: number;
  redMask: Uint8Array;
} {
  const { boxes, redMask } = detectRedStampRegions(data, width, height, options.stampSensitivity);
  let whiteStreaksFixed = 0;
  let darkStreaksFixed = 0;

  if (boxes.length === 0) {
    return { stampRegionsDetected: 0, whiteStreaksFixed: 0, darkStreaksFixed: 0, redMask };
  }

  const maxStreakH = Math.max(6, Math.round(height * 0.012));

  // ------------------------------------------------------------
  // Case 2A: Thin horizontal WHITE dropout line cutting directly through red stamp ink
  // ------------------------------------------------------------
  if (options.fixWhiteStampStreaks) {
    for (const box of boxes) {
      const boxW = box.x1 - box.x0 + 1;
      const rowRedCount = new Int32Array(height);
      const rowInkCount = new Int32Array(height);

      for (let y = box.y0; y <= box.y1; y++) {
        let rc = 0;
        let ic = 0;
        for (let x = box.x0; x <= box.x1; x++) {
          if (redMask[y * width + x]) {
            rc++;
            ic++;
          } else {
            const idx = (y * width + x) * 4;
            if (getLuma(data[idx], data[idx + 1], data[idx + 2]) < 195) ic++;
          }
        }
        rowRedCount[y] = rc;
        rowInkCount[y] = ic;
      }

      let y = box.y0 + 3;
      while (y <= box.y1 - 3) {
        const lowInkThresh = Math.max(1, Math.floor(boxW * 0.01));
        if (rowRedCount[y] <= 1 && rowInkCount[y] <= lowInkThresh) {
          let y0 = y;
          let y1 = y;
          while (
            y1 + 1 <= box.y1 - 3 &&
            y1 - y0 + 1 < maxStreakH &&
            rowRedCount[y1 + 1] <= 1 &&
            rowInkCount[y1 + 1] <= lowInkThresh
          ) {
            y1++;
          }

          const bandH = y1 - y0 + 1;
          if (bandH <= maxStreakH) {
            // Require red stamp ink directly above AND below across multiple separated columns (true slice through stamp)
            let bridgedRedCols = 0;
            let firstCol = -1;
            let lastCol = -1;
            for (let x = box.x0; x <= box.x1; x++) {
              let hasRedAbove = false;
              for (let dy = 1; dy <= 2; dy++) {
                if (y0 - dy >= box.y0 && redMask[(y0 - dy) * width + x]) {
                  hasRedAbove = true;
                  break;
                }
              }
              if (!hasRedAbove) continue;

              let hasRedBelow = false;
              for (let dy = 1; dy <= 2; dy++) {
                const by = y1 + dy;
                if (by > box.y1) break;
                for (let dx = -2; dx <= 2; dx++) {
                  const nx = x + dx;
                  if (nx >= box.x0 && nx <= box.x1 && redMask[by * width + nx]) {
                    hasRedBelow = true;
                    break;
                  }
                }
                if (hasRedBelow) break;
              }
              if (hasRedBelow) {
                bridgedRedCols++;
                if (firstCol === -1) firstCol = x;
                lastCol = x;
              }
            }

            const minBridged = Math.max(6, 12 - options.stampSensitivity);
            const bridgedSpan = lastCol - firstCol;
            // Ensure this isn't just a natural white gap between the stamp bottom and red text below it
            if (bridgedRedCols >= minBridged && bridgedSpan >= boxW * 0.25) {
              bridgeHorizontalBand(
                data,
                redMask,
                width,
                height,
                Math.max(0, box.x0 - 16),
                Math.min(width - 1, box.x1 + 16),
                y0,
                y1
              );
              whiteStreaksFixed++;
              y = y1 + 2;
              continue;
            }
          }
          y = y1 + 1;
        } else {
          y++;
        }
      }
    }
  }

  // ------------------------------------------------------------
  // Case 2B & 2C: Thin fine horizontal dark / gray / sloped line passing across a red stamp (Hình 2)
  // Tracks the exact 2-3px line center column-by-column across the full page width.
  // ------------------------------------------------------------
  if (options.fixDarkStampStreaks && width >= 120 && height >= 20) {
    const luma = new Float32Array(width * height);
    for (let i = 0; i < width * height; i++) {
      luma[i] = getLuma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    }

    const rowInAnyStamp = (ry: number): boolean => {
      for (const b of boxes) {
        if (ry >= b.coreY0 + 2 && ry <= b.coreY1 - 2) return true;
      }
      return false;
    };

    const candidateRows = new Uint8Array(height);
    const minDip = Math.max(5, 10 - Math.floor(options.stampSensitivity * 0.4));

    for (let y = 5; y < height - 5; y++) {
      if (!rowInAnyStamp(y)) continue;
      let dipCols = 0;
      let totalBgCols = 0;
      for (let x = 12; x < width - 12; x += 2) {
        const above = Math.max(luma[(y - 3) * width + x], luma[(y - 4) * width + x]);
        const below = Math.max(luma[(y + 3) * width + x], luma[(y + 4) * width + x]);
        if (above > 234 && below > 234) {
          totalBgCols++;
          const minCur = Math.min(luma[(y - 1) * width + x], luma[y * width + x], luma[(y + 1) * width + x]);
          if (Math.min(above, below) - minCur >= minDip) {
            dipCols++;
          }
        }
      }
      if (totalBgCols >= 60 && dipCols / totalBgCols >= 0.52) {
        candidateRows[y] = 1;
      }
    }

    let y = 5;
    while (y < height - 5) {
      if (!candidateRows[y]) {
        y++;
        continue;
      }
      let y0 = y;
      let y1 = y;
      while (y1 + 1 < height - 5 && y1 - y0 + 1 < maxStreakH + 4 && candidateRows[y1 + 1]) {
        y1++;
      }

      const anchorBox = boxes.find((b) => b.coreY0 <= y1 && y0 <= b.coreY1) || boxes[0];
      const anchorX = Math.floor((anchorBox.x0 + anchorBox.x1) / 2);
      const startMidY = Math.round((y0 + y1) / 2);

      const yTrack = new Int32Array(width);
      const chunk = 24;

      const traceDirection = (dir: -1 | 1) => {
        let curY = startMidY;
        for (let cx = anchorX; cx >= 0 && cx < width; cx += dir * chunk) {
          const xA = dir === 1 ? cx : Math.max(0, cx - chunk + 1);
          const xB = dir === 1 ? Math.min(width - 1, cx + chunk - 1) : cx;

          let bestY = curY;
          let bestScore = 0;
          for (let tryY = Math.max(3, curY - 2); tryY <= Math.min(height - 4, curY + 2); tryY++) {
            let score = 0;
            let valid = 0;
            for (let x = xA; x <= xB; x++) {
              const above = luma[(tryY - 3) * width + x];
              const below = luma[(tryY + 3) * width + x];
              if (above > 230 && below > 230) {
                valid++;
                const localMin = Math.min(luma[tryY * width + x], luma[(tryY - 1) * width + x]);
                score += Math.max(0, Math.min(above, below) - localMin);
              }
            }
            if (valid >= 4 && score / valid > bestScore) {
              bestScore = score / valid;
              bestY = tryY;
            }
          }

          if (bestScore >= 4) {
            if (bestY > curY) curY++;
            else if (bestY < curY) curY--;
          }
          for (let x = xA; x <= xB; x++) {
            yTrack[x] = curY;
          }
        }
      };

      traceDirection(1);
      traceDirection(-1);

      // Viền khung, hàng của bảng nằm ngang tầm con dấu: giữ nguyên
      if (isDocumentLine(data, width, height, (x) => yTrack[x])) {
        y = y1 + 3;
        continue;
      }

      // Clean ONLY the razor-thin band around yTrack[x] using clean ±3px paper references
      for (let x = 0; x < width; x++) {
        const yc = yTrack[x];
        const refTop = Math.max(0, yc - 3);
        const refBot = Math.min(height - 1, yc + 3);
        const topIdx = (refTop * width + x) * 4;
        const botIdx = (refBot * width + x) * 4;
        const topL = luma[refTop * width + x];
        const botL = luma[refBot * width + x];
        const topIsRed = redMask[refTop * width + x] === 1;
        const botIsRed = redMask[refBot * width + x] === 1;

        for (let yy = Math.max(1, yc - 2); yy <= Math.min(height - 2, yc + 2); yy++) {
          const idx = (yy * width + x) * 4;
          const curIsRed = redMask[yy * width + x] === 1;
          const curL = luma[yy * width + x];

          if (!curIsRed && topL > 228 && botL > 228 && curL < Math.min(topL, botL) - 4) {
            const t = (yy - refTop) / Math.max(1, refBot - refTop);
            data[idx] = Math.round(data[topIdx] * (1 - t) + data[botIdx] * t);
            data[idx + 1] = Math.round(data[topIdx + 1] * (1 - t) + data[botIdx + 1] * t);
            data[idx + 2] = Math.round(data[topIdx + 2] * (1 - t) + data[botIdx + 2] * t);
          } else if (!curIsRed && topIsRed && botIsRed && curL > 130) {
            const t = (yy - refTop) / Math.max(1, refBot - refTop);
            data[idx] = Math.round(data[topIdx] * (1 - t) + data[botIdx] * t);
            data[idx + 1] = Math.round(data[topIdx + 1] * (1 - t) + data[botIdx + 1] * t);
            data[idx + 2] = Math.round(data[topIdx + 2] * (1 - t) + data[botIdx + 2] * t);
          }
        }
      }

      darkStreaksFixed++;
      y = y1 + 3;
    }
  }

  return {
    stampRegionsDetected: boxes.length,
    whiteStreaksFixed,
    darkStreaksFixed,
    redMask,
  };
}

/**
 * Algorithm 3: Detect & erase thin tilted PURPLE horizontal scan lines ("đường kẻ ngang nét mỏng màu tím"),
 * whether or not a red stamp is present in the image (e.g. image_2a368838.png and Hình 2).
 * Uses fast Hough line fitting on purple chromatic pixels (R & B > G) so black text and table lines are untouched.
 */
function removePurpleHorizontalLines(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  redMask: Uint8Array,
  tableBoxes: TableBox[],
  sensitivity: number
): number {
  if (width < 100 || height < 12) return 0;

  const sampleStepX = Math.max(2, Math.floor(width / 450));
  const candidates: Array<{ x: number; y: number }> = [];

  for (let x = 0; x < width; x += sampleStepX) {
    for (let y = 1; y < height - 1; y++) {
      if (redMask[y * width + x]) continue;
      const idx = (y * width + x) * 4;
      if (isPurpleLinePixel(data[idx], data[idx + 1], data[idx + 2], sensitivity)) {
        candidates.push({ x, y });
      }
    }
  }

  const numSampledCols = Math.ceil(width / sampleStepX);
  const minLineVotes = Math.max(30, Math.floor(numSampledCols * 0.35));
  if (candidates.length < minLineVotes) return 0;

  const offset = Math.ceil(width * 0.08);
  const bucketLen = height + offset * 2;
  const buckets = new Int32Array(bucketLen);
  const used = new Uint8Array(candidates.length);
  let removedLines = 0;

  for (let pass = 0; pass < 3; pass++) {
    let bestScore = 0;
    let bestY0 = 0;
    let bestSlope = 0;

    for (let slope = -0.07; slope <= 0.0701; slope += 0.002) {
      buckets.fill(0);
      for (let i = 0; i < candidates.length; i++) {
        if (used[i]) continue;
        const c = candidates[i];
        const y0 = Math.round(c.y - slope * c.x) + offset;
        if (y0 >= 0 && y0 < bucketLen) buckets[y0]++;
      }
      for (let k = 1; k < bucketLen - 1; k++) {
        const s = buckets[k - 1] + buckets[k] + buckets[k + 1];
        if (s > bestScore) {
          bestScore = s;
          bestY0 = k - offset;
          bestSlope = slope;
        }
      }
    }

    if (bestScore < minLineVotes) break;

    // Verify horizontal span across the page (not just a localized purple stamp/highlight in one corner)
    let minHitX = width;
    let maxHitX = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (used[i]) continue;
      const c = candidates[i];
      if (Math.abs(c.y - (bestY0 + bestSlope * c.x)) <= 2.2) {
        if (c.x < minHitX) minHitX = c.x;
        if (c.x > maxHitX) maxHitX = c.x;
      }
    }
    if (maxHitX - minHitX < width * 0.45) break;

    // Mark candidates belonging to this line as consumed
    for (let i = 0; i < candidates.length; i++) {
      if (used[i]) continue;
      const c = candidates[i];
      if (Math.abs(c.y - (bestY0 + bestSlope * c.x)) <= 3.0) {
        used[i] = 1;
      }
    }

    if (isDocumentLine(data, width, height, (x) => bestY0 + bestSlope * x)) continue;

    // Protect horizontal table borders that merely exhibit slight chroma aberration (e.g. inside a content table)
    const midY = bestY0 + bestSlope * (width * 0.5);
    const inTableY = tableBoxes.some((tb) => midY >= tb.y0 - 3 && midY <= tb.y1 + 3);
    if (inTableY && Math.abs(bestSlope) <= 0.015) {
      let neutralTableCols = 0;
      let stampCols = 0;
      for (let x = 0; x < width; x += sampleStepX) {
        const yc = Math.round(bestY0 + bestSlope * x);
        let hasNeutral = false;
        let hasRed = false;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = yc + dy;
          if (yy < 0 || yy >= height) continue;
          if (redMask[yy * width + x]) hasRed = true;
          const idx = (yy * width + x) * 4;
          if (isNeutralDark(data[idx], data[idx + 1], data[idx + 2], 165)) {
            hasNeutral = true;
          }
        }
        if (hasNeutral) neutralTableCols++;
        if (hasRed) stampCols++;
      }
      if (neutralTableCols >= numSampledCols * 0.14 && stampCols < 5) {
        continue;
      }
    }

    // Erase ONLY the thin purple line pixels (and faint washed-out gray border pixels on the exact trajectory)
    // while strictly preserving intersections with table lines, vertical column dividers, black printed text, and red stamps.
    for (let x = 0; x < width; x++) {
      const yc = Math.round(bestY0 + bestSlope * x);

      // Protect intersections where a vertical table border, column divider, or black text stroke crosses the purple line
      let hasNeutralAbove = false;
      for (let ay = Math.max(0, yc - 7); ay <= Math.max(0, yc - 2) && !hasNeutralAbove; ay++) {
        for (let ax = Math.max(0, x - 1); ax <= Math.min(width - 1, x + 1); ax++) {
          const aIdx = (ay * width + ax) * 4;
          if (isNeutralDark(data[aIdx], data[aIdx + 1], data[aIdx + 2], 185)) {
            hasNeutralAbove = true;
            break;
          }
        }
      }
      let hasNeutralBelow = false;
      if (hasNeutralAbove) {
        for (let by = Math.min(height - 1, yc + 2); by <= Math.min(height - 1, yc + 7) && !hasNeutralBelow; by++) {
          for (let bx = Math.max(0, x - 1); bx <= Math.min(width - 1, x + 1); bx++) {
            const bIdx = (by * width + bx) * 4;
            if (isNeutralDark(data[bIdx], data[bIdx + 1], data[bIdx + 2], 185)) {
              hasNeutralBelow = true;
              break;
            }
          }
        }
      }
      if (hasNeutralAbove && hasNeutralBelow) continue;

      const refTop = Math.max(0, yc - 3);
      const refBot = Math.min(height - 1, yc + 3);
      const topIdx = (refTop * width + x) * 4;
      const botIdx = (refBot * width + x) * 4;
      const topL = getLuma(data[topIdx], data[topIdx + 1], data[topIdx + 2]);
      const botL = getLuma(data[botIdx], data[botIdx + 1], data[botIdx + 2]);
      const topIsRed = redMask[refTop * width + x] === 1;
      const botIsRed = redMask[refBot * width + x] === 1;

      for (let yy = Math.max(0, yc - 2); yy <= Math.min(height - 1, yc + 2); yy++) {
        if (redMask[yy * width + x]) continue;
        const idx = (yy * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const curL = getLuma(r, g, b);

        // Protect neutral black/dark-gray printed text & table borders (even anti-aliased edges up to luma 175)
        const isBlackTextOrTable = curL < 175 && Math.abs(r - b) < 22 && Math.abs(r - g) < 22;
        if (isBlackTextOrTable) continue;

        // Also protect intersections with horizontal dark neutral table lines
        let horizNeutralNeighbors = 0;
        for (let hx = Math.max(0, x - 8); hx <= Math.min(width - 1, x + 8); hx++) {
          if (Math.abs(hx - x) <= 1) continue;
          const hIdx = (yy * width + hx) * 4;
          if (isNeutralDark(data[hIdx], data[hIdx + 1], data[hIdx + 2], 180)) {
            horizNeutralNeighbors++;
          }
        }
        if (horizNeutralNeighbors >= 5) continue;

        const isPurple = isPurpleLinePixel(r, g, b, sensitivity);
        const isFaintDimOnPaper =
          topL > 226 && botL > 226 && curL > 145 && curL < Math.min(topL, botL) - 4;
        const isGapAcrossRedStamp = topIsRed && botIsRed && curL > 130;

        if (isPurple || isFaintDimOnPaper || isGapAcrossRedStamp) {
          const span = Math.max(1, refBot - refTop);
          const t = (yy - refTop) / span;
          const topClean =
            topL > 215 &&
            !isPurpleLinePixel(data[topIdx], data[topIdx + 1], data[topIdx + 2], sensitivity);
          const botClean =
            botL > 215 &&
            !isPurpleLinePixel(data[botIdx], data[botIdx + 1], data[botIdx + 2], sensitivity);

          if (!isGapAcrossRedStamp && topClean && !botClean) {
            data[idx] = data[topIdx];
            data[idx + 1] = data[topIdx + 1];
            data[idx + 2] = data[topIdx + 2];
          } else if (!isGapAcrossRedStamp && !topClean && botClean) {
            data[idx] = data[botIdx];
            data[idx + 1] = data[botIdx + 1];
            data[idx + 2] = data[botIdx + 2];
          } else {
            data[idx] = Math.round(data[topIdx] * (1 - t) + data[botIdx] * t);
            data[idx + 1] = Math.round(data[topIdx + 1] * (1 - t) + data[botIdx + 1] * t);
            data[idx + 2] = Math.round(data[topIdx + 2] * (1 - t) + data[botIdx + 2] * t);
          }
        }
      }
    }

    removedLines++;
  }

  return removedLines;
}

/**
 * Algorithm 4: Remove isolated stray black ink specks & scanner toner dust across the entire document,
 * while strictly protecting Vietnamese diacritics, punctuation (.,:;), table lines, and red stamps.
 */
function removeDocumentInkSpecks(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  redMask: Uint8Array,
  options: RepairOptions,
  paperBg: [number, number, number]
): number {
  if (width < 16 || height < 16) return 0;

  const speckLumaThresh = Math.min(200, Math.max(170, options.borderDarkThreshold + 45));
  const darkMask = new Uint8Array(width * height);

  for (let i = 0; i < width * height; i++) {
    if (redMask[i]) continue;
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const isPinkOrRed = r > 120 && r - g > 14 && r - b > 14;
    if (!isPinkOrRed && getLuma(r, g, b) < speckLumaThresh) {
      darkMask[i] = 1;
    }
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const maxBlobDim = Math.min(18, Math.max(8, Math.round(Math.min(width, height) * 0.012)));
  const maxBlobArea = Math.round(maxBlobDim * maxBlobDim * 0.65);
  const isoRadius = Math.max(11, Math.round(Math.min(width, height) * 0.016));

  let specksRemoved = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (!darkMask[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let x0 = x;
      let x1 = x;
      let y0 = y;
      let y1 = y;
      const compPixels: number[] = [];

      while (head < tail) {
        const cur = queue[head++];
        compPixels.push(cur);
        const cy = Math.floor(cur / width);
        const cx = cur - cy * width;
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nPos = ny * width + nx;
            if (darkMask[nPos] && !visited[nPos]) {
              visited[nPos] = 1;
              queue[tail++] = nPos;
            }
          }
        }
      }

      const cw = x1 - x0 + 1;
      const ch = y1 - y0 + 1;
      if (cw > maxBlobDim || ch > maxBlobDim || compPixels.length > maxBlobArea) {
        continue;
      }

      // Verify strict isolation from ALL text characters, Vietnamese diacritics, punctuation, table borders, and stamps
      let hasNearbyInk = false;
      const nyMin = Math.max(0, y0 - isoRadius);
      const nyMax = Math.min(height - 1, y1 + isoRadius);
      const nxMin = Math.max(0, x0 - isoRadius);
      const nxMax = Math.min(width - 1, x1 + isoRadius);

      for (let ny = nyMin; ny <= nyMax && !hasNearbyInk; ny++) {
        for (let nx = nxMin; nx <= nxMax; nx++) {
          if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) continue;
          const nPos = ny * width + nx;
          if (darkMask[nPos] || redMask[nPos]) {
            hasNearbyInk = true;
            break;
          }
        }
      }

      if (hasNearbyInk) continue;

      // Clean speck pixels and their 1px anti-aliased fringe using surrounding row paper color
      specksRemoved++;
      const padX0 = Math.max(0, x0 - 1);
      const padX1 = Math.min(width - 1, x1 + 1);
      const padY0 = Math.max(0, y0 - 1);
      const padY1 = Math.min(height - 1, y1 + 1);

      for (let py = padY0; py <= padY1; py++) {
        const bg = sampleRowPaperColor(
          data,
          width,
          py,
          Math.max(0, x0 - 20),
          Math.min(width - 1, x1 + 20),
          paperBg
        );
        for (let px = padX0; px <= padX1; px++) {
          const pPos = py * width + px;
          if (redMask[pPos]) continue;
          const idx = pPos * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const isPinkOrRed = r > 120 && r - g > 14 && r - b > 14;
          if (!isPinkOrRed && getLuma(r, g, b) < 235) {
            data[idx] = bg[0];
            data[idx + 1] = bg[1];
            data[idx + 2] = bg[2];
          }
        }
      }
    }
  }

  return specksRemoved;
}

function applyManualRegionEdits(
  data: Uint8ClampedArray,
  redMask: Uint8Array,
  width: number,
  height: number,
  edits: ManualRegionEdit[],
  paperBg: [number, number, number]
): number {
  let count = 0;
  for (const edit of edits) {
    const x0 = Math.max(0, Math.floor(edit.x * width));
    const y0 = Math.max(0, Math.floor(edit.y * height));
    const x1 = Math.min(width - 1, Math.ceil((edit.x + edit.width) * width));
    const y1 = Math.min(height - 1, Math.ceil((edit.y + edit.height) * height));
    if (x1 <= x0 || y1 <= y0) continue;

    if (edit.mode === 'whiten') {
      for (let y = y0; y <= y1; y++) {
        const bg = sampleRowPaperColor(
          data,
          width,
          y,
          Math.max(0, x0 - 20),
          Math.min(width - 1, x1 + 20),
          paperBg
        );
        for (let x = x0; x <= x1; x++) {
          const idx = (y * width + x) * 4;
          data[idx] = bg[0];
          data[idx + 1] = bg[1];
          data[idx + 2] = bg[2];
        }
      }
      count++;
    } else if (edit.mode === 'bridge-horizontal') {
      bridgeHorizontalBand(data, redMask, width, height, x0, x1, y0, y1);
      count++;
    }
  }
  return count;
}

/**
 * Main repair entry point for a page's raster image (already in raw XObject orientation).
 * Handles PDF page /Rotate cleanly so borders & horizontal stamp lines are evaluated in visual upright space.
 */
export function repairRasterImage(
  rawData: Uint8ClampedArray,
  rawWidth: number,
  rawHeight: number,
  pageRotation: number,
  options: RepairOptions,
  manualEdits: ManualRegionEdit[]
): {
  repairedData: Uint8ClampedArray;
  stats: ImageRepairStats;
} {
  const upright = rotatePixelsToUpright(rawData, rawWidth, rawHeight, pageRotation);
  const { width, height, data } = upright;
  const paperBg = estimatePaperColor(data, width, height);

  // Bước 0: xóa vệt đen sát mép trước, để vệt không bị nhận nhầm thành đường kẻ bảng
  const edgeStreaksRemoved =
    options.removeLeftRightBorders && options.cleanEdgeStreaks
      ? removeEdgeStreaks(
          data,
          width,
          height,
          {
            bandPercent: options.borderMarginPercent,
            darkThreshold: options.borderDarkThreshold,
            isRed: (r, g, b) => isRedInk(r, g, b, options.stampSensitivity),
          },
          paperBg
        )
      : 0;

  // Step 1: Identify content table bounding boxes first so table borders are strictly protected
  const tableBoxes = detectContentTableBoxes(data, width, height);

  let leftBordersRemoved = 0;
  let rightBordersRemoved = 0;
  let outerSpecksRemoved = 0;

  if (options.removeLeftRightBorders) {
    const borderRes = removeEdgeBorders(data, width, height, options, paperBg, tableBoxes);
    leftBordersRemoved = borderRes.leftRemoved;
    rightBordersRemoved = borderRes.rightRemoved;
    outerSpecksRemoved = borderRes.specksRemoved;
  }

  let stampRegionsDetected = 0;
  let purpleLinesRemoved = 0;
  let whiteStampStreaksFixed = 0;
  let darkStampStreaksFixed = 0;

  const { boxes: stampBoxes, redMask } = detectRedStampRegions(
    data,
    width,
    height,
    options.stampSensitivity
  );
  stampRegionsDetected = stampBoxes.length;

  // Step 2: Detect & remove thin tilted purple horizontal lines (works with or without red stamp)
  if (options.removeStampHorizontalLines && options.fixPurpleHorizontalLines) {
    purpleLinesRemoved = removePurpleHorizontalLines(
      data,
      width,
      height,
      redMask,
      tableBoxes,
      options.stampSensitivity
    );
  }

  // Step 3: Repair white dropout streaks or neutral dark lines specifically crossing red stamps
  if (options.removeStampHorizontalLines && stampBoxes.length > 0) {
    const stampRes = repairHorizontalStampStreaks(data, width, height, options);
    whiteStampStreaksFixed = stampRes.whiteStreaksFixed;
    darkStampStreaksFixed = stampRes.darkStreaksFixed;
  }

  let documentInkSpecksRemoved = 0;
  if (options.removeDocumentInkSpecks) {
    documentInkSpecksRemoved = removeDocumentInkSpecks(
      data,
      width,
      height,
      redMask,
      options,
      paperBg
    );
  }

  let manualEditsApplied = 0;
  if (manualEdits.length > 0) {
    manualEditsApplied = applyManualRegionEdits(data, redMask, width, height, manualEdits, paperBg);
  }

  const modified =
    edgeStreaksRemoved > 0 ||
    leftBordersRemoved > 0 ||
    rightBordersRemoved > 0 ||
    outerSpecksRemoved > 0 ||
    purpleLinesRemoved > 0 ||
    whiteStampStreaksFixed > 0 ||
    darkStampStreaksFixed > 0 ||
    documentInkSpecksRemoved > 0 ||
    manualEditsApplied > 0;

  const restored = unrotatePixelsFromUpright(data, width, height, pageRotation);

  return {
    repairedData: restored.data,
    stats: {
      leftBordersRemoved,
      rightBordersRemoved,
      edgeStreaksRemoved,
      outerSpecksRemoved,
      tableBoxesProtected: tableBoxes.length,
      stampRegionsDetected,
      purpleLinesRemoved,
      whiteStampStreaksFixed,
      darkStampStreaksFixed,
      documentInkSpecksRemoved,
      manualEditsApplied,
      modified,
    },
  };
}
