/** Triangular rows reserve one place near the tip and more along each lower bough. */
export function ornamentPosition(index: number, total: number) {
  const count = Math.max(1, total);
  const rows = Math.ceil((Math.sqrt(8 * count + 1) - 1) / 2);
  const row = Math.min(rows - 1, Math.floor((Math.sqrt(8 * index + 1) - 1) / 2));
  const first = row * (row + 1) / 2;
  const capacity = row + 1;
  const occupied = Math.min(capacity, count - first);
  const column = index - first;
  const depth = rows === 1 ? .45 : row / (rows - 1);
  const top = rows === 1 ? 48 : 26 + depth * 54;
  const halfSpan = (top - 16) * .58;
  const spacing = capacity === 1 ? 0 : halfSpan * 2 / (capacity - 1);
  const left = 50 + (column - (occupied - 1) / 2) * spacing;
  const widthPercent = Math.min(10, 68 / Math.max(1, rows - 1) * .82);
  return {
    left: `${left}%`, top: `${top}%`,
    width: `clamp(24px, ${widthPercent}%, 46px)`,
    height: 'auto', aspectRatio: '64 / 76',
  };
}
