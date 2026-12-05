#!/usr/bin/env node
// Builds a shareable copy of this repository in another folder: the rule packs get neutral,
// topic-based names, and every reference to the resources the rules were written from (pack
// titles and urls, `sources` lines, rule file headings, docs) is removed. This repository
// stays the single source; re-run the export after every change.
//
// The copy starts with its own, empty git history (`git init`, nothing committed), so old
// commits of this repository never reach it. Nothing is pushed.
//
// usage: node scripts/export-public.mjs --out <folder> --repo-url <url> [--force] [--skip-tests]
//   --out         target folder, outside this repository
//   --repo-url    clone url of the public repository; replaces this repository's `origin` url
//                 (and the folder name after `git clone`) in the copy
//   --force       the target folder is not empty: replace everything in it except `.git/`
//   --skip-tests  do not run `npm test` in the copy
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKILLS = '.claude/skills';
const PACKS_DIR = /^(\.claude\/skills\/[^/]+\/rules\/packs\/)([^/]+)\//;

// Built-in pack -> public name, title, and the short name used in rule file headings.
// A built-in pack missing here makes the export fail, so a new pack cannot slip through.
export const PACKS = {
  'refactoring-guru': { name: 'design', title: 'Design: code smells, refactorings, design patterns, anti-patterns', heading: 'Design' },
  owasp: { name: 'security', title: 'Security: access control, injection, secrets, unsafe input', heading: 'Security' },
  'dotnet-practices': { name: 'dotnet', title: '.NET practices: C# idioms and code smells', heading: '.NET practices' },
  'go-review-comments': { name: 'go-style', title: 'Go style: idiomatic Go', heading: 'Go style' },
  'patterns-dev': { name: 'js-patterns', title: 'JavaScript and React patterns', heading: 'JavaScript patterns' },
  'bulletproof-react': { name: 'react-architecture', title: 'React architecture: structure, state, security', heading: 'React architecture' },
  'react-docs': { name: 'react-effects', title: 'React effects: state and effects without useEffect misuse', heading: 'React effects' },
  angular: { name: 'angular', title: 'Angular: reactivity, change detection, HTTP, security, templates (Angular projects only)', heading: 'Angular' },
};

// Tracked files that never go into the copy: this script and its test (they name the
// resources), the generated mirrors (re-created by `npm run sync` in the copy) and local
// work data.
const EXCLUDE = [/^scripts\/export-public\.mjs$/, /^test\/export-public\.test\.mjs$/,
  // The brutal-code-review sync names the resources too, and that repository is separate.
  /^scripts\/sync-brutal\.mjs$/, /^test\/sync-brutal\.test\.mjs$/,/^\.agents\//, /^\.junie\//, /^plugins\/[^/]+\/skills\//, /^diff\.txt$/,
  // The maintainer skill and its tests: it learns from named third-party sources.
  /^\.claude\/skills\/improve-review-skills\//, /^test\/improve-review-skills\//];

// Lines that document the export itself (and the brutal-code-review sync) are dropped from the copy.
const EXPORT_LINE = /export-public|npm run export|sync-brutal|npm run brutal/;
// Doc lines about the maintainer skill, which the copy does not contain. Markdown only: code
// (sync's INTERNAL list) keeps naming it, harmlessly.
const MAINTAINER_DOC_LINE = /improve-review-skills|\.learn-review/;

// Prose that names the resources. Each `find` must still be in the file (when the file is
// exported), otherwise the export fails and this table needs updating.
const DOC_EDITS = {
  'README.md': [
    {
      find: 'one per resource: Refactoring.Guru, OWASP,\n.NET practices, Go Code Review Comments, patterns.dev, Bulletproof React, the React docs, the\nAngular docs, and repository-level rules',
      replace: 'one per topic: design, security,\n.NET practices, Go style, JavaScript patterns, React architecture, React effects, the\nAngular rules, and repository-level rules',
    },
  ],
  'docs/rules.md': [
    {
      find: 'one pack per resource the rules come from (Refactoring.Guru,\nOWASP, patterns.dev, your team\'s own guidelines, …)',
      replace: 'one pack per topic (design, security,\nJavaScript patterns, your team\'s own guidelines, …)',
    },
    {
      find: /A rule belongs to the pack of the \*\*first\*\* source[\s\S]*?sit in `refactoring-guru`\.\n/,
      replace:
        'Rule ids did not change when the packs were introduced, so `GEN-*` rules are spread over\n`refactoring-guru` (GEN-001…012) and `owasp` (GEN-013…021). Some security rules (GEN-009,\nGEN-010, JS-007, JS-009) sit in `refactoring-guru`.\n',
    },
  ],
  'docs/overview.md': [],
};

export const LEAKS = [
  /owasp/i, /refactoring[ .-]?guru/i, /source ?making/i, /patterns[.-]dev/i, /bulletproof/i, /gallivan/i,
  /mcp ?market/i, /code ?review ?comments/i, /go\.dev/i, /react\.dev/i, /react-docs/i, /dotnet-practices/i,
  /go-review-comments/i, /alan2207/i, /\bcwe\b/i, /you might not need/i, /martinfowler/i, /12factor/i,
  /follow the source links/i, /angular\.dev/i, /yogndrr/i, /creativecoders/i,
];
// Checked only in rule files: the docs describe `sources` as an optional field for a team's own packs.
const RULE_FILE_LEAKS = [/\*\*sources\*\*:/, /https?:\/\//];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isText = (rel) => !/\.(jpe?g|png|gif|ico|webp|pdf)$/i.test(rel);

function trackedFiles(root) {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr}`);
  return r.stdout.split('\0').filter(Boolean);
}

// This repository's `origin` url, or null when there is none.
export function originUrl(root) {
  const r = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

// "https://host/owner/name.git" -> { url, name: "name" }; the url form git accepts for clone.
export function parseRepoUrl(url) {
  const m = typeof url === 'string' && url.trim().match(/^(?:https?:\/\/|git@)[^\s]+?[/:]([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  if (!m) throw new Error(`--repo-url must be a git clone url like https://github.com/<owner>/<repo>.git: ${url}`);
  return { url: url.trim(), name: m[1] };
}

// Replaces the private clone url with the public one, and the folder `git clone` creates.
function replaceRepoUrl(text, from, to) {
  if (!from || !to) return text;
  const privateUrls = [from, from.replace(/\.git$/, ''), `${from.replace(/\.git$/, '')}.git`];
  let out = text;
  for (const u of [...new Set(privateUrls)].sort((a, b) => b.length - a.length)) out = out.split(u).join(to.url);
  const fromName = parseRepoUrl(from).name;
  if (fromName !== to.name) out = out.replace(new RegExp(`(?<![\\w.-])${escape(fromName)}/(scripts|\\.claude)/`, 'g'), `${to.name}/$1/`);
  return out;
}

function builtInPacks(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, SKILLS, 'review-diff/rules/config.json'), 'utf8'));
  return config.packs;
}

