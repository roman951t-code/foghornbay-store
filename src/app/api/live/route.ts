// This probe must stay independent of PostgreSQL, including its request counters.
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({status: 'ok'}, {headers: {'Cache-Control': 'no-store'}});
}
