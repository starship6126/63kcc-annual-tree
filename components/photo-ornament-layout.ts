import type { CSSProperties } from 'react';
import { ornamentPosition } from '../lib/ornament-layout';

type PhotoOrnamentStyle = CSSProperties & { '--stage-ornament-scale': number; '--photo-label-space': string };

/** The participant scene uses the same photographic branch coordinates as the TV. */
export function photoOrnamentPosition(index: number, total: number, id: string): PhotoOrnamentStyle {
  const base = ornamentPosition(index, total);
  let hash = 2166136261;
  for (let position = 0; position < id.length; position++) hash = Math.imul(hash ^ id.charCodeAt(position), 16777619);
  const horizontal = ((hash >>> 0) & 1023) / 1023 - .5;
  const vertical = ((hash >>> 10) & 1023) / 1023 - .5;
  const variation = ((hash >>> 20) & 1023) / 1023;
  const row = Math.floor((Math.sqrt(8 * index + 1) - 1) / 2);
  const first = row * (row + 1) / 2;
  const occupied = Math.min(row + 1, total - first);
  const neighbor = occupied > 1 ? ornamentPosition(index === first ? index + 1 : index - 1, total) : null;
  const safeGap = neighbor ? Math.max(0, Math.abs(parseFloat(base.left) - parseFloat(neighbor.left)) - 1.4) : null;
  return {
    ...base,
    left: `${parseFloat(base.left) + horizontal * 1.4}%`,
    top: `${parseFloat(base.top) + vertical}%`,
    '--stage-ornament-scale': .85 + variation * .15,
    '--photo-label-space': safeGap === null ? '102px' : `calc(var(--tree-scene-height) * ${safeGap / 150})`,
  };
}
