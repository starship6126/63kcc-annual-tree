import type { Ornament } from '../lib/types';
import styles from './StageOrnament.module.css';

const assets: Record<Ornament, string> = {
  bauble: 'red-ball',
  snow: 'gold-ball',
  heart: 'red-glitter',
  gift: 'bow',
  bell: 'gold-drop',
  star: 'gold-texture',
};

/** The picker, letter previews, and trees share the same saved-kind photographs. */
export default function StageOrnament({ kind, className = '' }: { kind: Ornament; className?: string }) {
  return <img className={`${styles.ornament} ${className}`.trim()} src={`/stage-ornaments/${assets[kind]}.webp`} alt="" width="192" height="192" aria-hidden="true" data-stage-ornament-kind={kind} draggable="false" />;
}