export function renamePath(rel) {
  return rel.replace(PACKS_DIR, (all, prefix, pack) => `${prefix}${PACKS[pack]?.name ?? pack}/`);
}

function transformRuleFile(text, pack) {
  let out = text.replace(/^- \*\*sources\*\*:.*\r?\n/gm, '');
  out = out.replace(/ ?Written in this project's own words; follow the source links for the full background\./g, '');
  const info = PACKS[pack];
  if (info) out = out.replace(/^# .+?: (.+ rules)$/m, `# ${info.heading}: $1`);
  return out;
}

function transformText(rel, text, configPacks, repo) {
  const crlf = text.includes('\r\n');
  const lf = crlf ? text.replace(/\r\n/g, '\n') : text;
  const result = replaceRepoUrl(transformLf(rel, lf, configPacks), repo.from, repo.to);
  return crlf ? result.replace(/\n/g, '\r\n') : result;
}

function transformLf(rel, text, configPacks) {
  let out = text;
  for (const edit of DOC_EDITS[rel] ?? []) {
    const found = typeof edit.find === 'string' ? out.includes(edit.find) : edit.find.test(out);
    if (!found) throw new Error(`${rel}: expected text not found, update DOC_EDITS in scripts/export-public.mjs:\n${edit.find}`);
    out = out.replace(edit.find, edit.replace);
  }
  const m = rel.match(PACKS_DIR);
  if (m && rel.endsWith('.md')) out = transformRuleFile(out, m[2]);

  // Pack titles and urls, in config files and in examples in the docs.
  for (const [pack, def] of Object.entries(configPacks)) {
    if (def.url) out = out.replace(new RegExp(`"url": ${escape(JSON.stringify(def.url))},\\s*`, 'g'), '');
    if (def.title) out = out.split(`"title": ${JSON.stringify(def.title)}`).join(`"title": ${JSON.stringify(PACKS[pack].title)}`);
  }
  // Rows of the pack table in docs/rules.md: | `pack` | resource | files | rules |
  out = out.replace(/^\| `([a-z0-9-]+)` \| [^|\n]+ \|/gm, (row, pack) => (PACKS[pack] ? `| \`${pack}\` | ${PACKS[pack].title} |` : row));
  // Pack names everywhere else (tests, docs, SKILL.md).
  const names = Object.keys(PACKS).map(escape).join('|');
  out = out.replace(new RegExp(`(?<![\\w.-])(${names})(?![\\w-])`, 'g'), (_, pack) => PACKS[pack].name);

  if (rel === 'package.json') {
    const pkg = JSON.parse(out);
    for (const [k, v] of Object.entries(pkg.scripts ?? {})) if (EXPORT_LINE.test(v)) delete pkg.scripts[k];
    out = `${JSON.stringify(pkg, null, 2)}\n`;
  } else {
    const md = rel.endsWith('.md');
    out = out.split('\n').filter((line) => !EXPORT_LINE.test(line) && !(md && MAINTAINER_DOC_LINE.test(line))).join('\n');
  }
  return out;
}

// Lines in the copy that still name a resource, as "file:line: text".
export function findLeaks(dir, { privateUrl = null } = {}) {
  const leaks = [];
  // The private repository's owner/name, e.g. "github.com/owner/name".
  const extra = privateUrl ? [new RegExp(escape(privateUrl.replace(/^\w+:\/\/|^git@/, '').replace(/\.git$/, '').replace(':', '/')).replace('/', '[/:]'), 'i')] : [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (p !== '.git' && p !== 'node_modules') walk(p);
      } else if (e.isFile() && isText(p)) {
        const patterns = [...LEAKS, ...extra, ...(/\/rules\/packs\/[^/]+\/[^/]+\.md$/.test(p) ? RULE_FILE_LEAKS : [])];
        fs.readFileSync(path.join(dir, p), 'utf8').split('\n').forEach((line, i) => {
          if (patterns.some((re) => re.test(line))) leaks.push(`${p}:${i + 1}: ${line.trim()}`);
        });
      }
    }
  };
  walk('');
  return leaks;
}

