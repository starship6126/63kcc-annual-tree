'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import styles from './SceneSnow.module.css';

const STORAGE_KEY = 'kcc-scene-snow-v1';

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

const flakes = Array.from({ length: 32 }, (_, index) => ({
  left: `${(index * 43.7 + 7.3) % 100}%`,
  '--snow-size': `${2 + index % 3}px`,
  '--snow-opacity': .22 + (index % 5) * .065,
  '--snow-drift': `${(index % 2 ? 1 : -1) * (10 + index % 7 * 4)}px`,
  '--snow-duration': `${18 + index % 9 * 2}s`,
  '--snow-delay': `${-(index * 7.3 % (18 + index % 9 * 2))}s`,
}) as CSSProperties);

export function SceneEdges({ shaded = false }: { shaded?: boolean }) {
  return <div className="tree-edges" aria-hidden="true">
    <div className="tree-edge-photo" />
    <div className="tree-edge-photo tree-edge-snow" />
    {shaded && <div className="scene-shade" />}
  </div>;
}

export function SceneSnow({ enabled }: { enabled: boolean }) {
  const [snowPhotoReady, setSnowPhotoReady] = useState(false);
  // A cached photo can finish loading before React attaches the load handler.
  const checkSnowPhoto = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth > 0) setSnowPhotoReady(true);
  }, []);
  const showSnow = enabled && snowPhotoReady;

  return <>
    <div className={styles.backdrop} aria-hidden="true">
      <img src="/annual-tree-clear.webp" alt="" width="1672" height="941" fetchPriority="high" />
      <img ref={checkSnowPhoto} className={styles.fade} data-active={showSnow} src="/annual-tree-snow.webp" alt="" width="1672" height="941" onLoad={() => setSnowPhotoReady(true)} />
    </div>
    <div className={`${styles.snow} ${styles.fade}`} data-active={showSnow} data-scene-snow aria-hidden="true">
      {flakes.map((style, index) => <span key={index} className={styles.flake} style={style} />)}
    </div>
  </>;
}
