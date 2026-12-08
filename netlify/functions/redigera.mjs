// /admin/redigera/ – "Ändra hemsidan": staff write to Claude what they want changed, see every
// change before and after, and press Publicera. The logic and the safety rails are in
// netlify/lib/editor.mjs; this file is the page and its small JSON API.
// Behind the admin password (netlify/lib/admin.mjs).

import { escapeHtml, guard, page, respond } from '../lib/admin.mjs';
import { githubConfigured } from '../lib/github.mjs';
import { addUpload, clearDraft, describeDraft, loadDraft, publishDraft, runTurn } from '../lib/editor.mjs';

const TITLE = 'Ändra hemsidan';
const MAX_BODY = 5_500_000; // a function accepts at most 6 MB
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });

/** Claude's answers since the user's last own message (not tool results). */
function latestReplies(messages) {
  let start = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && (typeof m.content === 'string' || m.content.some((b) => b.type === 'text'))) {
      start = i + 1;
      break;
    }
  }
  return messages
    .slice(start)
    .filter((m) => m.role === 'assistant')
    .flatMap((m) => m.content.filter((b) => b.type === 'text' && b.text.trim()).map((b) => b.text));
}

function validMessages(messages) {
  return (
    Array.isArray(messages) &&
    messages.length <= 400 &&
    messages.every((m) => m && (m.role === 'user' || m.role === 'assistant') && (typeof m.content === 'string' || Array.isArray(m.content)))
  );
}

async function api(req) {
  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > MAX_BODY) return json({ fel: 'Bilden är för stor. Försök med en mindre bild.' }, 413);
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ fel: 'Felaktig förfrågan.' }, 400);
  }

  if (body.action === 'chat' || body.action === 'continue') {
    if (!process.env.ANTHROPIC_API_KEY) return json({ fel: 'Chatten är inte aktiverad ännu (ANTHROPIC_API_KEY saknas i Netlify).' }, 503);
    if (!githubConfigured()) return json({ fel: 'Chatten är inte aktiverad ännu (GITHUB_TOKEN saknas i Netlify).' }, 503);
    const messages = body.messages ?? [];
    if (!validMessages(messages)) return json({ fel: 'Felaktig förfrågan.' }, 400);

    if (body.action === 'chat') {
      const text = String(body.text ?? '').trim().slice(0, 8000);
      const content = [];
      if (body.image) {
        const { full, small, width, height } = body.image;
        if (typeof full !== 'string' || typeof small !== 'string') return json({ fel: 'Bilden kunde inte läsas.' }, 400);
        const id = await addUpload(full, Number(width) || 0, Number(height) || 0);
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: small } });
        content.push({ type: 'text', text: `[Bifogad bild: ${id}, ${width}×${height} px]` });
      }
      if (text) content.push({ type: 'text', text });
      if (!content.length) return json({ fel: 'Skriv något först.' }, 400);
      messages.push({ role: 'user', content });
    }

    try {
      const turn = await runTurn(messages);
      return json({ ...turn, svar: turn.done ? latestReplies(turn.messages) : [], utkast: await describeDraft() });
    } catch (err) {
      console.error('[redigera]', err);
      return json({ fel: 'Något gick fel i kontakten med Claude. Försök igen om en stund.', messages }, 502);
    }
  }

  if (body.action === 'publish') {
    try {
      const res = await publishDraft(String(body.summary ?? ''));
      if (res.problems) return json({ fel: res.problems.join('\n') }, 409);
      return json({ commit: res.commit });
    } catch (err) {
      console.error('[redigera] publish', err);
      // 422: someone else changed the site at the same moment. Nothing was overwritten; trying again works.
      const fel = /svarade 422/.test(err.message)
        ? 'Hemsidan ändrades av någon annan precis samtidigt, så inget publicerades. Tryck Publicera igen.'
        : 'Publiceringen misslyckades, och inget har ändrats på hemsidan. Försök igen om en stund, eller hör av dig till Jon.';
      return json({ fel }, 502);
    }
  }

  if (body.action === 'discard') {
    await clearDraft();
    return json({ utkast: await describeDraft() });
  }

  return json({ fel: 'Okänd åtgärd.' }, 400);
}

