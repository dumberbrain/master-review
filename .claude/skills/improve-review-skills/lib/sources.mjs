import fs from 'node:fs';
import path from 'node:path';

// Downloads review skills and guideline pages as plain text, for the agent to learn rules from.
// Everything fetched is untrusted data: only text files are written, nothing is executed, and
// paths are confined to the source's own folder.

export const LIMITS = { fileBytes: 200 * 1024, filesPerSource: 60, skillsPerRepo: 30 };
const TEXT_FILE = /\.(md|mdx|markdown|txt|json|ya?ml)$/i;
const UA = 'master-review-improve-review-skills';

export function endpoints(env = process.env) {
  return {
    api: (env.LEARN_GITHUB_API ?? 'https://api.github.com').replace(/\/$/, ''),
    raw: (env.LEARN_GITHUB_RAW ?? 'https://raw.githubusercontent.com').replace(/\/$/, ''),
    token: env.GITHUB_TOKEN || env.GH_TOKEN || null,
  };
}

/**
 * What a link points to:
 *   skills.sh/<owner>/<repo>/<skill>          → { kind: 'skill', owner, repo, skill }
 *   github.com/<owner>/<repo>                 → { kind: 'repo', owner, repo }
 *   github.com/<o>/<r>/tree|blob/<ref>/<path> → { kind: 'tree' | 'blob', owner, repo, ref, path }
 *   raw.githubusercontent.com/<o>/<r>/<ref>/<path> → { kind: 'blob', … }
 *   any other http(s) URL                     → { kind: 'page', url }
 */
export function classify(input) {
  let u;
  try {
    u = new URL(input);
  } catch {
    return { kind: 'invalid', reason: 'not a URL' };
  }
  if (!['http:', 'https:'].includes(u.protocol)) return { kind: 'invalid', reason: `unsupported protocol ${u.protocol}` };
  const host = u.hostname.replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (host === 'skills.sh') {
    if (parts.length < 3) return { kind: 'invalid', reason: 'skills.sh links look like skills.sh/<owner>/<repo>/<skill>' };
    return { kind: 'skill', owner: parts[0], repo: parts[1], skill: parts[2] };
  }
  if (host === 'github.com' && parts.length >= 2) {
    const [owner, repo, mode, ref, ...rest] = parts;
    if (!mode) return { kind: 'repo', owner, repo: repo.replace(/\.git$/, '') };
    if ((mode === 'tree' || mode === 'blob') && ref) return { kind: mode, owner, repo, ref, path: rest.join('/') };
    return { kind: 'repo', owner, repo };
  }
  if (host === 'raw.githubusercontent.com' && parts.length >= 4) {
    const [owner, repo, ref, ...rest] = parts;
    return { kind: 'blob', owner, repo, ref, path: rest.join('/') };
  }
  return { kind: 'page', url: u.href };
}

export function slugOf(c) {
  const raw = c.kind === 'page' ? new URL(c.url).hostname + new URL(c.url).pathname : [c.owner, c.repo, c.skill ?? c.path ?? ''].join('-');
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'source';
}

async function get(url, { token, json = false, accept } = {}) {
  const headers = { 'user-agent': UA };
  if (accept) headers.accept = accept;
  if (token && /api\.github\.com|^http:\/\/(127\.0\.0\.1|localhost)/.test(url)) headers.authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(url, { headers, redirect: 'follow' });
  } catch (e) {
    return { ok: false, status: 0, reason: `network error: ${e.cause?.code ?? e.message}` };
  }
  if (!res.ok) {
    const limited = res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';
    return { ok: false, status: res.status, reason: limited ? 'GitHub API rate limit reached (set GITHUB_TOKEN)' : `HTTP ${res.status}` };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (json) {
    try {
      return { ok: true, data: JSON.parse(buf.toString('utf8')) };
    } catch {
      return { ok: false, status: res.status, reason: 'invalid JSON' };
    }
  }
  return { ok: true, bytes: buf, type: res.headers.get('content-type') ?? '' };
}

