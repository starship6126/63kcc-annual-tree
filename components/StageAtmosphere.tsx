'use client';

import { useRef, useState } from 'react';
import { Modal } from './ui';
import styles from './StageAtmosphere.module.css';

export default function StageAtmosphere() {
  const [open, setOpen] = useState(false);
  const moonRef = useRef<HTMLButtonElement>(null);
  function closeLetter() {
    setOpen(false);
    requestAnimationFrame(() => moonRef.current?.focus({ preventScroll: true }));
  }
  return <><div className={styles.atmosphere} data-santa-occlusion>
    <button ref={moonRef} type="button" className={styles.moon} data-scene-moon aria-label="제작자의 편지 열기" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <img className={styles.moonImage} src="/full-moon.webp" alt="" width="512" height="512" draggable="false" />
    </button>
    <div className={styles.flight} data-santa-flight aria-hidden="true">
      <img className={styles.image} data-santa-image src="/santa-sleigh.webp" alt="" width="2172" height="724" />
    </div>
  </div>{open ? <Modal title="제작자의 편지" className={`creator-letter-modal ${styles.letterModal}`} onClose={closeLetter}>
    <div className={`letter-paper ${styles.letterPaper}`}><p>메리 케리스마스</p><span className={`letter-signature ${styles.signature}`}>63대 KCC 성대 지부장 박주선 (제작자)</span></div>
  </Modal> : null}</>;
}
