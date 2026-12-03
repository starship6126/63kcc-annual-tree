'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import styles from './SceneSnow.module.css';

const STORAGE_KEY = 'kcc-scene-snow-v1';
const FADE_MS = 3000;
const fadeStyle = { '--snow-fade': `${FADE_MS}ms` } as CSSProperties;

export function useSceneSnow(): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [enabled, setEnabledState] = useState(false);
  const current = useRef(false);

  useEffect(() => {
    try {
      current.current = window.localStorage.getItem(STORAGE_KEY) === 'true';
      setEnabledState(current.current);
    } catch { /* Storage can be unavailable; the effect stays off until selected. */ }

    const synchronize = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      current.current = event.newValue === 'true';
      setEnabledState(current.current);
    };
    window.addEventListener('storage', synchronize);
    return () => window.removeEventListener('storage', synchronize);
  }, []);

  const setEnabled = useCallback<Dispatch<SetStateAction<boolean>>>(value => {
    const next = typeof value === 'function' ? value(current.current) : value;
    current.current = next;
    setEnabledState(next);
    try { window.localStorage.setItem(STORAGE_KEY, String(next)); }
    catch { /* The current screen still works when preferences cannot be saved. */ }
  }, []);

  return [enabled, setEnabled];
}

function createFlakes() {
  // Use the same field on both screens. Negative delays spread flakes from sky to ground on the first frame.
  let seed = 63;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  return Array.from({ length: 168 }, (_, index) => {
    const depth = (index % 4) / 3;
    const duration = 16 - 9 * depth + 4 * sample();
    const drift = (sample() - .4) * (10 + 8 * depth);
    const style = {
      left: `${(-3 + 106 * sample()).toFixed(2)}%`,
      '--snow-size': (2 + 4.4 * depth + 1.8 * sample()).toFixed(2),
      '--snow-opacity': (.38 + .32 * depth + .16 * sample()).toFixed(2),
      '--snow-drift': `${drift.toFixed(2)}vmin`,
      '--snow-mid-drift': `${(drift / 2 + (sample() - .5) * 6).toFixed(2)}vmin`,
      '--snow-duration': `${duration.toFixed(2)}s`,
      '--snow-delay': `${(-duration * sample()).toFixed(2)}s`,
    } as CSSProperties;
    return <span key={index} className={styles.flake} style={style} />;
  });
}

const flakes = createFlakes();

export function SceneSnow({ enabled }: { enabled: boolean }) {
  const [snowPhotoReady, setSnowPhotoReady] = useState(false);
  // A cached photo can finish loading before React attaches the load handler.
  const checkSnowPhoto = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth > 0) setSnowPhotoReady(true);
  }, []);
  const showSnow = enabled && snowPhotoReady;
  const [keepFlakes, setKeepFlakes] = useState(false);
  useEffect(() => {
    if (showSnow === keepFlakes) return;
    if (showSnow) { setKeepFlakes(true); return; }
    // Let the flakes keep falling through the fade-out, then release their animation layers.
    const timer = window.setTimeout(() => setKeepFlakes(false), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [showSnow, keepFlakes]);

  return <>
    <div className={styles.backdrop} style={fadeStyle} aria-hidden="true">
      <img src="/annual-tree-clear.webp" alt="" width="1672" height="941" fetchPriority="high" />
      <img ref={checkSnowPhoto} className={styles.fade} data-active={showSnow} src="/annual-tree-snow.webp" alt="" width="1672" height="941" onLoad={() => setSnowPhotoReady(true)} />
    </div>
    <div className={`${styles.snow} ${styles.fade}`} style={fadeStyle} data-active={showSnow} data-scene-snow aria-hidden="true">
      {(showSnow || keepFlakes) && flakes}
    </div>
  </>;
}