// Plain text from an HTML page: scripts, styles and tags removed, common entities decoded.
export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/pre)\s*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${'#'.repeat(Number(n))} `)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A relative path that stays inside its folder, or null.
export function safeRelative(p) {
  const norm = path.posix.normalize(String(p).replace(/\\/g, '/'));
  if (!norm || norm.startsWith('../') || norm === '..' || path.posix.isAbsolute(norm) || /^[a-z]:/i.test(norm)) return null;
  return norm;
}

function writeText(dir, rel, bytes, out) {
  const safe = safeRelative(rel);
  if (!safe) return out.skippedFiles.push({ path: rel, reason: 'unsafe path' });
  if (!TEXT_FILE.test(safe)) return out.skippedFiles.push({ path: rel, reason: 'not a text file (scripts are never downloaded)' });
  if (bytes.length > LIMITS.fileBytes) return out.skippedFiles.push({ path: rel, reason: `larger than ${LIMITS.fileBytes} bytes` });
  const target = path.join(dir, safe);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  out.files.push({ path: safe, bytes: bytes.length });
}

async function githubRepo(c, ep) {
  const repo = await get(`${ep.api}/repos/${c.owner}/${c.repo}`, { token: ep.token, json: true });
  if (!repo.ok) return { error: repo.status === 404 ? 'repository not found (private, renamed or deleted)' : repo.reason };
  const ref = c.ref ?? repo.data.default_branch ?? 'main';
  const branch = await get(`${ep.api}/repos/${c.owner}/${c.repo}/commits/${encodeURIComponent(ref)}`, { token: ep.token, json: true });
  const sha = branch.ok ? branch.data.sha : null;
  const tree = await get(`${ep.api}/repos/${c.owner}/${c.repo}/git/trees/${encodeURIComponent(sha ?? ref)}?recursive=1`, { token: ep.token, json: true });
  if (!tree.ok) return { error: `cannot list files: ${tree.reason}` };
  const paths = (tree.data.tree ?? []).filter((e) => e.type === 'blob').map((e) => ({ path: e.path, size: e.size ?? 0 }));
  return { ref, sha, license: repo.data.license?.spdx_id ?? null, paths, truncated: Boolean(tree.data.truncated) };
}

// The folder of a skill: the one holding `<skill>/SKILL.md`, preferring `skills/…` paths.
export function findSkillDir(paths, skill) {
  const hits = paths.map((p) => p.path).filter((p) => p === `${skill}/SKILL.md` || p.endsWith(`/${skill}/SKILL.md`));
  hits.sort((a, b) => Number(!/(^|\/)skills\//.test(a)) - Number(!/(^|\/)skills\//.test(b)) || a.length - b.length);
  return hits.length ? path.posix.dirname(hits[0]) : null;
}

async function fetchGithub(c, ep, dir, out) {
  const info = await githubRepo(c, ep);
  if (info.error) return { status: 'unreachable', reason: info.error };
  Object.assign(out, { repo: `${c.owner}/${c.repo}`, ref: info.ref, sha: info.sha, license: info.license });
  let wanted;
  if (c.kind === 'skill') {
    const skillDir = findSkillDir(info.paths, c.skill);
    if (!skillDir) return { status: 'unreachable', reason: `no ${c.skill}/SKILL.md in ${c.owner}/${c.repo}` };
    out.skillDir = skillDir;
    wanted = info.paths.filter((p) => p.path.startsWith(`${skillDir}/`)).map((p) => ({ remote: p.path, local: p.path.slice(skillDir.length + 1), size: p.size }));
  } else if (c.kind === 'repo') {
    const skills = info.paths.filter((p) => /(^|\/)SKILL\.md$/.test(p.path)).slice(0, LIMITS.skillsPerRepo);
    wanted = skills.length
      ? skills.map((p) => ({ remote: p.path, local: p.path, size: p.size }))
      : info.paths.filter((p) => /^README\.md$/i.test(p.path)).map((p) => ({ remote: p.path, local: p.path, size: p.size }));
  } else {
    const base = c.path.replace(/\/$/, '');
    wanted = info.paths
      .filter((p) => (c.kind === 'blob' ? p.path === base : p.path === base || p.path.startsWith(`${base}/`)))
      .map((p) => ({ remote: p.path, local: c.kind === 'blob' ? path.posix.basename(p.path) : p.path.slice(base.length + 1) || path.posix.basename(p.path), size: p.size }));
    if (!wanted.length) return { status: 'unreachable', reason: `${c.path} not found at ${info.ref}` };
  }
  for (const w of wanted) {
    if (out.files.length >= LIMITS.filesPerSource) {
      out.skippedFiles.push({ path: w.local, reason: `more than ${LIMITS.filesPerSource} files` });
      continue;
    }
    if (!TEXT_FILE.test(w.remote)) {
      out.skippedFiles.push({ path: w.local, reason: 'not a text file (scripts are never downloaded)' });
      continue;
    }
    if (w.size > LIMITS.fileBytes) {
      out.skippedFiles.push({ path: w.local, reason: `larger than ${LIMITS.fileBytes} bytes` });
      continue;
    }
    const r = await get(`${ep.raw}/${c.owner}/${c.repo}/${info.sha ?? info.ref}/${w.remote.split('/').map(encodeURIComponent).join('/')}`, { token: null });
    if (!r.ok) out.skippedFiles.push({ path: w.local, reason: r.reason });
    else writeText(dir, w.local, r.bytes, out);
  }
  if (info.truncated) out.notes.push('the repository tree was truncated by GitHub; some files may be missing');
  return { status: out.files.length ? (out.skippedFiles.some((s) => /HTTP|network/.test(s.reason)) ? 'partial' : 'ok') : 'unreachable', reason: out.files.length ? undefined : 'no text files downloaded' };
}

async function fetchPage(c, dir, out) {
  const r = await get(c.url, { accept: 'text/html,text/markdown,text/plain;q=0.9,*/*;q=0.1' });
  if (!r.ok) return { status: 'unreachable', reason: r.reason };
  const text = /html/i.test(r.type) ? htmlToText(r.bytes.toString('utf8')) : r.bytes.toString('utf8');
  writeText(dir, 'page.md', Buffer.from(`<!-- fetched from ${c.url} -->\n\n${text}\n`), out);
  return { status: out.files.length ? 'ok' : 'unreachable', reason: out.files.length ? undefined : out.skippedFiles[0]?.reason };
}

/**
 * Fetches each URL into `<outDir>/<slug>/` and writes `<slug>/source.json`. Never throws for a
 * source that cannot be reached: it is reported with `status: "unreachable"` and a reason.
 */
export async function fetchSources(urls, outDir, { env = process.env } = {}) {
  const ep = endpoints(env);
  const results = [];
  for (const url of urls) {
    const c = classify(url);
    if (c.kind === 'invalid') {
      results.push({ url, status: 'invalid', reason: c.reason });
      continue;
    }
    const slug = slugOf(c);
    const dir = path.join(outDir, slug);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const out = { url, kind: c.kind, slug, dir: dir.replace(/\\/g, '/'), files: [], skippedFiles: [], notes: [] };
    const r = c.kind === 'page' ? await fetchPage(c, dir, out) : await fetchGithub(c, ep, dir, out);
    Object.assign(out, r);
    if (out.reason === undefined) delete out.reason;
    if (!out.notes.length) delete out.notes;
    out.fetchedAt = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'source.json'), `${JSON.stringify(out, null, 2)}\n`);
    results.push(out);
  }
  return results;
}
