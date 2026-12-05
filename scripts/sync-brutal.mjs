#!/usr/bin/env node
// Updates the brutal-code-review repository (a separate, public repository that ships one skill
// built from review-change) from this repository. Keep the two repositories side by side:
//
//   <parent>/master-review/          this repository (the single source)
//   <parent>/brutal-code-review/     the target
//
// What is copied (review-change is review-diff plus project context, so it holds every helper):
//   .claude/skills/review-change/{bin,lib}      -> skills/brutal-code-review/{bin,lib}        (exact)
//   .claude/skills/review-change/rules/config.json, rules/packs/
//                                                -> skills/brutal-code-review/rules/...         (exact)
//   test/review-diff/*.test.mjs, test/review-change/*.test.mjs -> test/*.test.mjs
//
// On the way the rule packs get brutal-code-review's names (BRUTAL_PACKS), rule files lose their
// `sources` lines and links, and the skill names of this repository are replaced, so the target
// never names the resources the rules were written from (its test/no-sources.test.mjs checks it).
// Files the target owns are never touched: SKILL.md, rules/README.md, README, docs, CI,
// test/helpers.mjs, test/rules.test.mjs, test/no-sources.test.mjs.
//
// After writing, runs `npm test` in the target and prints its `git status`. Never commits or pushes.
//
// usage: node scripts/sync-brutal.mjs [--target <dir>] [--check] [--force] [--skip-tests]
//   --target      the brutal-code-review folder (default: ../brutal-code-review next to this repo)
//   --check       report what would change, write nothing (exit 1 when out of date)
//   --force       overwrite even when the target has uncommitted changes in the synced paths
//   --skip-tests  do not run `npm test` in the target
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LEAKS } from './export-public.mjs';

export const TARGET_NAME = 'brutal-code-review';
const SRC_SKILL = '.claude/skills/review-change';
const DST_SKILL = `skills/${TARGET_NAME}`;
// Skill paths mirrored exactly: files in the target that the source no longer has are deleted.
const SKILL_PATHS = ['bin', 'lib', 'rules/config.json', 'rules/packs'];
const TEST_DIRS = ['test/review-diff', 'test/review-change'];
// Tests the target owns (they differ on purpose); a source test with one of these names is an error.
const TARGET_TESTS = ['helpers.mjs', 'rules.test.mjs', 'no-sources.test.mjs'];
// Upstream SKILL.md files: brutal-code-review's SKILL.md is written by hand, so a change in these
// is reported for a manual update.
const WATCHED = ['.claude/skills/review-change/SKILL.md', '.claude/skills/review-diff/SKILL.md'];
// Local state (git-ignored): hashes of WATCHED at the last sync.
const STATE = '.brutal-sync.json';

// Built-in pack -> brutal-code-review's name, config title and rule file heading. A pack missing
// here stops the sync, so a new pack cannot slip through under its source name.
export const BRUTAL_PACKS = {
  'refactoring-guru': { name: 'core', title: 'Core: code smells, refactorings, design patterns, anti-patterns', heading: 'Core' },
  owasp: { name: 'guard', title: 'Guard: access control, injection, secrets, unsafe input', heading: 'Guard' },
  'dotnet-practices': { name: 'csharp', title: 'C#: idioms and code smells', heading: 'C#' },
  'go-review-comments': { name: 'golang', title: 'Go: idiomatic Go', heading: 'Go' },
  'patterns-dev': { name: 'js-core', title: 'JS core: JavaScript and TypeScript practices', heading: 'JS core' },
  'bulletproof-react': { name: 'react-core', title: 'React core: structure, state, security', heading: 'React core' },
  'react-docs': { name: 'react-state', title: 'React state: state and effects without useEffect misuse', heading: 'React state' },
  angular: { name: 'angular', title: 'Angular: reactivity, change detection, HTTP, security, templates (Angular projects only)', heading: 'Angular' },
};

