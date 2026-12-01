// Kept as a harmless compatibility target for an older scheduled workflow.
export async function retireEvent(_at: string) {
  'use workflow';
  return { automaticCleanup: false };
}
