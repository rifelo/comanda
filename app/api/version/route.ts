// The deployment this server runs. The POS polls it to reload itself after a
// deploy (app/pos/pos-update.ts): the register stays open all day in full
// screen and would otherwise keep printing with yesterday's code.
export const dynamic = "force-dynamic";

export function GET() {
  const v = process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "dev";
  return Response.json({ v }, { headers: { "cache-control": "no-store" } });
}