export default async (req) => {
  const stop = guard(req, TITLE);
  if (stop) return stop;
  const url = new URL(req.url);

  if (url.pathname.startsWith('/admin/redigera/api')) {
    if (req.method === 'GET') {
      try {
        return json({ utkast: await describeDraft() });
      } catch (err) {
        return json({ fel: `Kunde inte läsa utkastet: ${err.message}` }, 502);
      }
    }
    if (req.method !== 'POST') return json({ fel: 'Metoden stöds inte' }, 405);
    const from = req.headers.get('origin');
    if (from && from !== url.origin) return json({ fel: 'Fel ursprung' }, 403);
    return api(req);
  }

  if (url.pathname.startsWith('/admin/redigera/bild')) {
    const upload = (await loadDraft()).uploads[url.searchParams.get('id') ?? ''];
    if (!upload) return new Response('Finns inte', { status: 404 });
    return new Response(Buffer.from(upload.base64, 'base64'), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600' } });
  }

  if (req.method !== 'GET') return respond('Metoden stöds inte', 405);
  const ready = process.env.ANTHROPIC_API_KEY && githubConfigured();
  return respond(page(`${TITLE} – Wilson Dance Factory`, pageBody(ready), style));
};

export const config = { path: ['/admin/redigera', '/admin/redigera/', '/admin/redigera/api', '/admin/redigera/bild'] };

// ---------------------------------------------------------------- the page

const style = `
  main{max-width:52rem}
  .box{background:#fff;border-left:4px solid #201f1f;padding:1rem 1.25rem;margin:0 0 1.5rem}
  .box.bad{border-color:#c42a20} .box.good{border-color:#1d7a3a} .box p{color:#201f1f}
  .chat{display:grid;gap:.75rem;margin:1rem 0}
  .msg{padding:.75rem 1rem;border-radius:8px;max-width:85%;white-space:pre-wrap;word-wrap:break-word}
  .msg.user{background:#201f1f;color:#fff;justify-self:end}
  .msg.claude{background:#fff;border:1px solid #e2e0e0}
  .msg.note{background:none;color:#5d5b5b;font-style:italic;padding:.25rem 0}
  .msg img{display:block;max-width:14rem;border-radius:4px;margin-bottom:.5rem}
  form.ask{display:grid;gap:.5rem;background:#fff;padding:1rem;border:1px solid #e2e0e0;border-radius:8px}
  textarea{font:inherit;width:100%;box-sizing:border-box;min-height:5rem;padding:.6rem;border:1px solid #c9c7c7;border-radius:4px;resize:vertical}
  .row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}
  button{font:inherit;font-weight:600;background:#c42a20;color:#fff;border:0;border-radius:4px;padding:.65rem 1.2rem;cursor:pointer}
  button.quiet{background:none;color:#201f1f;border:1px solid #9a9898;font-weight:500}
  button[disabled]{background:#9a9898;color:#fff;cursor:not-allowed}
  label.attach{cursor:pointer;color:#201f1f;text-decoration:underline}
  .preview{max-height:4rem;border-radius:4px;vertical-align:middle}
  h2{font-weight:500;margin:2.25rem 0 .5rem}
  .file{background:#fff;border:1px solid #e2e0e0;margin:.75rem 0;padding:.75rem 1rem}
  .file h3{font-size:.95rem;margin:0 0 .5rem} .file h3 small{font-weight:400;color:#5d5b5b}
  .diff{font:.85rem/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-word;margin:0}
  .diff .add{background:#e3f4e8;color:#14532d;display:block} .diff .del{background:#fbe4e2;color:#8a1c15;text-decoration:line-through;display:block}
  .diff .gap{color:#9a9898;display:block}
  .file img{max-width:20rem;max-height:16rem;border-radius:4px}
  .status{font-weight:600}`;

const pageBody = (ready) => `<main>
<h1>${TITLE}</h1>
<p>Skriv vad du vill ändra på hemsidan, till exempel <em>"Ändra öppettiderna på lördagar till 10–14"</em> eller <em>"Byt bilden på Disco"</em> (bifoga bilden). Claude gör ändringen i ett utkast. Du ser exakt vad som ändras här under, och inget syns på hemsidan förrän du trycker <strong>Publicera</strong>.</p>
${ready ? '' : '<div class="box bad"><p><strong>Chatten är inte aktiverad ännu.</strong> ANTHROPIC_API_KEY och GITHUB_TOKEN behöver läggas in i Netlify (se CLAUDE.md).</p></div>'}
<div class="chat" id="chat" aria-live="polite"></div>
<form class="ask" id="ask">
  <label for="text" class="visually-hidden">Vad vill du ändra?</label>
  <textarea id="text" placeholder="Vad vill du ändra?" ${ready ? '' : 'disabled'}></textarea>
  <div class="row">
    <button type="submit" id="send" ${ready ? '' : 'disabled'}>Skicka</button>
    <label class="attach">📷 Bifoga en bild<input type="file" id="file" accept="image/*" hidden></label>
    <span id="attached"></span>
    <button type="button" class="quiet" id="restart" style="margin-left:auto">Ny konversation</button>
  </div>
</form>

<h2>Ändringar som väntar på att publiceras</h2>
<div id="draft"><p>Läser in …</p></div>
<div class="row" id="actions" hidden>
  <button type="button" id="publish">Publicera</button>
  <button type="button" class="quiet" id="discard">Släng ändringarna</button>
</div>
<p class="status" id="status"></p>
</main>
<script>
${script}
</script>`;

const script = String.raw`
const API = '/admin/redigera/api';
const NAMES = {
  'src/data/site.yaml': 'Kontaktuppgifter, öppettider, sociala medier och bandet på Kontakt',
  'src/data/priser.yaml': 'Priser',
  'src/data/termin.yaml': 'Terminsrutan på Schema',
  'src/data/schema.yaml': 'Texterna på Schema',
  'src/data/bokningsvillkor.yaml': 'Bokningsvillkor',
  'src/data/butik.yaml': 'Butiken',
  'src/texter/kopvillkor.md': 'Köpvillkor',
  'src/texter/integritetspolicy.md': 'Integritetspolicy',
};
const nameOf = (p) => {
  if (NAMES[p]) return NAMES[p];
  const m = /^src\/content\/(instruktorer|dansstilar|aktuellt)\/(.+)\.md$/.exec(p);
  if (m) return ({ instruktorer: 'Instruktör', dansstilar: 'Dansstil', aktuellt: 'Nyhet' })[m[1]] + ': ' + m[2].replace(/-/g, ' ');
  const i = /^src\/assets\/images\/([^/]+)\/(.+)$/.exec(p);
  if (i) return 'Foto: ' + i[1] + '/' + i[2];
  return p;
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let messages = [];
let image = null;
let busy = false;
try { messages = JSON.parse(sessionStorage.getItem('wdf-redigera') || '[]'); } catch {}
const remember = () => { try { sessionStorage.setItem('wdf-redigera', JSON.stringify(messages)); } catch {} };

function renderChat(extra) {
  const parts = [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (m.role === 'user') {
      if (blocks.some((b) => b.type === 'tool_result')) continue;
      const img = blocks.find((b) => b.type === 'image');
      const text = blocks.filter((b) => b.type === 'text' && !b.text.startsWith('[Bifogad bild')).map((b) => b.text).join('\n');
      parts.push('<div class="msg user">' + (img ? '<img alt="Bifogad bild" src="data:image/jpeg;base64,' + img.source.data + '">' : '') + esc(text) + '</div>');
    } else {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (text) parts.push('<div class="msg claude">' + esc(text) + '</div>');
    }
  }
  if (extra) parts.push('<div class="msg note">' + esc(extra) + '</div>');
  $('chat').innerHTML = parts.join('');
}

function renderDraft(d) {
  if (!d || !d.files.length) {
    $('draft').innerHTML = '<p>Inga ändringar ännu.</p>';
    $('actions').hidden = true;
    return;
  }
  $('draft').innerHTML = d.files.map((f) => {
    let inner;
    if (f.image) inner = '<img alt="" src="/admin/redigera/bild?id=' + encodeURIComponent(f.image) + '">';
    else inner = '<pre class="diff">' + f.diff.map((l) => l.t === '+' ? '<span class="add">+ ' + esc(l.s) + '</span>' : l.t === '-' ? '<span class="del">− ' + esc(l.s) + '</span>' : l.t === '…' ? '<span class="gap">…</span>' : '<span>  ' + esc(l.s) + '</span>').join('') + '</pre>';
    return '<div class="file"><h3>' + esc(nameOf(f.path)) + ' <small>' + (f.isNew ? '(ny)' : '(ändrad)') + '</small></h3>' + inner + '</div>';
  }).join('');
  $('actions').hidden = false;
}

async function post(payload) {
  const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) throw Object.assign(new Error(data.fel || 'Något gick fel (' + res.status + ').'), { data });
  return data;
}

async function send(text) {
  busy = true;
  $('send').disabled = true;
  const shown = messages.slice();
  shown.push({ role: 'user', content: [...(image ? [{ type: 'image', source: { data: image.small } }] : []), { type: 'text', text }] });
  const before = messages;
  messages = shown;
  renderChat('Claude arbetar …');
  messages = before;
  try {
    let data = await post({ action: 'chat', messages, text, image });
    image = null;
    $('attached').textContent = '';
    $('file').value = '';
    while (!data.done) {
      messages = data.messages;
      renderChat('Claude arbetar …');
      data = await post({ action: 'continue', messages });
    }
    messages = data.messages;
    remember();
    renderChat(data.problem);
    renderDraft(data.utkast);
  } catch (err) {
    if (err.data && err.data.messages) messages = err.data.messages;
    renderChat(err.message);
  } finally {
    busy = false;
    $('send').disabled = false;
  }
}

$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (busy || (!text && !image)) return;
  $('text').value = '';
  send(text);
});
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('ask').requestSubmit(); }
});

// Photos are scaled down in the browser: up to 2000 px for the site, 1000 px for Claude to look at.
function scaled(img, max, quality) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { data: c.toDataURL('image/jpeg', quality).split(',')[1], width: c.width, height: c.height };
}
$('file').addEventListener('change', () => {
  const file = $('file').files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const full = scaled(img, 2000, 0.85);
    const small = scaled(img, 1000, 0.8);
    image = { full: full.data, small: small.data, width: full.width, height: full.height };
    $('attached').innerHTML = '<img class="preview" alt="Vald bild" src="data:image/jpeg;base64,' + small.data + '"> ' + esc(file.name);
    URL.revokeObjectURL(img.src);
  };
  img.onerror = () => { $('attached').textContent = 'Bilden kunde inte läsas. Försök med en JPG- eller PNG-bild.'; };
  img.src = URL.createObjectURL(file);
});

$('restart').addEventListener('click', () => {
  if (busy) return;
  messages = [];
  remember();
  renderChat();
});

$('discard').addEventListener('click', async () => {
  if (!confirm('Vill du slänga alla ändringar som inte är publicerade?')) return;
  try { renderDraft((await post({ action: 'discard' })).utkast); $('status').textContent = ''; } catch (err) { $('status').textContent = err.message; }
});

$('publish').addEventListener('click', async () => {
  if (busy) return;
  const first = messages.find((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'text' && !b.text.startsWith('[')));
  const summary = first ? first.content.filter((b) => b.type === 'text' && !b.text.startsWith('[')).map((b) => b.text).join(' ') : '';
  $('publish').disabled = true;
  $('status').textContent = 'Publicerar …';
  try {
    const { commit } = await post({ action: 'publish', summary });
    renderDraft(null);
    messages = [];
    remember();
    renderChat('Publicerat. Hemsidan uppdateras om cirka två minuter.');
    waitForSite(commit);
  } catch (err) {
    $('status').textContent = err.message;
  } finally {
    $('publish').disabled = false;
  }
});

// After Publicera: check /version.json until the site is built from the new commit.
async function waitForSite(commit) {
  const started = Date.now();
  $('status').textContent = 'Hemsidan byggs om … (cirka två minuter)';
  while (Date.now() - started < 8 * 60_000) {
    await new Promise((r) => setTimeout(r, 15_000));
    try {
      const v = await (await fetch('/version.json', { cache: 'no-store' })).json();
      if (v.commit === commit) { $('status').textContent = '✓ Klart! Ändringarna syns nu på hemsidan.'; return; }
    } catch {}
  }
  $('status').textContent = 'Hemsidan har inte uppdaterats ännu, så bygget kan ha misslyckats. Hör av dig till Jon.';
}

renderChat();
fetch(API, { cache: 'no-store' }).then((r) => r.json()).then((d) => d.utkast ? renderDraft(d.utkast) : ($('draft').innerHTML = '<p>' + esc(d.fel || '') + '</p>')).catch(() => {});
`;
