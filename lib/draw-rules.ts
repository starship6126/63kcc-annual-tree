export const CURRENT_DRAW_ENGINE = 2;
export type DrawEngineVersion = 1 | typeof CURRENT_DRAW_ENGINE;

export function raceWinnerCount(engineVersion: number | undefined): 0 | 1 | 3 {
  if (engineVersion === CURRENT_DRAW_ENGINE) return 1;
  if (engineVersion === 1) return 3; // Honor the rules of rounds started before the change.
  return 0;
}
