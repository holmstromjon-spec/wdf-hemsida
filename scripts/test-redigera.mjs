// Tests the edit chat on /admin/redigera/ (netlify/lib/editor.mjs, netlify/functions/redigera.mjs)
// without Claude, GitHub or Netlify: Claude's answers are scripted, and GitHub is a small
// in-memory repository filled with the real files from this working copy.
// Usage: node scripts/test-redigera.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';

process.env.EDIT_STORE = 'memory';
process.env.ADMIN_PASSWORD = 'hemligt';
process.env.ANTHROPIC_API_KEY = 'test';
process.env.GITHUB_TOKEN = 'test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const walk = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));

// ---------------------------------------------------------------- fake GitHub

const repo = new Map();
for (const p of [...walk('src/data'), ...walk('src/content'), ...walk('src/texter'), ...walk('src/assets/images'), 'netlify/functions/order.mjs', 'CLAUDE.md']) {
  repo.set(p, readFileSync(join(ROOT, p)));
}
let headSha = 'c0';
const commits = [];
const blobs = new Map();
const trees = new Map();
let pushedSinceRead = false;

async function githubFetch(url, init = {}) {
  const u = new URL(url);
  const path = u.pathname.replace('/repos/holmstromjon-spec/wdf-hemsida', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === 'GET' && path === '/git/ref/heads/main') return Response.json({ object: { sha: headSha } });
  if (method === 'GET' && path.startsWith('/git/commits/')) return Response.json({ tree: { sha: `tree-of-${path.split('/').pop()}` } });
  if (method === 'GET' && path.startsWith('/git/trees/')) return Response.json({ tree: [...repo.keys()].map((p) => ({ path: p, type: 'blob' })) });
  if (method === 'GET' && path.startsWith('/contents/')) {
    const p = decodeURIComponent(path.slice('/contents/'.length));
    return repo.has(p) ? Response.json({ encoding: 'base64', content: repo.get(p).toString('base64'), sha: 'x' }) : new Response('{}', { status: 404 });
  }
  if (method === 'POST' && path === '/git/blobs') {
    const sha = `b${blobs.size}`;
    blobs.set(sha, Buffer.from(body.content, 'base64'));
    return Response.json({ sha });
  }
  if (method === 'POST' && path === '/git/trees') {
    const sha = `t${trees.size}`;
    trees.set(sha, body);
    return Response.json({ sha });
  }
  if (method === 'POST' && path === '/git/commits') {
    const sha = `c${commits.length + 1}`;
    commits.push({ sha, ...body, files: Object.fromEntries(trees.get(body.tree).tree.map((e) => [e.path, blobs.get(e.sha)])) });
    return Response.json({ sha });
  }
  if (method === 'PATCH' && path === '/git/refs/heads/main') {
    if (pushedSinceRead) return new Response('{"message":"Update is not a fast forward"}', { status: 422 });
    headSha = body.sha;
    for (const [p, content] of Object.entries(commits.at(-1).files)) repo.set(p, content);
    return Response.json({});
  }
  throw new Error(`unexpected GitHub call ${method} ${path}`);
}
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://api.github.com/')) return githubFetch(String(url), init);
  throw new Error(`unexpected fetch ${url}`);
};

// ---------------------------------------------------------------- scripted Claude

let script = [];
const requests = [];
const fakeClaude = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push({ body, headers: init.headers });
  const next = script.shift();
  if (!next) throw new Error('Claude was called more often than scripted');
  const reply = typeof next === 'function' ? next(body) : next;
  return Response.json({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 10 }, stop_sequence: null, ...reply });
};
const tool = (name, input, id = `tu_${Math.random().toString(36).slice(2, 8)}`) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });
const say = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
const lastToolResult = (body) => body.messages.at(-1).content.find((b) => b.type === 'tool_result');

const editor = await import('../netlify/lib/editor.mjs');
editor.setClient(new Anthropic({ apiKey: 'test', fetch: fakeClaude, maxRetries: 0 }));
const { default: handler } = await import('../netlify/functions/redigera.mjs');

const auth = { Authorization: `Basic ${Buffer.from('x:hemligt').toString('base64')}` };
const call = (payload) =>
  handler(new Request('https://wilsondancefactory.se/admin/redigera/api', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Origin: 'https://wilsondancefactory.se' }, body: JSON.stringify(payload) }));

