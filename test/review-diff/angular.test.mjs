import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ruleIndex } from '../../.claude/skills/review-diff/lib/digest.mjs';
import { validateFindings } from '../../.claude/skills/review-diff/lib/findings.mjs';
import { rulesFor } from '../../.claude/skills/review-diff/lib/languages.mjs';
import { buildMr, parseGitDiff } from '../../.claude/skills/review-diff/lib/merge-request.mjs';
import { renderReview } from '../../.claude/skills/review-diff/lib/render.mjs';
import { lintRuleSet, loadRuleSet } from '../../.claude/skills/review-diff/lib/rules.mjs';
import { detectFromDiff, detectFromProject, parseSince, resolveStack, sinceAllows } from '../../.claude/skills/review-diff/lib/stack.mjs';
import { triageFile } from '../../.claude/skills/review-diff/lib/triage.mjs';
import { DIFF_SKILL, lines, runNode, tempDir, writeTree } from '../helpers.mjs';

const CLI = path.join(DIFF_SKILL, 'bin', 'review.mjs');
const rules = loadRuleSet();
const NG = 'angular/angular.md';

function fileDiff(name, ...body) {
  return lines(`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`, ...body);
}
const angularTs = fileDiff('src/app/user.component.ts', '@@ -1 +1,3 @@', " import { Component } from '@angular/core';", '+@Component({ selector: "app-user" })', '+export class UserComponent {}');
const plainTs = fileDiff('src/util.ts', '@@ -1 +1,2 @@', ' export const a = 1;', '+export const b = 2;');

// --- which files get Angular rules -------------------------------------------------------------

test('angular rules apply to .ts and .html only when the stack has angular', () => {
  assert.ok(!rulesFor('src/a.ts', rules).ruleFiles.includes(NG));
  assert.ok(!rulesFor('src/a.html', rules).ruleFiles.includes(NG));
  const stack = { angular: { version: 17 } };
  assert.ok(rulesFor('src/a.ts', rules, { stack }).ruleFiles.includes(NG));
  assert.ok(rulesFor('src/a.component.html', rules, { stack }).ruleFiles.includes(NG));
  assert.ok(!rulesFor('src/a.js', rules, { stack }).ruleFiles.includes(NG));
  assert.equal(rulesFor('src/a.ts', rules, { stack }).language, 'typescript', 'the primary language stays typescript');
});

// --- detection -------------------------------------------------------------------------------

test('detectFromDiff: Angular imports, decorators, templates and package.json; plain TypeScript is not Angular', () => {
  assert.deepEqual(detectFromDiff(parseGitDiff(plainTs)), {});
  assert.deepEqual(detectFromDiff(parseGitDiff(angularTs)), { angular: { version: null } });
  const tpl = fileDiff('src/app/list.html', '@@ -1 +1,2 @@', ' <ul>', '+@for (u of users(); track u.id) { <li>{{ u.name }}</li> }');
  assert.deepEqual(detectFromDiff(parseGitDiff(tpl)), { angular: { version: null } });
  const plainHtml = fileDiff('public/index.html', '@@ -1 +1,2 @@', ' <body>', '+<p onclick="go()">hi</p>');
  assert.deepEqual(detectFromDiff(parseGitDiff(plainHtml)), {});
  const pkg = fileDiff('package.json', '@@ -3,2 +3,2 @@', '-    "@angular/core": "^16.2.0",', '+    "@angular/core": "^17.3.0",', '     "rxjs": "~7.8.0"');
  assert.deepEqual(detectFromDiff(parseGitDiff(pkg)), { angular: { version: 17 } }, 'the new version, not the removed one');
});

