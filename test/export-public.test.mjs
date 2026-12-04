import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PACKS, exportPublic, originUrl, parseRepoUrl, renamePath } from '../scripts/export-public.mjs';
import { ROOT, runNode, tempDir } from './helpers.mjs';

const PUBLIC = 'https://github.com/example/review-skills.git';
// The docs clone this repository; tests must not depend on the real remote.
const PRIVATE = originUrl(ROOT) ?? 'https://github.com/someone/master-review.git';

test('renamePath gives built-in packs their public name in every skill', () => {
  assert.equal(renamePath('.claude/skills/review-diff/rules/packs/owasp/general.md'), '.claude/skills/review-diff/rules/packs/security/general.md');
  assert.equal(renamePath('.claude/skills/review-repo/rules/packs/repo/repo.md'), '.claude/skills/review-repo/rules/packs/repo/repo.md');
  assert.equal(renamePath('docs/rules.md'), 'docs/rules.md');
});

test('the public copy names no resource, keeps every rule and is in sync', (t) => {
  const out = path.join(tempDir(t), 'public');
  const { files, leaks } = exportPublic(ROOT, out, { repoUrl: PUBLIC, privateUrl: PRIVATE });
  assert.ok(files > 50);
  assert.deepEqual(leaks, []);

  const packsDir = path.join(out, '.claude/skills/review-diff/rules/packs');
  assert.deepEqual(fs.readdirSync(packsDir).sort(), Object.values(PACKS).map((p) => p.name).sort());
  assert.ok(!fs.existsSync(path.join(out, 'scripts/export-public.mjs')));
  assert.ok(!fs.existsSync(path.join(out, 'test/export-public.test.mjs')));
  assert.ok(!fs.existsSync(path.join(out, '.claude/skills/improve-review-skills')), 'the maintainer skill stays private');
  assert.ok(!fs.existsSync(path.join(out, 'test/improve-review-skills')));
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'AGENTS.md'), 'utf8'), /improve-review-skills/);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')).scripts.export);

  const config = JSON.parse(fs.readFileSync(path.join(packsDir, '..', 'config.json'), 'utf8'));
  for (const def of Object.values(config.packs)) assert.equal(def.url, undefined);

  const cwd = tempDir(t); // no review.config.json here
  const r = runNode(path.join(out, '.claude/skills/review-diff/bin/review.mjs'), ['rules'], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const original = runNode(path.join(ROOT, '.claude/skills/review-diff/bin/review.mjs'), ['rules'], { cwd });
  const count = (json) => json.packs.reduce((n, p) => n + p.activeRules + p.retiredRules, 0);
  assert.equal(count(r.json), count(original.json), 'no rule is lost');
  assert.deepEqual(r.json.problems, []);

  assert.equal(runNode(path.join(out, 'scripts/sync-skills.mjs'), ['--check']).status, 0);
});

test('the export refuses a target inside the repository or a non-empty one without --force', (t) => {
  assert.throws(() => exportPublic(ROOT, path.join(ROOT, 'public-copy'), { repoUrl: PUBLIC }), /outside this repository/);
  const out = tempDir(t);
  fs.writeFileSync(path.join(out, 'keep.txt'), 'x');
  assert.throws(() => exportPublic(ROOT, out, { repoUrl: PUBLIC }), /not empty/);
  fs.mkdirSync(path.join(out, '.git'));
  fs.writeFileSync(path.join(out, '.git', 'HEAD'), 'ref');
  exportPublic(ROOT, out, { force: true, repoUrl: PUBLIC });
  assert.ok(!fs.existsSync(path.join(out, 'keep.txt')));
  assert.equal(fs.readFileSync(path.join(out, '.git', 'HEAD'), 'utf8'), 'ref', '.git/ is kept');
});

test('the clone url and folder in the docs point to the public repository', (t) => {
  const out = path.join(tempDir(t), 'public');
  exportPublic(ROOT, out, { repoUrl: PUBLIC, privateUrl: PRIVATE });
  for (const readme of ['README.md', 'README.az.md']) {
    const text = fs.readFileSync(path.join(out, readme), 'utf8');
    assert.ok(text.includes(`git clone ${PUBLIC}`));
    assert.ok(text.includes('node review-skills/scripts/install-skills.mjs'));
    assert.ok(!text.includes(PRIVATE.replace(/\.git$/, '')));
  }
});

test('a public clone url is required when the repository has an origin, and must look like one', (t) => {
  assert.throws(() => exportPublic(ROOT, path.join(tempDir(t), 'x'), { privateUrl: PRIVATE }), /--repo-url/);
  assert.deepEqual(parseRepoUrl('git@github.com:acme/tools.git'), { url: 'git@github.com:acme/tools.git', name: 'tools' });
  assert.equal(parseRepoUrl('https://gitlab.example.com/a/b/review').name, 'review');
  assert.throws(() => parseRepoUrl('not a url'), /--repo-url must be/);
});
