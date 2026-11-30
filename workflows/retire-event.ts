import { sleep } from 'workflow';
export async function retireEvent(at: string) {
  'use workflow';
  await sleep(new Date(at));
  await eraseEvent();
}
async function eraseEvent() {
  'use step';
  const { transact } = await import('../lib/store');
  const { purgeExpired } = await import('../lib/domain');
  await transact(state => { purgeExpired(state); });
  console.info('Event retention cleanup completed');
}
