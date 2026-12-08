import { allowsReleaseCheck, readReleaseSnapshot } from '@/lib/release-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' };

export async function GET(request: Request) {
  try {
    if (!allowsReleaseCheck(request.headers.get('authorization'), process.env))
      return new Response(null, { status: 401, headers });
    const { proof } = await readReleaseSnapshot();
    return Response.json(proof, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
