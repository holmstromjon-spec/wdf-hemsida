// Reads files from, and commits to, the site's GitHub repository for the edit chat on
// /admin/redigera/. A commit to main makes Netlify build and publish the site, exactly as when
// Jon pushes a change.
// Environment (Netlify, never in the repo):
//   GITHUB_TOKEN   fine-grained token for this repository only, permission Contents: read and write
//   GITHUB_REPO    defaults to holmstromjon-spec/wdf-hemsida
//   GITHUB_BRANCH  defaults to main

const API = 'https://api.github.com';
export const repo = () => process.env.GITHUB_REPO || 'holmstromjon-spec/wdf-hemsida';
export const branch = () => process.env.GITHUB_BRANCH || 'main';
export const githubConfigured = () => Boolean(process.env.GITHUB_TOKEN);

async function gh(path, init = {}) {
  const res = await fetch(`${API}/repos/${repo()}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'wdf-hemsida-admin',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub svarade ${res.status} på ${path}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

/** The latest commit on the branch: { commit, tree } shas. */
export async function head() {
  const ref = await gh(`/git/ref/heads/${branch()}`);
  const commit = await gh(`/git/commits/${ref.object.sha}`);
  return { commit: ref.object.sha, tree: commit.tree.sha };
}

/** Every file path in the repository (blobs only). */
export async function listFiles() {
  const { tree } = await head();
  const res = await gh(`/git/trees/${tree}?recursive=1`);
  return res.tree.filter((e) => e.type === 'blob').map((e) => e.path);
}

/** A file's content as a Buffer, or null if it does not exist. */
export async function readFile(path) {
  try {
    const res = await gh(`/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${branch()}`);
    if (res.encoding === 'base64' && res.content) return Buffer.from(res.content, 'base64');
    // Files over 1 MB come without content: fetch the blob instead.
    const blob = await gh(`/git/blobs/${res.sha}`);
    return Buffer.from(blob.content, 'base64');
  } catch (err) {
    if (/svarade 404/.test(err.message)) return null;
    throw err;
  }
}

/**
 * Commits several files at once. files: { path: Buffer }. Returns the new commit sha.
 * Fails (instead of overwriting) if someone else pushed to the branch in the meantime.
 */
export async function commitFiles(files, message) {
  const base = await head();
  const tree = [];
  for (const [path, content] of Object.entries(files)) {
    const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: content.toString('base64'), encoding: 'base64' }) });
    tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const newTree = await gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: base.tree, tree }) });
  const commit = await gh('/git/commits', {
    method: 'POST',
    body: JSON.stringify({ message, tree: newTree.sha, parents: [base.commit] }),
  });
  await gh(`/git/refs/heads/${branch()}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
  return commit.sha;
}
