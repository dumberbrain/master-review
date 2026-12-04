import fs from 'node:fs';
import path from 'node:path';
import { ruleIndex } from './digest.mjs';
import { CliError, EXIT } from './errors.mjs';
import { lintRuleSet, loadRuleSet } from './rules.mjs';

// Works on the master-review repository itself: its single source of rule packs lives in
// .claude/skills/review-diff/rules, the repo-only pack in review-repo.
export const RULES_REL = '.claude/skills/review-diff/rules';
export const REPO_PACK_REL = '.claude/skills/review-repo/rules/packs/repo';
const EXPORT_REL = 'scripts/export-public.mjs';
const DOCS_REL = 'docs/rules.md';

export function repoRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, RULES_REL, 'config.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new CliError(`not inside the master-review repository (no ${RULES_REL}/config.json above ${start})`, EXIT.INPUT);
    dir = up;
  }
}

export function loadRepoRules(root) {
  return loadRuleSet({
    rulesDir: path.join(root, RULES_REL),
    extraPacks: { repo: { title: 'Repository-level rules', dir: path.join(root, REPO_PACK_REL) } },
  });
}

// Next free id per prefix, e.g. { GEN: 'GEN-022', NG: 'NG-025' }. Ids are never reused.
export function nextIds(ruleSet) {
  const max = {};
  for (const id of ruleSet.byId.keys()) {
    const m = /^(.+)-(\d+)$/.exec(id);
    if (m) max[m[1]] = Math.max(max[m[1]] ?? 0, Number(m[2]));
  }
  return Object.fromEntries(Object.entries(max).sort().map(([p, n]) => [p, `${p}-${String(n + 1).padStart(3, '0')}`]));
}

// The existing rules as a compact index (every pack, enabled or not), for de-duplication.
export function repoIndex(ruleSet, { pack } = {}) {
  const ids = ruleSet.files.filter((f) => !pack || f.pack === pack).map((f) => f.id);
  if (pack && !ids.length) throw new CliError(`no pack "${pack}" (packs: ${Object.keys(ruleSet.packs).join(', ')})`, EXIT.INPUT);
  const note = 'Every rule of this repository. Before proposing a rule, check it is not already here; extend an existing rule instead of duplicating it.';
  return ruleIndex({ ...ruleSet, byId: new Map([...ruleSet.byId].map(([k, v]) => [k, { ...v, status: 'active' }])) }, ids, { note });
}

/**
 * Problems that would break `npm test` or the export after a pack change: rule-file lint, a
 * pack folder that config.json does not register, a pack missing from the export's PACKS
 * table or from the docs pack table, and a wrong rule count in that table.
 */
export function checkRepo(root) {
  const ruleSet = loadRepoRules(root);
  const problems = lintRuleSet(ruleSet).map((p) => ({ file: path.relative(root, p.path).replace(/\\/g, '/'), line: p.line, message: p.message }));
  const config = JSON.parse(fs.readFileSync(path.join(root, RULES_REL, 'config.json'), 'utf8'));
  const packsDir = path.join(root, RULES_REL, 'packs');
  for (const name of fs.readdirSync(packsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
    if (!config.packs?.[name]) problems.push({ file: `${RULES_REL}/config.json`, message: `pack folder "${name}" is not registered in "packs"` });
  }
  const exportText = fs.existsSync(path.join(root, EXPORT_REL)) ? fs.readFileSync(path.join(root, EXPORT_REL), 'utf8') : null;
  const docs = fs.existsSync(path.join(root, DOCS_REL)) ? fs.readFileSync(path.join(root, DOCS_REL), 'utf8') : '';
  for (const name of Object.keys(config.packs ?? {})) {
    const key = name.includes('-') ? `'${name}'` : `(?:'${name}'|${name})`;
    if (exportText && !new RegExp(`^\\s*${key}\\s*:\\s*\\{\\s*name:`, 'm').test(exportText)) {
      problems.push({ file: EXPORT_REL, message: `pack "${name}" has no public name in PACKS (the export fails without it)` });
    }
    const row = new RegExp(`^\\| \`${name}\`[^|]*\\|.*\\| (\\d+) \\|\\s*$`, 'm').exec(docs);
    if (!row) problems.push({ file: DOCS_REL, message: `pack "${name}" has no row in the pack table` });
    else {
      const count = [...ruleSet.byId.values()].filter((r) => r.pack === name).length;
      if (Number(row[1]) !== count) problems.push({ file: DOCS_REL, message: `pack "${name}": the table says ${row[1]} rules, the pack has ${count}` });
    }
  }
  return { problems, packs: Object.keys(ruleSet.packs), rules: ruleSet.byId.size, nextIds: nextIds(ruleSet) };
}