// ---------------------------------------------------------------- tests

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
};
const site = repo.get('src/data/site.yaml').toString('utf8');
const exists = (p) => repo.has(p);

await check('only content files and photos can be changed', () => {
  for (const p of ['src/data/site.yaml', 'src/data/butik.yaml', 'src/content/dansstilar/disco.md', 'src/content/aktuellt/jullov.md', 'src/texter/kopvillkor.md', 'src/assets/images/galleri/ny-bild.jpg']) {
    assert.ok(editor.isEditable(p), p);
  }
  for (const p of ['netlify/functions/order.mjs', 'src/pages/index.astro', 'CLAUDE.md', 'package.json', 'src/assets/images/brand/logo.png', 'src/assets/images/brand/ny.jpg', 'src/data/../../netlify/x.yaml', 'src/content/aktuellt/_MALL.md', 'src/content/aktuellt/../x.md', 'src/lib/data.ts', 'src/assets/images/galleri/Stor.JPG']) {
    assert.ok(!editor.isEditable(p), p);
  }
});

await check('data files are checked with the same rules as the build', () => {
  assert.deepEqual(editor.checkTextFile('src/data/site.yaml', site, exists), []);
  assert.match(editor.checkTextFile('src/data/site.yaml', site.replace(/epost: .*/, 'epost: inte-en-adress'), exists).join(), /epost/);
  assert.match(editor.checkTextFile('src/data/site.yaml', `${site}\n  trasig: [`, exists).join(), /YAML-fel/);
  const butik = repo.get('src/data/butik.yaml').toString('utf8');
  assert.deepEqual(editor.checkTextFile('src/data/butik.yaml', butik, exists), []);
  assert.match(editor.checkTextFile('src/data/butik.yaml', butik.replace('bild: junior-hoodie.jpg', 'bild: saknas.jpg'), exists).join(), /saknas\.jpg/);
  assert.match(editor.checkTextFile('src/data/butik.yaml', butik.replace('pris: 600', 'pris: sexhundra'), exists).join(), /pris/);
});

await check('content files: front matter and photos are checked', () => {
  const disco = repo.get('src/content/dansstilar/disco.md').toString('utf8');
  assert.deepEqual(editor.checkTextFile('src/content/dansstilar/disco.md', disco, exists), []);
  assert.match(editor.checkTextFile('src/content/dansstilar/disco.md', disco.replace('dsc02513.jpg', 'finns-inte.jpg'), exists).join(), /finns-inte\.jpg/);
  assert.match(editor.checkTextFile('src/content/dansstilar/disco.md', disco.replace('ordning: 9', 'ordning: nio'), exists).join(), /ordning/);
  assert.match(editor.checkTextFile('src/content/dansstilar/disco.md', disco.replace(/^---\n/, ''), exists).join(), /---/);
  const news = '---\ntitel: Jullov\ndatum: 2026-12-20\nbild: ../../assets/images/galleri/dsc02513.jpg\n---\n\nText.\n';
  assert.match(editor.checkTextFile('src/content/aktuellt/jullov.md', news, exists).join(), /bild_alt/);
  assert.deepEqual(editor.checkTextFile('src/content/aktuellt/jullov.md', news.replace('---\n\n', 'bild_alt: Dansare\n---\n\n'), exists), []);
});

