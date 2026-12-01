import { DRAW_DURATION_MS } from './draw-animation';

export interface DrawMapMetrics { width: number; height: number; viewHeight: number; travel: number }
const dimension = (value: number) => Number.isFinite(value) && value > 0 ? value : 1;
export function getDrawMapMetrics(viewWidth: number, viewHeight: number): DrawMapMetrics {
  const width = dimension(viewWidth); const height = dimension(viewHeight);
  return { width, height: height * 6, viewHeight: height, travel: height * 5 };
}
export function getDrawCameraY(value: number, metrics: DrawMapMetrics): number {
  const progress = Number.isFinite(value) ? Math.max(0, Math.min(1, value / Math.min(DRAW_DURATION_MS, 24_000))) : 0;
  return progress * metrics.travel;
}
export function shortenDrawLabel(name: string, requested = 10): string {
  const limit = Number.isInteger(requested) && requested > 0 ? requested : 10;
  const parts = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(name), part => part.segment)
    : Array.from(name);
  return parts.length > limit ? parts.slice(0, limit).join('') + '…' : name;
}
export const DRAW_TRACK_POINTS = [
  [0, .50, .22], [.09, .68, .18], [.18, .32, .17], [.27, .32, .29],
  [.36, .70, .20], [.45, .70, .22], [.54, .34, .27], [.63, .59, .30],
  [.73, .36, .22], [.84, .59, .27], [.94, .50, .20], [1, .50, .13],
] as const;
export function getDrawCorridor(worldY: number, map: DrawMapMetrics) {
  const fraction = Math.max(0, Math.min(1, worldY / map.height));
  let index = 0;
  while (index < DRAW_TRACK_POINTS.length - 2 && fraction > DRAW_TRACK_POINTS[index + 1][0]) index++;
  const from = DRAW_TRACK_POINTS[index]; const to = DRAW_TRACK_POINTS[index + 1];
  const t = Math.max(0, Math.min(1, (fraction - from[0]) / (to[0] - from[0])));
  const center = (from[1] + (to[1] - from[1]) * t) * map.width;
  const half = (from[2] + (to[2] - from[2]) * t) * map.width;
  const spanY = (to[0] - from[0]) * map.height;
  return { center, left: center - half, right: center + half,
    leftSlope: ((to[1] - to[2]) - (from[1] - from[2])) * map.width / spanY,
    rightSlope: ((to[1] + to[2]) - (from[1] + from[2])) * map.width / spanY };
}
