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

/** Photographic stage variants leave the saved kind and home design unchanged. */
export default function StageOrnament({ kind }: { kind: Ornament }) {
  return <img className={styles.ornament} src={`/stage-ornaments/${assets[kind]}.webp`} alt="" width="192" height="192" aria-hidden="true" data-stage-ornament-kind={kind} draggable="false" />;
}
