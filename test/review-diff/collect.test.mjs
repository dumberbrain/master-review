import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { collectDiff } from '../../.claude/skills/review-diff/lib/collect.mjs';
import { verdictOf } from '../../.claude/skills/review-diff/lib/findings.mjs';
import { DIFF_SKILL, runNode, tempDir } from '../helpers.mjs';

const CLI = path.join(DIFF_SKILL, 'bin', 'review.mjs');

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function repo(t) {
  const dir = tempDir(t);
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

test('collect: uncommitted changes by default', (t) => {
  const dir = repo(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\nif (a == "1") run();\n');
  const r = collectDiff(dir);
  assert.equal(r.source, 'uncommitted changes on main');
  assert.match(r.diff, /^diff --git a\/a\.js b\/a\.js$/m);
  assert.match(r.diff, /^\+if \(a == "1"\) run\(\);$/m);
});

test('collect: clean tree on a feature branch falls back to <default>...HEAD', (t) => {
  const dir = repo(t);
  git(dir, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(dir, 'b.js'), 'eval(x);\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'feat');
  const r = collectDiff(dir);
  assert.equal(r.source, 'branch feature vs main');
  assert.match(r.diff, /^\+\+\+ b\/b\.js$/m);
  assert.doesNotMatch(r.diff, /a\.js/);
});

test('collect: --staged and --base, and their errors', (t) => {
  const dir = repo(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 2;\n');
  assert.equal(collectDiff(dir, { staged: true }).diff, '');
  git(dir, 'add', '.');
  assert.match(collectDiff(dir, { staged: true }).diff, /^\+const a = 2;$/m);
  assert.throws(() => collectDiff(dir, { staged: true, base: 'main' }), /either --staged or --base/);
  assert.throws(() => collectDiff(dir, { base: 'nope' }), /unknown base ref: nope/);
});

test('collect CLI writes a parseable UTF-8 diff and says when there is nothing to review', (t) => {
  const dir = repo(t);
  const out = path.join(dir, '.review-comment', 'input.diff');
  const empty = runNode(CLI, ['collect', '--repo', dir, '--out', out]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /nothing to review/);

  fs.writeFileSync(path.join(dir, 'a.js'), 'const ä = "ü";\n');
  const r = runNode(CLI, ['collect', '--repo', dir, '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.files, 1);
  assert.match(fs.readFileSync(out, 'utf8'), /^\+const ä = "ü";$/m);
  const parse = runNode(CLI, ['parse', out, '--out', path.join(dir, '.review-comment', 'mr.json'), '--source', r.json.source], { cwd: dir });
  assert.equal(parse.status, 0, parse.stderr);
});

test('collect rejects a folder that is not a git repository', (t) => {
  assert.throws(() => collectDiff(tempDir(t)), /not a git repository/);
});

test('verdictOf follows the worst finding', () => {
  assert.equal(verdictOf([]).code, 'APPROVE');
  assert.equal(verdictOf([{ severity: 'suggestion' }]).code, 'APPROVE');
  assert.equal(verdictOf([{ severity: 'suggestion' }, { severity: 'minor' }]).code, 'APPROVE_WITH_FIXES');
  assert.equal(verdictOf([{ severity: 'minor' }, { severity: 'major' }]).code, 'REQUEST_CHANGES');
  assert.deepEqual(verdictOf([{ severity: 'major' }, { severity: 'blocker', general: true }]), { code: 'BLOCK', label: 'BLOCK — do not merge', worst: 'blocker' });
});
