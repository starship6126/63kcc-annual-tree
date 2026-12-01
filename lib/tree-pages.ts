/** Limit visual density without limiting letters or lucky-draw eligibility. */
export const ORNAMENTS_PER_TREE = 24;

export function getTreePage<T>(items: readonly T[], requestedIndex: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / ORNAMENTS_PER_TREE));
  const normalized = Number.isFinite(requestedIndex) ? Math.floor(requestedIndex) : 0;
  const index = Math.max(0, Math.min(totalPages - 1, normalized));
  const start = index * ORNAMENTS_PER_TREE;
  return { items: items.slice(start, start + ORNAMENTS_PER_TREE), index, totalPages, total: items.length };
}

function slottedItems<T extends { slot?: number }>(items: readonly T[]) {
  return items.map((item, index) => ({ item, slot: Number.isSafeInteger(item.slot) && item.slot! >= 0 ? item.slot! : index }));
}

/** Pages retain reserved places; removing a letter never packs its neighbors. */
export function getOrnamentTreePage<T extends { slot?: number }>(items: readonly T[], requestedIndex: number) {
  const slotted = slottedItems(items);
  const trees = [...new Set(slotted.map(entry => Math.floor(entry.slot / ORNAMENTS_PER_TREE)))].sort((a, b) => a - b);
  const totalPages = Math.max(1, trees.length);
  const normalized = Number.isFinite(requestedIndex) ? Math.floor(requestedIndex) : 0;
  const index = Math.max(0, Math.min(totalPages - 1, normalized));
  const slotPage = trees[index] ?? 0;
  const page = slotted.filter(entry => Math.floor(entry.slot / ORNAMENTS_PER_TREE) === slotPage).sort((a, b) => a.slot - b.slot);
  return { items: page.map(entry => entry.item), index, slotPage, totalPages, total: items.length };
}

export function getOrnamentTreePageIndex<T extends { slot?: number }>(items: readonly T[], slot: number) {
  const trees = [...new Set(slottedItems(items).map(entry => Math.floor(entry.slot / ORNAMENTS_PER_TREE)))].sort((a, b) => a - b);
  return Math.max(0, trees.indexOf(Math.floor(slot / ORNAMENTS_PER_TREE)));
}