// Exact edits in the skill code. Each `find` must still be there, otherwise the sync fails and
// this table needs updating (better than shipping "review-diff:" in an error message).
const SKILL_EDITS = {
  'bin/review.mjs': [{ find: '`review-diff: ${', replace: `\`${TARGET_NAME}: \${` }],
  'bin/context.mjs': [{ find: '`review-change: ${', replace: `\`${TARGET_NAME}: \${` }],
  'lib/render.mjs': [{ find: '`# Code Review — ${', replace: '`# Brutal Code Review — ${' }],
  'lib/project.mjs': [{ find: "'.review-repo', '.review-comment', '.review-change',", replace: "'.brutal-review'," }],
};

// Names of this repository that must not reach the target.
const OWN_NAMES = [/review-(diff|change|repo|comment)/i, /master-review/i, /dumberbrain/i, /improve-review/i, /learn-review/i];
const RULE_FILE_LEAKS = [/\*\*sources\*\*:/, /https?:\/\//];
const RULE_FILE = /^skills\/[^/]+\/rules\/packs\/[^/]+\/[^/]+\.md$/;

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isText = (rel) => !/\.(jpe?g|png|gif|ico|webp|pdf)$/i.test(rel);
const toPosix = (p) => p.split(path.sep).join('/');

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  if (fs.statSync(dir).isFile()) return [''];
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  walk('');
  return out.sort();
}

const joinRel = (base, rel) => (rel ? `${base}/${rel}` : base);

/** Resolves the target folder; throws a readable error when it is not a brutal-code-review checkout. */
export function findTarget(root, target) {
  const dir = path.resolve(target ?? path.join(root, '..', TARGET_NAME));
  if (!fs.existsSync(path.join(dir, DST_SKILL, 'SKILL.md'))) {
    const err = new Error(
      [
        `${TARGET_NAME} repository not found: ${dir}`,
        '',
        `Bring the ${TARGET_NAME} repository here, next to this one:`,
        `  ${path.join(path.dirname(root), TARGET_NAME)}`,
        `(e.g. git clone <its url> "${path.join(path.dirname(root), TARGET_NAME)}"), or pass --target <folder>.`,
      ].join('\n'),
    );
    err.code = 'NOT_FOUND';
    throw err;
  }
  return dir;
}

