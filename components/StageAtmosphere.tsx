import type { CSSProperties } from 'react';

const stars = Array.from({ length: 78 }, (_, index) => {
  const seed = (index * 137 + 47) % 997;
  const side = index % 2;
  return {
    left: `${side ? 75 + (seed % 230) / 10 : 2 + (seed % 230) / 10}%`,
    top: `${3 + ((index * 73 + 29) % 910) / 10}%`,
    size: `${1 + (index % 3) * .65}px`,
    duration: `${6 + index % 7}s`,
    delay: `${-((index * 17) % 110) / 10}s`,
    accent: index % 11 === 0,
  };
});

export default function StageAtmosphere() {
  return <>
    <div className="stage-night-sky" aria-hidden="true">
      {stars.map((star, index) => <span key={index} className={`stage-sky-star${star.accent ? ' star-accent' : ''}`} style={{ left: star.left, top: star.top, '--star-size': star.size, '--star-duration': star.duration, '--star-delay': star.delay } as CSSProperties} />)}
    </div>
    <div className="stage-sleigh-flight" aria-hidden="true"><img className="stage-sleigh-image" src="/santa-sleigh.webp" alt="" width="2172" height="724" /></div>
  </>;
}
