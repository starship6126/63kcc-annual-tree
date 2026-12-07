/** Limit visual density without limiting letters or lucky-draw eligibility. */
export const ORNAMENTS_PER_TREE = 24;

export function getTreePage<T>(items: readonly T[], requestedIndex: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / ORNAMENTS_PER_TREE));
  const normalized = Number.isFinite(requestedIndex) ? Math.floor(requestedIndex) : 0;
  const index = Math.max(0, Math.min(totalPages - 1, normalized));
  const start = index * ORNAMENTS_PER_TREE;
  return { items: items.slice(start, start + ORNAMENTS_PER_TREE), index, totalPages, total: items.length };
}

/** Fill one tree before the next, keeping each ornament on its saved branch when possible. */
export function arrangeTreeOrnaments<T extends { slot?: number }>(ornaments: readonly T[]) {
  const ordered = ornaments.map((ornament, index) => {
    const slot = ornament.slot;
    return { ornament, slot: slot !== undefined && Number.isSafeInteger(slot) && slot >= 0 ? slot : index };
  }).sort((a, b) => a.slot - b.slot);

  let available: number[] = [];
  return ordered.map(({ ornament, slot }, index) => {
    const offset = index % ORNAMENTS_PER_TREE;
    if (offset === 0) available = Array.from({ length: ORNAMENTS_PER_TREE }, (_, branch) => branch);
    const treeStart = index - offset;
    const preferred = available.indexOf(slot - treeStart);
    // Ornaments saved on a later tree take this tree's first vacant branch.
    const [branch] = available.splice(preferred === -1 ? 0 : preferred, 1);
    return { ornament, branch };
  });
}