await check('a chat turn: Claude reads, edits, and the change waits in the draft', async () => {
  script = [
    tool('read_file', { path: 'src/data/site.yaml' }),
    (body) => {
      assert.match(lastToolResult(body).content, /oppettider/);
      return tool('edit_file', { path: 'src/data/site.yaml', old_text: 'swish:', new_text: 'swish:' }); // no-op edit is fine
    },
    (body) => {
      assert.match(lastToolResult(body).content, /Ändrat i utkastet/);
      const line = site.split('\n').find((l) => l.includes('tid:'));
      return tool('edit_file', { path: 'src/data/site.yaml', old_text: line, new_text: line.replace(/tid: .*/, 'tid: "10.00-14.00"') });
    },
    say('Klart! Jag har ändrat öppettiderna. Kontrollera ändringen nedan och tryck Publicera.'),
  ];
  const res = await call({ action: 'chat', messages: [], text: 'Ändra öppettiderna' });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.done, true);
  assert.deepEqual(data.svar, ['Klart! Jag har ändrat öppettiderna. Kontrollera ändringen nedan och tryck Publicera.']);
  assert.equal(data.utkast.files.length, 1);
  const diff = data.utkast.files[0].diff;
  assert.ok(diff.some((l) => l.t === '+' && l.s.includes('10.00-14.00')), 'added line');
  assert.ok(diff.some((l) => l.t === '-'), 'removed line');
  assert.ok(diff.length < 12, 'only the changed lines with a little context');
  // The request to Claude: Opus 5.5, tools, fallbacks and caching.
  const req = requests.at(-1);
  assert.equal(req.body.model, 'claude-opus-5-5');
  assert.equal(req.body.fallbacks, 'default');
  assert.deepEqual(req.body.cache_control, { type: 'ephemeral' });
  assert.ok(req.body.tools.every((t) => t.strict === true));
  assert.match(String(req.headers['anthropic-beta'] ?? new Headers(req.headers).get('anthropic-beta')), /server-side-fallback-2026-07-01/);
  assert.equal(repo.get('src/data/site.yaml').toString('utf8'), site, 'nothing reaches GitHub before Publicera');
});

await check('an edit that would break the site is refused and Claude gets the reason', async () => {
  script = [
    tool('edit_file', { path: 'src/data/site.yaml', old_text: 'epost: info@wilsondancefactory.se', new_text: 'epost: info at wilsondancefactory' }),
    (body) => {
      const r = lastToolResult(body);
      assert.equal(r.is_error, true);
      assert.match(r.content, /Ändringen gjordes inte/);
      return say('Den adressen ser inte ut som en e-postadress. Vilken adress menar du?');
    },
  ];
  const data = await (await call({ action: 'chat', messages: [], text: 'Byt e-post' })).json();
  assert.equal(data.done, true);
  assert.equal(data.utkast.files.length, 1, 'still only the earlier opening hours change');
  assert.doesNotMatch(data.utkast.files[0].diff.map((l) => l.s).join(), /info at/);
});

await check('code, design and secrets cannot be read or changed', async () => {
  const ws = editor.workspace(await editor.loadDraft());
  for (const [name, input] of [
    ['read_file', { path: 'netlify/functions/order.mjs' }],
    ['read_file', { path: 'CLAUDE.md' }],
    ['edit_file', { path: 'src/pages/index.astro', old_text: 'a', new_text: 'b' }],
    ['create_file', { path: 'src/pages/ny.astro', content: 'x' }],
    ['create_file', { path: 'src/content/dansstilar/disco.md', content: 'x' }],
    ['place_image', { upload_id: 'bild-1', path: 'src/assets/images/brand/logo.png' }],
    ['place_image', { upload_id: 'bild-99', path: 'src/assets/images/galleri/ny.jpg' }],
  ]) {
    const out = await editor.runTool(ws, name, input);
    assert.ok(out.error, `${name} ${input.path} should be refused`);
  }
});

