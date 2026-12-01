import styles from './StageAtmosphere.module.css';

export default function StageAtmosphere() {
  return <div className={styles.atmosphere} data-santa-occlusion aria-hidden="true">
    <div className={styles.moon} data-scene-moon>
      <img className={styles.moonImage} src="/full-moon.webp" alt="" width="512" height="512" draggable="false" />
    </div>
    <div className={styles.flight} data-santa-flight>
      <img className={styles.image} data-santa-image src="/santa-sleigh.webp" alt="" width="2172" height="724" />
    </div>
  </div>;
}
