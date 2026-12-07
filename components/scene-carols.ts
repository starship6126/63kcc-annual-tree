export type Carol = { title: string; artist: string; src: string; sourceUrl: string };

export const snowCarol: Carol = {
  title: '고요한 밤',
  artist: 'Pracchia-78',
  src: '/carols/v2/silent-night.mp3',
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:Franz_Xaver_Gruber_-_Stille_Nacht_-_Astro_del_Ciel.ogg',
};
const clearCarols: readonly Carol[] = [
  {
    title: '그 맑고 환한 밤중에',
    artist: 'Pracchia-78',
    src: '/carols/v2/midnight-clear.mp3',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Richard_Storrs_Willis_-_It_Came_Upon_The_Midnight_Clear.ogg',
  },
  {
    title: '이새의 뿌리에서',
    artist: 'Pracchia-78',
    src: '/carols/v2/lo-how-a-rose.mp3',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Michael_Praetorius_-_Es_ist_ein%27_Ros%27_entsprungen.ogg',
  },
  {
    title: '오 거룩한 밤',
    artist: 'Ken Gamble',
    src: '/carols/v2/o-holy-night.mp3',
    sourceUrl: 'https://archive.org/details/OHolyNight_983',
  },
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