await check('an attached photo can replace a dance style photo; Publicera commits everything at once', async () => {
  const photo = Buffer.from('fake-jpeg-bytes').toString('base64');
  script = [
    (body) => {
      const content = body.messages.at(-1).content;
      assert.equal(content[0].type, 'image', 'Claude sees the photo');
      assert.match(content[1].text, /bild-1/);
      return tool('place_image', { upload_id: 'bild-1', path: 'src/assets/images/galleri/dsc02513.jpg' });
    },
    say('Jag har bytt bilden på Disco.'),
  ];
  const data = await (await call({ action: 'chat', messages: [], text: 'Byt bilden på Disco', image: { full: photo, small: photo, width: 1600, height: 1200 } })).json();
  assert.equal(data.done, true);
  const img = data.utkast.files.find((f) => f.image);
  assert.equal(img.path, 'src/assets/images/galleri/dsc02513.jpg');

  const pic = await handler(new Request('https://wilsondancefactory.se/admin/redigera/bild?id=bild-1', { headers: auth }));
  assert.equal(pic.headers.get('content-type'), 'image/jpeg');

  const pub = await call({ action: 'publish', summary: 'Ändra öppettiderna' });
  assert.equal(pub.status, 200);
  const { commit } = await pub.json();
  assert.equal(commits.length, 1);
  assert.equal(commit, commits[0].sha);
  assert.deepEqual(Object.keys(commits[0].files).sort(), ['src/assets/images/galleri/dsc02513.jpg', 'src/data/site.yaml']);
  assert.match(commits[0].message, /^Ändra öppettiderna\n\nPublicerat via \/admin\/redigera\//);
  assert.equal(repo.get('src/assets/images/galleri/dsc02513.jpg').toString(), 'fake-jpeg-bytes');
  assert.match(repo.get('src/data/site.yaml').toString(), /10\.00-14\.00/);
  assert.equal((await editor.describeDraft()).files.length, 0, 'the draft is empty after publishing');
});

await check('Publicera with an empty draft, or after someone else pushed, does not overwrite', async () => {
  let res = await call({ action: 'publish' });
  assert.equal(res.status, 409);
  const ws = editor.workspace(await editor.loadDraft());
  const before = repo.get('src/texter/kopvillkor.md').toString('utf8');
  const out = await editor.runTool(ws, 'edit_file', { path: 'src/texter/kopvillkor.md', old_text: '## Allmänt', new_text: '## Allmänt om köp' });
  assert.ok(!out.error, out.error);
  await editor.saveDraft(ws.draft);
  pushedSinceRead = true;
  res = await call({ action: 'publish' });
  assert.equal(res.status, 502);
  assert.equal(repo.get('src/texter/kopvillkor.md').toString('utf8'), before);
  pushedSinceRead = false;
  res = await call({ action: 'discard' });
  assert.equal((await res.json()).utkast.files.length, 0);
});

await check('a news item can be created; a long task continues in a second request', async () => {
  script = [
    tool('read_file', { path: 'src/data/termin.yaml' }),
    tool('create_file', { path: 'src/content/aktuellt/jullov.md', content: '---\ntitel: Jullov\ndatum: 2026-12-20\nutdrag: Vi har jullov.\n---\n\nGod jul!' }),
    say('Nyheten är skapad.'),
  ];
  const first = editor.runTurn([{ role: 'user', content: 'Skriv en nyhet om jullovet' }], { maxCalls: 2 });
  const r1 = await first;
  assert.equal(r1.done, false, 'stops after its share of the time');
  const data = await (await call({ action: 'continue', messages: r1.messages })).json();
  assert.equal(data.done, true);
  assert.deepEqual(data.svar, ['Nyheten är skapad.']);
  assert.equal(data.utkast.files[0].path, 'src/content/aktuellt/jullov.md');
  assert.equal(data.utkast.files[0].isNew, true);
  await editor.clearDraft();
});

await check('after a fallback, blocks before the switch are not sent back', () => {
  const content = [
    { type: 'thinking', thinking: '', signature: 's1' },
    { type: 'text', text: 'Jag' },
    { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
    { type: 'thinking', thinking: '', signature: 's2' },
    { type: 'tool_use', id: 't', name: 'list_files', input: {} },
  ];
  assert.deepEqual(editor.echoable(content).map((b) => b.type), ['text', 'fallback', 'thinking', 'tool_use']);
  assert.equal(editor.echoable(content.slice(3)).length, 2, 'no fallback: unchanged');
});

await check('the page needs the password, and says so when the keys are missing', async () => {
  const anon = await handler(new Request('https://wilsondancefactory.se/admin/redigera/'));
  assert.equal(anon.status, 401);
  const page = await handler(new Request('https://wilsondancefactory.se/admin/redigera/', { headers: auth }));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Ändra hemsidan[\s\S]*Publicera/);
  const foreign = await handler(new Request('https://wilsondancefactory.se/admin/redigera/api', { method: 'POST', headers: { ...auth, Origin: 'https://evil.example' }, body: '{}' }));
  assert.equal(foreign.status, 403);
  delete process.env.ANTHROPIC_API_KEY;
  const off = await call({ action: 'chat', messages: [], text: 'hej' });
  assert.equal(off.status, 503);
  const offPage = await handler(new Request('https://wilsondancefactory.se/admin/redigera/', { headers: auth }));
  assert.match(await offPage.text(), /inte aktiverad/);
  process.env.ANTHROPIC_API_KEY = 'test';
});

console.log(results.join('\n'));
if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);
