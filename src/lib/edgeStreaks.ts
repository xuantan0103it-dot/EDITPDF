/**
 * Xóa vệt đen, mảng đen lởm chởm và bóng đen nằm sát bốn mép trang (trên, dưới, trái, phải và các góc).
 *
 * Mỗi mép được xét như một dải: u chạy dọc theo mép, v là độ sâu tính từ mép vào trong.
 * Chỉ mảng đặc dính vào mép mới bị coi là vệt, nên chữ và đường kẻ bảng (nét mảnh) không bị chọn.
 */
type Rgb = [number, number, number];

interface EdgeOptions {
  bandPercent: number; // độ sâu tối đa của vệt, % khổ trang
  darkThreshold: number;
  isRed: (r: number, g: number, b: number) => boolean;
}

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Ô vuông k×k toàn điểm đen mới được giữ. Phía ngoài mép coi như đen để không sót vệt mỏng nằm ngay mép. */
function openMask(mask: Uint8Array, len: number, depth: number, k: number): Uint8Array {
  const pad = k;
  const D = depth + pad;
  const eroded = new Uint8Array(len * D);
  // Tổng tích lũy hai chiều
  const sum = new Int32Array((len + 1) * (D + 1));
  for (let v = 0; v < D; v++) {
    let row = 0;
    for (let u = 0; u < len; u++) {
      row += v < pad ? 1 : mask[(v - pad) * len + u];
      sum[(v + 1) * (len + 1) + u + 1] = sum[v * (len + 1) + u + 1] + row;
    }
  }
  for (let v = 0; v + k <= D; v++) {
    for (let u = 0; u + k <= len; u++) {
      const a = v * (len + 1) + u;
      const b = (v + k) * (len + 1) + u;
      if (sum[b + k] - sum[b] - sum[a + k] + sum[a] === k * k) eroded[v * len + u] = 1;
    }
  }
  // Trải ngược lại k×k bằng mảng hiệu
  const diff = new Int32Array((len + 1) * (D + 1));
  for (let v = 0; v + k <= D; v++) {
    for (let u = 0; u + k <= len; u++) {
      if (!eroded[v * len + u]) continue;
      diff[v * (len + 1) + u]++;
      diff[v * (len + 1) + u + k]--;
      diff[(v + k) * (len + 1) + u]--;
      diff[(v + k) * (len + 1) + u + k]++;
    }
  }
  const out = new Uint8Array(len * depth);
  const above = new Int32Array(len + 1);
  for (let v = 0; v < D; v++) {
    let row = 0;
    for (let u = 0; u < len; u++) {
      row += diff[v * (len + 1) + u];
      above[u] += row;
      if (v >= pad && above[u] > 0) out[(v - pad) * len + u] = 1;
    }
  }
  return out;
}

