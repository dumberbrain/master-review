import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_PACKS } from '../../.claude/skills/review-repo/lib/repo-findings.mjs';
import { loadRuleSet } from '../../.claude/skills/review-repo/lib/rules.mjs';
import { scanRepo } from '../../.claude/skills/review-repo/lib/scan.mjs';
import { REPO_SKILL, runNode, tempDir, writeTree } from '../helpers.mjs';

const RULES = loadRuleSet({ extraPacks: REPO_PACKS });
const NG = 'angular/angular.md';

function angularRepo(t, version = '^17.0.0') {
  const root = tempDir(t);
  writeTree(root, {
    'web/package.json': JSON.stringify({ dependencies: { '@angular/core': version } }),
    'web/src/main.ts': 'bootstrapApplication(AppComponent);\n',
    'web/src/app/app.component.ts': "import { Component } from '@angular/core';\n@Component({ selector: 'app-root', template: '' })\nexport class AppComponent {}\n",
    'tools/build.ts': 'export const x = 1;\n',
  });
  return root;
}

test('scan finds Angular in the scoped folder and gives its .ts files the angular rules', (t) => {
  const root = angularRepo(t);
  const whole = scanRepo(root, RULES, { useGit: false });
  assert.deepEqual(whole.stack, {}, 'package.json is not at the root');
  assert.ok(!whole.files.find((f) => f.path === 'web/src/app/app.component.ts').ruleFiles.includes(NG));

  const web = scanRepo(root, RULES, { useGit: false, scope: 'web' });
  assert.equal(web.stack.angular.version, 17);
  assert.equal(web.stack.angular.standalone, true);
  assert.ok(web.files.find((f) => f.path === 'web/src/app/app.component.ts').ruleFiles.includes(NG));
});

test('scan CLI writes an index without rules newer than the project version', (t) => {
  const root = angularRepo(t, '~16.2.0');
  const here = tempDir(t);
  const r = runNode(path.join(REPO_SKILL, 'bin', 'review-repo.mjs'), ['scan', '--root', root, '--path', 'web', '--no-git', '--out', '.review-repo/scan.json'], { cwd: here });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.stack.angular.version, 16);
  const index = fs.readFileSync(path.join(here, r.json.rules.index), 'utf8');
  assert.match(index, /^Stack: angular 16\./m);
  assert.match(index, /^- NG-001 /m);
  assert.doesNotMatch(index, /NG-023/);
});
