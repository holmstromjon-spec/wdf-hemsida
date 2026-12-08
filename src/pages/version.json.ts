// Which commit the live site was built from. /admin/redigera/ checks it after Publicera, to tell
// staff when their change is live (or that the build seems to have failed).
// COMMIT_REF is set by Netlify during the build.
export const GET = () =>
  new Response(JSON.stringify({ commit: process.env.COMMIT_REF ?? null, byggd: new Date().toISOString() }), {
    headers: { 'Content-Type': 'application/json' },
  });