test('detectFromProject: lockfile version first, else the package.json range, plus architecture', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(detectFromProject(dir), {}, 'no package.json');
  writeTree(dir, {
    'package.json': JSON.stringify({ dependencies: { '@angular/core': '^15.2.0' }, devDependencies: { jest: '^29.0.0' } }),
    'src/main.ts': "bootstrapApplication(AppComponent, { providers: [provideZonelessChangeDetection()] });\n",
  });
  assert.deepEqual(detectFromProject(dir), { angular: { version: 15, standalone: true, zoneless: true, testRunner: 'jest' } });
  writeTree(dir, {
    'package-lock.json': JSON.stringify({ packages: { 'node_modules/@angular/core': { version: '17.3.1', license: 'MIT' } } }, null, 2),
    'src/main.ts': 'platformBrowserDynamic().bootstrapModule(AppModule);\n',
  });
  const s = detectFromProject(dir).angular;
  assert.equal(s.version, 17, 'the installed version wins over the range');
  assert.equal(s.standalone, false);
  assert.equal(s.zoneless, null);

  const other = tempDir(t);
  writeTree(other, { 'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }) });
  assert.deepEqual(detectFromProject(other), {});
});

test('resolveStack: the config switches a framework off, on, or pins its version', () => {
  const detected = { angular: { version: 17, standalone: true } };
  assert.deepEqual(resolveStack(detected, {}), detected);
  assert.deepEqual(resolveStack(detected, { angular: false }), {});
  assert.deepEqual(resolveStack({}, { angular: true }), { angular: { version: null } });
  assert.deepEqual(resolveStack(detected, { angular: '15' }), { angular: { version: 15, standalone: true } });
});

test('since: parsed as framework + major; unknown versions do not exclude a rule', () => {
  assert.deepEqual(parseSince('angular 17'), { framework: 'angular', version: 17 });
  assert.deepEqual(parseSince('angular 17.1'), { framework: 'angular', version: 17 });
  assert.equal(parseSince('17'), null);
  assert.equal(sinceAllows('angular 17', { angular: { version: 15 } }), false);
  assert.equal(sinceAllows('angular 17', { angular: { version: 17 } }), true);
  assert.equal(sinceAllows('angular 17', { angular: { version: null } }), true);
  assert.equal(sinceAllows(undefined, {}), true);
});

// --- index, validate, render -----------------------------------------------------------------

test('ruleIndex leaves out rules for newer versions, marks them when the version is unknown, and shows not-a-finding', () => {
  const old = ruleIndex(rules, [NG], { stack: { angular: { version: 15 } } }).text;
  assert.match(old, /^Stack: angular 15\./m);
  assert.doesNotMatch(old, /NG-023|NG-024/);
  assert.match(old, /^- NG-001 major · Subscription never torn down — .+ — not: a single `HttpClient` call/m);
  const unknown = ruleIndex(rules, [NG], { stack: { angular: { version: null } } }).text;
  assert.match(unknown, /^- NG-023 suggestion · Mixed input, output and query styles in one component \(angular ≥17\) — /m);
  const current = ruleIndex(rules, [NG], { stack: { angular: { version: 18 } } }).text;
  assert.match(current, /^- NG-023 suggestion · Mixed input, output and query styles in one component — /m);
});

test('validate rejects a rule the project version does not have, and checks verify', () => {
  const stack = { angular: { version: 15 } };
  const mr = buildMr({ platform: 'github', files: parseGitDiff(angularTs) }, rules, { stack });
  assert.deepEqual(mr.stack, stack);
  const base = { path: 'src/app/user.component.ts', line: 2, title: 't', body: 'b' };
  const r = validateFindings(mr, [{ ...base, ruleId: 'NG-023' }, { ...base, ruleId: 'NG-001', verify: '' }, { ...base, ruleId: 'NG-001', verify: 'server check' }], rules);
  assert.deepEqual(r.invalid.map((x) => x.error), [
    'rule NG-023 needs angular >= 17; the project is angular 15',
    'verify must be a non-empty string: what to check before posting',
  ]);
  assert.equal(r.report.findings.length, 1);
});

test('render shows the stack, the verification list and "No actionable findings."', () => {
  const mr = buildMr({ platform: 'github', title: 'T', url: 'file:x.diff', files: parseGitDiff(angularTs) }, rules, { stack: { angular: { version: 17 } } });
  const { report } = validateFindings(mr, [{ path: 'src/app/user.component.ts', line: 2, ruleId: 'NG-020', title: 'Client-only role gate', body: 'b', verify: 'does the API check the admin role?' }], rules);
  const md = renderReview(report);
  assert.match(md, /^\| Stack \| angular 17 \|$/m);
  assert.match(md, /> \*\*Verify before posting\*\* — does the API check the admin role\?/);
  assert.match(md, /## Requires verification\n\n.+\n\n- #1 NG-020 `src\/app\/user\.component\.ts:2` — does the API check the admin role\?/);
  const empty = renderReview(validateFindings(mr, [], rules).report);
  assert.match(empty, /No actionable findings\./);
  assert.doesNotMatch(empty, /Requires verification/);
});

test('lint reports a malformed since field', (t) => {
  const dir = tempDir(t);
  writeTree(dir, {
    'r/angular.md': '---\nlanguage: angular\nprefix: ACME\n---\n\n### ACME-001 — X\n\n- **severity**: minor\n- **status**: active\n- **since**: seventeen\n- **look-for**: a\n- **why**: b\n- **fix**: c\n',
    'review.config.json': JSON.stringify({ packs: { acme: { dir: 'r' } } }),
  });
  const rs = loadRuleSet({ projectConfig: path.join(dir, 'review.config.json') });
  assert.ok(lintRuleSet(rs).some((p) => /ACME-001: since must be/.test(p.message)));
});

test('the frameworks key of review.config.json is validated', (t) => {
  const dir = tempDir(t);
  const cfg = (v) => {
    fs.writeFileSync(path.join(dir, 'review.config.json'), JSON.stringify({ frameworks: v }));
    return path.join(dir, 'review.config.json');
  };
  assert.deepEqual(loadRuleSet({ projectConfig: cfg({ angular: 17 }) }).frameworks, { angular: 17 });
  assert.throws(() => loadRuleSet({ projectConfig: cfg({ vue: true }) }), /unknown framework/);
  assert.throws(() => loadRuleSet({ projectConfig: cfg({ angular: 'latest' }) }), /true, false or a major version/);
});

// --- triage ----------------------------------------------------------------------------------

test('triage: sanitizer bypass is html risk, subscriptions are reactivity, removed safeguards are flagged', () => {
  assert.ok(triageFile('a.ts', '@@ -1 +1 @@\n-a\n+this.h = this.s.bypassSecurityTrustHtml(x);').risk.includes('html'));
  assert.ok(triageFile('a.ts', '@@ -1 +1 @@\n-a\n+this.q.valueChanges.subscribe(() => run());').risk.includes('reactivity'));
  const removed = triageFile('a.ts', "@@ -1,2 +1,2 @@\n-  email: ['', [Validators.required]],\n+  email: [''],\n   name: ['']");
  assert.ok(removed.risk.includes('removed-guard'));
  const moved = triageFile('a.ts', "@@ -1,2 +1,2 @@\n-  if (!user) return;\n   const a = 1;\n+  if (!user) return;");
  assert.ok(!moved.risk.includes('removed-guard'), 'a safeguard that comes back in the same file is not removed');
});

// --- CLI -------------------------------------------------------------------------------------

test('parse: Angular diffs get the angular rules and a stack; --project reads the version; the config can switch it off', (t) => {
  const dir = tempDir(t);
  const p = (n) => path.join(dir, n);
  fs.writeFileSync(p('ng.diff'), angularTs);
  fs.writeFileSync(p('plain.diff'), plainTs);

  const plain = runNode(CLI, ['parse', p('plain.diff'), '--out', p('a/mr.json')], { cwd: dir });
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.json.stack, undefined);
  assert.doesNotMatch(fs.readFileSync(p('a/rules.md'), 'utf8'), /NG-001/);
  assert.deepEqual(plain.json.size, { reviewable: 1, addedLines: 1, large: false });

  const ng = runNode(CLI, ['parse', p('ng.diff'), '--out', p('b/mr.json')], { cwd: dir });
  assert.equal(ng.status, 0, ng.stderr);
  assert.deepEqual(ng.json.stack, { angular: { version: null } });
  assert.match(fs.readFileSync(p('b/patches/01.md'), 'utf8'), /rules: general, typescript, angular/);
  assert.match(fs.readFileSync(p('b/rules.md'), 'utf8'), /^- NG-023 .+\(angular ≥17\)/m);

  writeTree(dir, { 'proj/package.json': JSON.stringify({ dependencies: { '@angular/core': '~16.1.0' } }) });
  const withProject = runNode(CLI, ['parse', p('ng.diff'), '--out', p('c/mr.json'), '--project', p('proj')], { cwd: dir });
  assert.equal(withProject.status, 0, withProject.stderr);
  assert.equal(withProject.json.stack.angular.version, 16);
  assert.doesNotMatch(fs.readFileSync(p('c/rules.md'), 'utf8'), /NG-023/);
  assert.equal(runNode(CLI, ['parse', p('ng.diff'), '--out', p('d/mr.json'), '--project', p('nope')], { cwd: dir }).status, 1);

  fs.writeFileSync(p('review.config.json'), JSON.stringify({ frameworks: { angular: false } }));
  const off = runNode(CLI, ['parse', p('ng.diff'), '--out', p('e/mr.json')], { cwd: dir });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(off.json.stack, undefined);
  assert.doesNotMatch(fs.readFileSync(p('e/rules.md'), 'utf8'), /NG-/);
});