function prepareOut(root, out, force) {
  const rel = path.relative(root, out);
  if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error(`--out must be outside this repository: ${out}`);
  if (!fs.existsSync(out)) return fs.mkdirSync(out, { recursive: true });
  const entries = fs.readdirSync(out).filter((e) => e !== '.git');
  if (entries.length && !force) throw new Error(`${out} is not empty; pass --force to replace its contents (.git/ is kept)`);
  for (const e of entries) fs.rmSync(path.join(out, e), { recursive: true, force: true });
}

/** Writes the public copy of `root` into `out`. Returns { files, leaks }. */
export function exportPublic(root, out, { force = false, repoUrl = null, privateUrl = originUrl(root) } = {}) {
  const configPacks = builtInPacks(root);
  if (privateUrl && !repoUrl) throw new Error(`pass --repo-url <public clone url>: the docs clone ${privateUrl}`);
  const repo = { from: privateUrl, to: repoUrl ? parseRepoUrl(repoUrl) : null };
  const unknown = Object.keys(configPacks).filter((p) => !PACKS[p]);
  if (unknown.length) throw new Error(`no public name for pack(s) ${unknown.join(', ')}: add them to PACKS in scripts/export-public.mjs`);

  prepareOut(root, out, force);
  const files = trackedFiles(root).filter((rel) => !EXCLUDE.some((re) => re.test(rel)) && fs.existsSync(path.join(root, rel)));
  for (const rel of files) {
    const target = path.join(out, renamePath(rel));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (isText(rel)) fs.writeFileSync(target, transformText(rel, fs.readFileSync(path.join(root, rel), 'utf8'), configPacks, repo));
    else fs.copyFileSync(path.join(root, rel), target);
  }

  const sync = spawnSync(process.execPath, [path.join(out, 'scripts', 'sync-skills.mjs')], { cwd: out, encoding: 'utf8' });
  if (sync.status !== 0) throw new Error(`sync in the copy failed:\n${sync.stdout}${sync.stderr}`);
  return { files: files.length, leaks: findLeaks(out, { privateUrl: repo.from }) };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  if (!value('--out')) {
    process.stderr.write('usage: node scripts/export-public.mjs --out <folder> --repo-url <url> [--force] [--skip-tests]\n');
    process.exit(1);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const out = path.resolve(value('--out'));
  try {
    const { files, leaks } = exportPublic(root, out, { force: args.includes('--force'), repoUrl: value('--repo-url') ?? null });
    if (leaks.length) throw new Error(`the copy still names a resource:\n${leaks.join('\n')}`);
    if (!args.includes('--skip-tests')) {
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const t = spawnSync(npm, ['test'], { cwd: out, encoding: 'utf8', shell: process.platform === 'win32' });
      if (t.status !== 0) throw new Error(`npm test failed in the copy:\n${t.stdout}${t.stderr}`);
    }
    if (!fs.existsSync(path.join(out, '.git'))) spawnSync('git', ['init', '-q'], { cwd: out });
    process.stdout.write(`${JSON.stringify({ out, files, tests: !args.includes('--skip-tests') })}\n`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
