import fs from 'node:fs';
import path from 'node:path';

// Framework detection, so framework rule files apply only to projects that use the framework
// and version-gated rules (`since: angular 17`) only to versions that have the API.
// A stack is { <framework>: { version: <major> | null, ...architecture signals } }.

export const FRAMEWORKS = ['angular'];

const ANGULAR_CODE = /from\s+['"]@angular\/|@(Component|Injectable|Directive|Pipe|NgModule)\(\s*\{?/;
const ANGULAR_TEMPLATE = /\*ng(If|For|Switch)\b|@(if|for|switch|defer)\s*\(|\[\(ngModel\)\]|\[routerLink\]|\[formControl(Name)?\]|\|\s*async\b/;
const CORE_SPEC = /"@angular\/core"\s*:\s*"[^"\d]*(\d+)/;

function major(spec) {
  const m = /(\d+)/.exec(String(spec ?? ''));
  return m ? Number(m[1]) : null;
}

/**
 * From the diff alone (review-diff): Angular when angular.json is touched, a package.json hunk
 * names @angular/core (its version is read from there), or a patch imports from @angular/ or
 * uses Angular decorators / template syntax. The version stays null unless a hunk shows it.
 */
export function detectFromDiff(files) {
  let found = false;
  let version = null;
  for (const f of files) {
    const p = String(f.path ?? '').replace(/\\/g, '/');
    const patch = String(f.patch ?? '');
    if (/(^|\/)angular\.json$/.test(p)) found = true;
    if (/(^|\/)package\.json$/.test(p)) {
      const m = CORE_SPEC.exec(patch.split('\n').filter((l) => !l.startsWith('-')).join('\n'));
      if (m) {
        found = true;
        version = Number(m[1]);
      }
    }
    if (/\.(ts|mts|cts)$/i.test(p) && ANGULAR_CODE.test(patch)) found = true;
    if (/\.html$/i.test(p) && ANGULAR_TEMPLATE.test(patch)) found = true;
  }
  return found ? { angular: { version } } : {};
}

function readText(file, max = 4 * 1024 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// The installed @angular/core version from whichever lockfile exists, found by a search.
function lockedAngularMajor(root) {
  const checks = [
    ['package-lock.json', /"node_modules\/@angular\/core"\s*:\s*\{[^}]*?"version"\s*:\s*"(\d+)/],
    ['package-lock.json', /"@angular\/core"\s*:\s*\{\s*"version"\s*:\s*"(\d+)/],
    ['pnpm-lock.yaml', /['"]?\/?@angular\/core[@/](\d+)\./],
    ['pnpm-lock.yaml', /'?@angular\/core'?:\s*\n\s+specifier:[^\n]*\n\s+version:\s*(\d+)/],
    ['yarn.lock', /"?@angular\/core@[^\n]*:\s*\n\s+version:?\s*"?(\d+)/],
    ['bun.lock', /"@angular\/core"\s*:\s*\[\s*"@angular\/core@(\d+)/],
  ];
  for (const [name, re] of checks) {
    const text = readText(path.join(root, name), 64 * 1024 * 1024);
    const m = text && re.exec(text);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * From the project folder (review-change, review-repo): the @angular/core version (lockfile
 * first, else the package.json range) and architecture signals read from a few known files,
 * without walking the tree.
 */
export function detectFromProject(root) {
  const pkgText = readText(path.join(root, 'package.json'));
  let pkg = null;
  try {
    pkg = pkgText ? JSON.parse(pkgText) : null;
  } catch {
    pkg = null;
  }
  const deps = { ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const angularJson = readText(path.join(root, 'angular.json'));
  if (!deps['@angular/core'] && !angularJson) return {};

  const version = lockedAngularMajor(root) ?? major(deps['@angular/core']);
  const sources = ['src/main.ts', 'src/app/app.config.ts', 'src/app/app.module.ts'].map((p) => readText(path.join(root, p)) ?? '').join('\n');
  let standalone = null;
  if (/bootstrapApplication\s*\(/.test(sources)) standalone = true;
  else if (/bootstrapModule\s*\(/.test(sources)) standalone = false;
  const zoneless = /provideZonelessChangeDetection\s*\(|provideExperimentalZonelessChangeDetection\s*\(/.test(sources)
    ? true
    : /provideZoneChangeDetection\s*\(/.test(sources)
      ? false
      : null;
  let testRunner = null;
  for (const [name, re] of [['vitest', /vitest|@angular\/build:unit-test/], ['jest', /jest/], ['karma', /karma/]]) {
    if (re.test(angularJson ?? '') || Object.keys(deps).some((d) => re.test(d))) {
      testRunner = name;
      break;
    }
  }
  return { angular: { version, standalone, zoneless, testRunner } };
}

/**
 * Applies the project config's `frameworks` on top of detection: `false` switches a framework
 * off, `true` switches it on (version unknown), a number or "17" sets the version.
 */
export function resolveStack(detected = {}, configured = {}) {
  const out = {};
  for (const fw of FRAMEWORKS) {
    const c = configured?.[fw];
    if (c === false) continue;
    if (c === true) out[fw] = { version: null, ...(detected[fw] ?? {}) };
    else if (c !== undefined) out[fw] = { ...(detected[fw] ?? {}), version: major(c) };
    else if (detected[fw]) out[fw] = { ...detected[fw] };
  }
  return out;
}

export function describeStack(stack = {}) {
  return Object.entries(stack)
    .map(([fw, s]) => (s.version ? `${fw} ${s.version}` : fw))
    .join(', ');
}

// `since: angular 17` → { framework: 'angular', version: 17 }; null when absent or malformed.
export function parseSince(value) {
  const m = /^([a-z0-9-]+)\s+(\d+)(?:\.\d+)*$/.exec(String(value ?? '').trim());
  return m ? { framework: m[1], version: Number(m[2]) } : null;
}

// Whether a rule with `since` may apply: false only when the version is known and lower.
export function sinceAllows(since, stack = {}) {
  const s = parseSince(since);
  if (!s) return true;
  const v = stack[s.framework]?.version;
  return v == null || v >= s.version;
}
