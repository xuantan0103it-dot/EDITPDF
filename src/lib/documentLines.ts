/**
 * Phân biệt đường kẻ của tài liệu (viền khung, viền bảng, hàng của bảng) với đường kẻ do máy scan.
 *
 * Đường kẻ của tài liệu có hai đầu dừng đúng ở hai nét dọc. Đường do máy scan chạy vượt ra ngoài
 * các nét dọc, thường tới tận mép giấy.
 */
export function isDocumentLine(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  yAt: (x: number) => number
): boolean {
  const lumaAt = (x: number, y: number): number => {
    const i = (y * width + x) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  const isInk = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = (y * width + x) * 4;
    // Mực đỏ của dấu không phải đường kẻ
    return lumaAt(x, y) < 165 && data[i] - Math.max(data[i + 1], data[i + 2]) < 40;
  };

  // Đoạn dài nhất có nét đậm nằm trên quỹ đạo, cho phép đứt quãng ngắn (dấu, chữ ký đè lên)
  const maxGap = Math.max(6, Math.round(width * 0.02));
  let start = -1;
  let last = -1;
  let hits = 0;
  let best = { start: 0, end: -1, hits: 0 };
  const close = () => {
    if (start >= 0 && last - start > best.end - best.start) best = { start, end: last, hits };
  };
  for (let x = 0; x < width; x++) {
    const y = Math.round(yAt(x));
    let on = false;
    for (let dy = -2; dy <= 2 && !on; dy++) on = isInk(x, y + dy);
    if (!on) continue;
    if (start < 0 || x - last > maxGap) {
      close();
      start = x;
      hits = 0;
    }
    last = x;
    hits++;
  }
  close();
  const length = best.end - best.start + 1;
  if (length < width * 0.2 || best.hits < length * 0.6) return false;

  // Trang nghiêng thì quỹ đạo có thể trượt khỏi nét. Bám theo chính nét mực tới hết hai đầu.
  const follow = (from: number, dir: -1 | 1): { x: number; y: number } => {
    let y = Math.round(yAt(from));
    for (const dy of [0, -1, 1, -2, 2]) {
      if (isInk(from, y + dy)) {
        y += dy;
        break;
      }
    }
    const end = { x: from, y };
    let missed = 0;
    for (let x = from + dir; x >= 0 && x < width && missed <= maxGap; x += dir) {
      const reach = missed > 4 ? 2 : 1;
      let found = false;
      for (let d = 0; d <= reach && !found; d++) {
        for (const c of [y - d, y + d]) {
          if (!isInk(x, c)) continue;
          y = c;
          found = true;
          break;
        }
      }
      if (found) {
        missed = 0;
        end.x = x;
        end.y = y;
      } else missed++;
    }
    return end;
  };
  const middle = Math.round((best.start + best.end) / 2);
  const left = follow(middle, -1);
  const right = follow(middle, 1);

  // Nét dọc liền mạch đi lên hoặc đi xuống từ đầu đường kẻ
  const search = Math.max(8, Math.round(width * 0.012));
  const need = Math.max(20, Math.round(Math.min(width, height) * 0.02));
  const hasVertical = (end: { x: number; y: number }): boolean => {
    for (let x0 = end.x - search; x0 <= end.x + search; x0++) {
      if (x0 < 0 || x0 >= width) continue;
      for (const dir of [-1, 1]) {
        let x = x0;
        let run = 0;
        let miss = 0;
        for (let step = 4; step < need + 4 && miss <= 2; step++) {
          const y = end.y + dir * step;
          const next = [x, x - 1, x + 1].find((c) => isInk(c, y));
          if (next === undefined) miss++;
          else {
            x = next;
            run++;
          }
        }
        if (miss <= 2 && run >= need - 2 && Math.abs(x - x0) <= need * 0.15 + 1) return true;
      }
    }
    return false;
  };
  return hasVertical(left) && hasVertical(right);
}
