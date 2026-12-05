import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { BRUTAL_PACKS, applyPlan, findTarget, planBrutal } from '../scripts/sync-brutal.mjs';
import { ROOT, runNode, tempDir, writeTree } from './helpers.mjs';

const SCRIPT = path.join(ROOT, 'scripts', 'sync-brutal.mjs');
const SKILL = 'skills/brutal-code-review';

// The files a brutal-code-review checkout owns, plus a stale pack and a test written only there.
function fakeTarget(t) {
  const dir = path.join(tempDir(t), 'brutal-code-review');
  writeTree(dir, {
    [`${SKILL}/SKILL.md`]: '---\nname: brutal-code-review\n---\nhand-written\n',
    [`${SKILL}/rules/README.md`]: 'own readme\n',
    [`${SKILL}/rules/packs/old-pack/general.md`]: 'stale\n',
    'test/helpers.mjs': 'own helpers\n',
    'test/only-here.test.mjs': 'own test\n',
  });
  return dir;
}

test('a missing target says to bring the repository next to this one', (t) => {
  const missing = path.join(tempDir(t), 'nope');
  assert.throws(() => findTarget(ROOT, missing), (e) => e.code === 'NOT_FOUND' && /Bring the brutal-code-review repository here/.test(e.message));
  const r = runNode(SCRIPT, ['--target', missing, '--check']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /brutal-code-review repository not found/);
  assert.match(r.stderr, /next to this one/);
});

test('the update renames the packs, names no resource and keeps the files the target owns', (t) => {
  const dir = fakeTarget(t);
  const plan = planBrutal(ROOT, findTarget(ROOT, dir));
  assert.deepEqual(plan.leaks, []);
  assert.ok(plan.changes.some((c) => c.action === 'delete' && c.rel === `${SKILL}/rules/packs/old-pack/general.md`));
  assert.ok(plan.warnings.some((w) => w.startsWith('test/only-here.test.mjs')));
  applyPlan(plan);

  const packs = fs.readdirSync(path.join(dir, SKILL, 'rules/packs')).sort();
  assert.deepEqual(packs, Object.values(BRUTAL_PACKS).map((p) => p.name).sort());
  assert.equal(fs.readFileSync(path.join(dir, SKILL, 'SKILL.md'), 'utf8'), '---\nname: brutal-code-review\n---\nhand-written\n');
  assert.equal(fs.readFileSync(path.join(dir, SKILL, 'rules/README.md'), 'utf8'), 'own readme\n');
  assert.equal(fs.readFileSync(path.join(dir, 'test/helpers.mjs'), 'utf8'), 'own helpers\n');
  assert.ok(fs.existsSync(path.join(dir, 'test/only-here.test.mjs')));
  assert.ok(fs.existsSync(path.join(dir, 'test/collect.test.mjs')));

  const review = fs.readFileSync(path.join(dir, SKILL, 'bin/review.mjs'), 'utf8');
  assert.match(review, /`brutal-code-review: \$\{/);
  assert.doesNotMatch(review, /\r\n/, 'written with LF line endings');
  assert.match(fs.readFileSync(path.join(dir, SKILL, 'lib/render.mjs'), 'utf8'), /# Brutal Code Review — /);

  const cwd = tempDir(t); // no review.config.json here
  const rules = runNode(path.join(dir, SKILL, 'bin/review.mjs'), ['rules'], { cwd });
  assert.equal(rules.status, 0, rules.stderr);
  assert.deepEqual(rules.json.problems, []);
  assert.deepEqual(rules.json.packs.map((p) => p.name).sort(), packs);

  assert.deepEqual(planBrutal(ROOT, dir).changes, [], 'a second run changes nothing');
});
