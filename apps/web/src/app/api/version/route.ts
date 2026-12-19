/** Let an open app compare its own build with the one currently serving new pages. */
export function GET() {
  return Response.json({ version: process.env.BINDU_WEB_BUILD }, {
    headers: { "Cache-Control": "no-store" },
  });
}
