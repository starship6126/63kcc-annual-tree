/** Limit visual density without limiting letters or lucky-draw eligibility. */
export const ORNAMENTS_PER_TREE = 24;

export function getTreePage<T>(items: readonly T[], requestedIndex: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / ORNAMENTS_PER_TREE));
  const normalized = Number.isFinite(requestedIndex) ? Math.floor(requestedIndex) : 0;
  const index = Math.max(0, Math.min(totalPages - 1, normalized));
  const start = index * ORNAMENTS_PER_TREE;
  return { items: items.slice(start, start + ORNAMENTS_PER_TREE), index, totalPages, total: items.length };
}

/** Saved slots determine order. Visible ornaments fill each tree from its top branch down. */
export function arrangeTreeOrnaments<T extends { slot?: number }>(ornaments: readonly T[]) {
  const ordered = ornaments.map((ornament, index) => {
    const slot = ornament.slot;
    return { ornament, slot: slot !== undefined && Number.isSafeInteger(slot) && slot >= 0 ? slot : index };
  }).sort((a, b) => a.slot - b.slot);

  return ordered.map(({ ornament }, index) => ({ ornament, branch: index % ORNAMENTS_PER_TREE }));
}