export function removeEdgeStreaks(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: EdgeOptions,
  paperBg: Rgb
): number {
  const short = Math.min(width, height);
  if (short < 160) return 0;
  const scale = short / 1240;
  const k = Math.max(4, Math.round(5 * scale)); // dày hơn nét chữ và đường kẻ bảng
  const band = Math.max(14, Math.round(short * (options.bandPercent / 100) * 1.25));
  const gap = Math.max(4, Math.round(short * 0.005)); // khe giấy sạch ngăn dải bẩn với nội dung
  const depth = Math.min(Math.floor(short * 0.4), band + gap * 4);
  const touch = Math.max(5, Math.round(short * 0.012));
  const reach = Math.max(4, Math.round(6 * scale));
  let removed = 0;

  const processEdge = (side: 'left' | 'right' | 'top' | 'bottom') => {
    const vertical = side === 'left' || side === 'right';
    const len = vertical ? height : width;
    const at = (u: number, v: number): number => {
      if (side === 'left') return (u * width + v) * 4;
      if (side === 'right') return (u * width + width - 1 - v) * 4;
      if (side === 'top') return (v * width + u) * 4;
      return ((height - 1 - v) * width + u) * 4;
    };

    const size = len * depth;
    const dark = new Uint8Array(size);
    const dirty = new Uint8Array(size);
    const dirtyBelow = luma(...paperBg) - 10;
    for (let v = 0; v < depth; v++) {
      for (let u = 0; u < len; u++) {
        const i = at(u, v);
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (options.isRed(r, g, b)) continue;
        const l = luma(r, g, b);
        const max = Math.max(r, g, b);
        const chroma = max - Math.min(r, g, b);
        const p = v * len + u;
        // Băng dính, bìa màu không phải vệt đen
        if (l < options.darkThreshold && chroma < 60 && (chroma < max * 0.5 || max < 45)) dark[p] = 1;
        if (l < dirtyBelow) dirty[p] = 1;
      }
    }

    const queue = new Int32Array(size);
    /** Các mảng liền nhau trong mask. */
    const components = (mask: Uint8Array, maxV: number, visit: (cells: Int32Array, count: number, box: { u0: number; u1: number; v0: number; v1: number; innerContact: boolean }) => void) => {
      const seen = new Uint8Array(size);
      for (let s = 0; s < maxV * len; s++) {
        if (!mask[s] || seen[s]) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = s;
        seen[s] = 1;
        let cornerA = Infinity;
        let cornerB = Infinity;
        const box = { u0: len, u1: 0, v0: depth, v1: 0, innerContact: false };
        while (head < tail) {
          const c = queue[head++];
          const v = Math.floor(c / len);
          const u = c - v * len;
          if (u < box.u0) box.u0 = u;
          if (u > box.u1) box.u1 = u;
          if (v < box.v0) box.v0 = v;
          if (v > box.v1) box.v1 = v;
          // Ăn sâu vào trong trang là ảnh, nội dung hoặc bóng giấy gập, không phải vệt mép.
          // Riêng ở góc thì được, nếu đó là vệt của mép bên cạnh nối sang.
          if (v >= band) {
            if (u >= band && u < len - band) box.innerContact = true;
            else if (u < band) cornerA = Math.min(cornerA, u);
            else cornerB = Math.min(cornerB, len - 1 - u);
          }
          for (let dv = -1; dv <= 1; dv++) {
            const nv = v + dv;
            if (nv < 0 || nv >= maxV) continue;
            for (let du = -1; du <= 1; du++) {
              const nu = u + du;
              if (nu < 0 || nu >= len) continue;
              const n = nv * len + nu;
              if (mask[n] && !seen[n]) {
                seen[n] = 1;
                queue[tail++] = n;
              }
            }
          }
        }
        if ((cornerA < Infinity && cornerA > touch) || (cornerB < Infinity && cornerB > touch)) box.innerContact = true;
        visit(queue, tail, box);
      }
    };

    const wipe = new Uint8Array(size);
    let found = 0;
    let solidArea = 0;
    let solidDepth = 0;

    // 1. Mảng đen đặc dính vào mép
    components(openMask(dark, len, depth, k), depth, (cells, count, box) => {
      if (box.v0 > touch || box.innerContact || count < k * k * 6) return;
      found++;
      solidArea += count;
      for (let i = 0; i < count; i++) wipe[cells[i]] = 1;
      if (box.v1 < band) solidDepth = Math.max(solidDepth, box.v1);
    });

    // 2. Vệt mảnh chạy dọc ngay sát mép. Bỏ qua viền bảng: có nhiều đường kẻ nối thẳng vào trong trang
    components(dark, touch, (cells, count, box) => {
      if (box.u1 - box.u0 + 1 < len * 0.15) return;
      const line = Math.max(24, Math.round(short * 0.05));
      let crossings = 0;
      let last = -99;
      for (let u = box.u0; u <= box.u1 && crossings < 2; u++) {
        if (u - last < k * 2) continue;
        let run = 0;
        while (run < line && touch + run < depth && dark[(touch + run) * len + u]) run++;
        if (run >= Math.min(line, depth - touch)) {
          crossings++;
          last = u;
        }
      }
      if (crossings >= 2) return;
      let fresh = false;
      for (let i = 0; i < count; i++) {
        if (!wipe[cells[i]]) fresh = true;
        wipe[cells[i]] = 1;
      }
      if (fresh) found++;
    });

    if (found === 0) return;

    // 3. Lan ra viền xám quanh vệt
    let front: number[] = [];
    for (let p = 0; p < size; p++) if (wipe[p]) front.push(p);
    for (let step = 0; step < Math.ceil(k / 2) + 2; step++) {
      const next: number[] = [];
      for (const c of front) {
        const v = Math.floor(c / len);
        const u = c - v * len;
        for (const [nu, nv] of [[u - 1, v], [u + 1, v], [u, v - 1], [u, v + 1]]) {
          if (nu < 0 || nu >= len || nv < 0 || nv >= depth) continue;
          const n = nv * len + nu;
          if (dirty[n] && !wipe[n]) {
            wipe[n] = 1;
            next.push(n);
          }
        }
      }
      front = next;
    }

    // 4. Mép bẩn nặng và có khe giấy sạch ngăn với nội dung: xóa luôn phần xám, vụn nối với mép
    if (solidDepth > 0 && solidArea >= solidDepth * len * 0.1) {
      const segments = 8;
      for (let s = 0; s < segments; s++) {
        const u0 = Math.floor((s * len) / segments);
        const u1 = Math.floor(((s + 1) * len) / segments);
        let limit = 0;
        for (let v = solidDepth + 1; v + gap <= depth; v++) {
          let bad = 0;
          for (let w = v; w < v + gap; w++) for (let u = u0; u < u1; u++) bad += dirty[w * len + u];
          if (bad <= (u1 - u0) * gap * 0.003) {
            limit = v;
            break;
          }
        }
        if (!limit) continue;
        // Lan theo từng ô nhỏ để nối các vụn cách nhau một khoảng ngắn
        const cols = Math.ceil((u1 - u0) / reach);
        const rows = Math.ceil(limit / reach);
        const cellDirty = new Uint8Array(cols * rows);
        for (let v = 0; v < limit; v++) {
          for (let u = u0; u < u1; u++) {
            if (dirty[v * len + u]) cellDirty[Math.floor(v / reach) * cols + Math.floor((u - u0) / reach)] = 1;
          }
        }
        const reached = new Uint8Array(cols * rows);
        const stack: number[] = [];
        for (let v = 0; v < limit; v++) {
          for (let u = u0; u < u1; u++) {
            const c = Math.floor(v / reach) * cols + Math.floor((u - u0) / reach);
            if (!reached[c] && cellDirty[c] && (v < touch || wipe[v * len + u])) {
              reached[c] = 1;
              stack.push(c);
            }
          }
        }
        while (stack.length) {
          const c = stack.pop()!;
          const cv = Math.floor(c / cols);
          const cu = c - cv * cols;
          for (let dv = -1; dv <= 1; dv++) {
            for (let du = -1; du <= 1; du++) {
              const nv = cv + dv;
              const nu = cu + du;
              if (nv < 0 || nv >= rows || nu < 0 || nu >= cols) continue;
              const n = nv * cols + nu;
              if (cellDirty[n] && !reached[n]) {
                reached[n] = 1;
                stack.push(n);
              }
            }
          }
        }
        for (let v = 0; v < limit; v++) {
          for (let u = u0; u < u1; u++) {
            const p = v * len + u;
            if (dirty[p] && reached[Math.floor(v / reach) * cols + Math.floor((u - u0) / reach)]) wipe[p] = 1;
          }
        }
      }
    }

    // Màu giấy lấy ngay gần mép, để giấy ngả vàng không bị vá trắng
    const samples: Rgb[] = [];
    const stepU = Math.max(1, Math.floor(len / 200));
    for (let u = 0; u < len; u += stepU) {
      for (let v = Math.min(solidDepth + k, depth - 1); v < depth; v += 4) {
        const i = at(u, v);
        const p = v * len + u;
        if (!wipe[p] && !dark[p] && luma(data[i], data[i + 1], data[i + 2]) > 170) samples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
    const median = (c: 0 | 1 | 2) => samples.map((s) => s[c]).sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    const paper: Rgb = samples.length >= 20 ? [median(0), median(1), median(2)] : paperBg;
    for (let v = 0; v < depth; v++) {
      for (let u = 0; u < len; u++) {
        if (!wipe[v * len + u]) continue;
        const i = at(u, v);
        data[i] = paper[0];
        data[i + 1] = paper[1];
        data[i + 2] = paper[2];
      }
    }
    removed += found;
  };

  processEdge('left');
  processEdge('right');
  processEdge('top');
  processEdge('bottom');
  return removed;
}
