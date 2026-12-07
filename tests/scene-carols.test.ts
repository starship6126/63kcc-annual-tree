import { describe, expect, it, vi } from 'vitest';
import { createCarolPlaylist, snowCarol } from '../components/scene-carols';

describe('weather carols', () => {
  it('plays all three clear-weather carols before repeating, even across snow changes', () => {
    const next = createCarolPlaylist();
    let last = '';
    for (let round = 0; round < 5; round++) {
      const titles = new Set<string>();
      for (let index = 0; index < 3; index++) {
        expect(next(true)).toBe(snowCarol);
        const current = next(false);
        expect(current).not.toBe(snowCarol);
        expect(current.title).not.toBe(last);
        titles.add(current.title);
        last = current.title;
      }
      expect(titles.size).toBe(3);
    }
  });

  it('chooses a fresh random starting carol for each player', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(.99);
    try {
      expect(createCarolPlaylist()(false)).not.toBe(createCarolPlaylist()(false));
    } finally {
      random.mockRestore();
    }
  });
});