function renamePack(rel) {
  return rel.replace(/^rules\/packs\/([^/]+)\//, (all, pack) => `rules/packs/${BRUTAL_PACKS[pack]?.name ?? pack}/`);
}

function renamePackNames(text) {
  const names = Object.keys(BRUTAL_PACKS).map(escape).join('|');
  return text.replace(new RegExp(`(?<![\\w.-])(${names})(?![\\w-])`, 'g'), (_, pack) => BRUTAL_PACKS[pack].name);
}

function transformRuleFile(text, pack) {
  let out = text.replace(/^- \*\*sources\*\*:.*\n/gm, '');
  out = out.replace(/ ?Written in this project's own words; follow the source links for the full background\./g, '');
  const info = BRUTAL_PACKS[pack];
  if (info) out = out.replace(/^# .+?: (.+ rules)$/m, `# ${info.heading}: $1`);
  return out;
}

function transformConfig(text, configPacks) {
  let out = text;
  for (const [pack, def] of Object.entries(configPacks)) {
    if (def.url) out = out.replace(new RegExp(`"url": ${escape(JSON.stringify(def.url))},\\s*`, 'g'), '');
    if (def.title) out = out.split(`"title": ${JSON.stringify(def.title)}`).join(`"title": ${JSON.stringify(BRUTAL_PACKS[pack].title)}`);
  }
  return renamePackNames(out);
}

function transformSkillFile(rel, text, configPacks) {
  let out = text;
  for (const edit of SKILL_EDITS[rel] ?? []) {
    if (!out.includes(edit.find)) throw new Error(`${SRC_SKILL}/${rel}: expected text not found, update SKILL_EDITS in scripts/sync-brutal.mjs:\n${edit.find}`);
    out = out.split(edit.find).join(edit.replace);
  }
  const m = rel.match(/^rules\/packs\/([^/]+)\/[^/]+\.md$/);
  if (m) return renamePackNames(transformRuleFile(out, m[1]));
  if (rel === 'rules/config.json') return transformConfig(out, configPacks);
  return renamePackNames(out);
}

function transformTest(text) {
  let out = text
    .replace(/(['"])(?:\.\.\/)+\.claude\/skills\/review-(?:diff|change)\/lib\//g, `$1../${DST_SKILL}/lib/`)
    .replace(/(['"])\.\.\/helpers\.mjs\1/g, '$1./helpers.mjs$1')
    .replace(/\b(?:DIFF|CHANGE)_SKILL\b/g, 'SKILL')
    .replace(/\.review-(?:comment|change)\b/g, '.brutal-review')
    .split('# Code Review — ')
    .join('# Brutal Code Review — ');
  // Two helpers renamed to SKILL in one import list.
  out = out.replace(/import \{([^}]*)\} from '\.\/helpers\.mjs'/g, (all, names) => {
    const unique = [...new Set(names.split(',').map((n) => n.trim()).filter(Boolean))];
    return `import { ${unique.join(', ')} } from './helpers.mjs'`;
  });
  return renamePackNames(out);
}

const lf = (s) => s.replace(/\r\n/g, '\n');

function sha(file) {
  return fs.existsSync(file) ? crypto.createHash('sha256').update(lf(fs.readFileSync(file, 'utf8'))).digest('hex') : null;
}

/** Lines of the planned files that still name a resource or this repository, as "file:line: text". */
export function findLeaks(files) {
  const leaks = [];
  for (const [rel, content] of files) {
    if (typeof content !== 'string') continue;
    const patterns = [...LEAKS, ...OWN_NAMES, ...(RULE_FILE.test(rel) ? RULE_FILE_LEAKS : [])];
    content.split('\n').forEach((line, i) => {
      if (patterns.some((re) => re.test(line))) leaks.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  return leaks;
}

/**
 * Plans the update. Returns { target, changes, leaks, warnings, watched } where changes are
 * { action: 'create'|'update'|'delete', rel, content? } relative to the target.
 */
export function planBrutal(root, target) {
  const config = JSON.parse(fs.readFileSync(path.join(root, SRC_SKILL, 'rules/config.json'), 'utf8'));
  const unknown = Object.keys(config.packs).filter((p) => !BRUTAL_PACKS[p]);
  if (unknown.length) throw new Error(`no ${TARGET_NAME} name for pack(s) ${unknown.join(', ')}: add them to BRUTAL_PACKS in scripts/sync-brutal.mjs`);

  const want = new Map(); // target rel -> content (string, or Buffer for binary files)
  const managed = []; // target folders/files mirrored exactly
  for (const p of SKILL_PATHS) {
    managed.push(joinRel(DST_SKILL, renamePack(`${p}/`).replace(/\/$/, '')));
    for (const f of listFiles(path.join(root, SRC_SKILL, p))) {
      const rel = joinRel(p, f);
      const src = path.join(root, SRC_SKILL, rel);
      const dst = `${DST_SKILL}/${renamePack(rel)}`;
      want.set(dst, isText(rel) ? transformSkillFile(rel, lf(fs.readFileSync(src, 'utf8')), config.packs) : fs.readFileSync(src));
    }
  }
  for (const dir of TEST_DIRS) {
    for (const f of listFiles(path.join(root, dir))) {
      if (f.includes('/') || !f.endsWith('.test.mjs')) continue;
      const dst = `test/${f}`;
      if (TARGET_TESTS.includes(f)) throw new Error(`${dir}/${f}: the target owns test/${f}; rename the source test`);
      if (want.has(dst)) throw new Error(`two source tests map to ${dst}`);
      want.set(dst, transformTest(lf(fs.readFileSync(path.join(root, dir, f), 'utf8'))));
    }
  }

  const changes = [];
  for (const [rel, content] of want) {
    const abs = path.join(target, rel);
    if (!fs.existsSync(abs)) changes.push({ action: 'create', rel, content });
    else {
      const cur = fs.readFileSync(abs);
      const same = typeof content === 'string' ? lf(cur.toString('utf8')) === content : cur.equals(content);
      if (!same) changes.push({ action: 'update', rel, content });
    }
  }
  for (const m of managed) {
    for (const f of listFiles(path.join(target, m))) {
      const rel = joinRel(m, f);
      if (!want.has(rel)) changes.push({ action: 'delete', rel });
    }
  }

  const warnings = [];
  const ownTests = new Set([...want.keys(), ...TARGET_TESTS.map((t) => `test/${t}`)]);
  for (const f of listFiles(path.join(target, 'test'))) {
    if (!ownTests.has(`test/${f}`)) warnings.push(`test/${f} is not in this repository (deleted upstream, or written only in the target): kept`);
  }
  const statePath = path.join(root, STATE);
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;
  const watched = Object.fromEntries(WATCHED.map((p) => [p, sha(path.join(root, p))]));
  if (!state) warnings.push(`first sync from this checkout: compare ${WATCHED.join(' and ')} with ${DST_SKILL}/SKILL.md by hand once`);
  else {
    for (const p of WATCHED) {
      if (state.watched?.[p] !== watched[p]) warnings.push(`${p} changed since the last sync: update ${DST_SKILL}/SKILL.md by hand if the change matters there`);
    }
  }
  return { target, changes, leaks: findLeaks(want), warnings, watched };
}

/** Paths among `rels` with uncommitted changes in the target's git working tree. */
function dirtyPaths(target, rels) {
  const r = spawnSync('git', ['status', '--porcelain', '-z', '--', ...rels], { cwd: target, encoding: 'utf8' });
  if (r.status !== 0) return [];
  return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(3));
}

export function applyPlan({ target, changes }) {
  for (const c of changes) {
    const abs = path.join(target, c.rel);
    if (c.action === 'delete') {
      fs.rmSync(abs);
      // Remove folders the delete left empty (a renamed or removed pack).
      let dir = path.dirname(abs);
      while (dir.startsWith(path.join(target, DST_SKILL)) && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        dir = path.dirname(dir);
      }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, c.content);
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const check = args.includes('--check');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const log = (s = '') => process.stdout.write(`${s}\n`);
  try {
    const target = findTarget(root, value('--target'));
    const plan = planBrutal(root, target);
    if (plan.leaks.length) throw new Error(`the update would name a resource or this repository in ${TARGET_NAME}; nothing written:\n${plan.leaks.join('\n')}`);

    log(`${TARGET_NAME}: ${target}`);
    for (const c of plan.changes) log(`${check ? 'out of date' : c.action}: ${c.rel}`);
    if (!plan.changes.length) log('already up to date');
    for (const w of plan.warnings) log(`note: ${w}`);
    if (check) {
      if (plan.changes.length) process.exitCode = 1;
      return;
    }

    const dirty = dirtyPaths(target, [...new Set(plan.changes.map((c) => c.rel))]);
    if (dirty.length && !args.includes('--force')) {
      throw new Error(`${TARGET_NAME} has uncommitted changes in files this update overwrites; commit or stash them, or pass --force:\n${dirty.join('\n')}`);
    }
    applyPlan(plan);
    fs.writeFileSync(path.join(root, STATE), `${JSON.stringify({ target: toPosix(target), syncedAt: new Date().toISOString(), watched: plan.watched }, null, 2)}\n`);

    if (!args.includes('--skip-tests')) {
      log('\nnpm test in the target...');
      const t = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], { cwd: target, encoding: 'utf8', shell: process.platform === 'win32' });
      const summary = `${t.stdout}${t.stderr}`.split('\n').filter((l) => /^ℹ (tests|pass|fail)\b|^# (tests|pass|fail)\b|✖/.test(l));
      log(summary.join('\n'));
      if (t.status !== 0) {
        log(`${t.stdout}${t.stderr}`);
        process.exitCode = 1;
        log(`\nnpm test FAILED in ${TARGET_NAME}: the files are written; fix and re-run, or revert them with git there.`);
      }
    }
    const st = spawnSync('git', ['status', '--short'], { cwd: target, encoding: 'utf8' });
    log(`\ngit status (${TARGET_NAME}, nothing committed):\n${st.stdout.trimEnd() || '(clean)'}`);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
