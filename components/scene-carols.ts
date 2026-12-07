type Carol = { title: string; src: string };

export const snowCarol: Carol = { title: '고요한 밤', src: '/carols/v1/silent-night.mp3' };
const clearCarols: readonly Carol[] = [
  { title: '징글벨', src: '/carols/v1/jingle-bells.mp3' },
  { title: '참 반가운 성도여', src: '/carols/v1/o-come-all-ye-faithful.mp3' },
  { title: '곧 오소서 임마누엘', src: '/carols/v1/o-come-emmanuel.mp3' },
];

export function createCarolPlaylist() {
  let remaining: Carol[] = [];
  let lastClear: Carol | undefined;
  return (snow: boolean): Carol => {
    if (snow) return snowCarol;
    if (remaining.length === 0) remaining = [...clearCarols];
    const choices = remaining.filter(carol => carol !== lastClear);
    const next = choices[Math.floor(Math.random() * choices.length)];
    remaining.splice(remaining.indexOf(next), 1);
    lastClear = next;
    return next;
  };
}
