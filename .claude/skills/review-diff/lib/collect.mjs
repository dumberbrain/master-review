import { spawnSync } from 'node:child_process';
import { CliError, EXIT } from './errors.mjs';

// Builds the diff from a local git repository in-process. The agent never redirects `git diff`
// through a shell: PowerShell 5 writes `>` as UTF-16, which is not a diff any parser reads.

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new CliError(`git is not available: ${r.error.message}`, EXIT.INPUT);
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim() };
}

const isCommit = (repo, ref) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;

// The branch a feature branch is compared with: origin's HEAD, else main, else master.
export function defaultBase(repo) {
  const head = git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head.ok && head.out.trim()) return head.out.trim();
  return ['origin/main', 'main', 'origin/master', 'master'].find((ref) => isCommit(repo, ref)) ?? null;
}

// Fixed prefixes and no external diff tools or colors, whatever the user's git config says.
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/'];

// A GitHub pull request through the GitHub CLI (`gh auth login` done by the user).
export function collectPr(repo, pr) {
  if (!/^\d+$/.test(String(pr)) && !/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(String(pr))) {
    throw new CliError(`--pr must be a pull request number or a github.com pull request URL: ${pr}`, EXIT.INPUT);
  }
  const r = spawnSync('gh', ['pr', 'diff', String(pr), '--color', 'never'], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new CliError(`the GitHub CLI (gh) is not available: ${r.error.message}. Save the diff from https://github.com/<owner>/<repo>/pull/<n>.diff instead`, EXIT.INPUT);
  if (r.status !== 0) throw new CliError(`gh pr diff ${pr} failed: ${(r.stderr ?? '').trim()}`, EXIT.INPUT);
  return { diff: r.stdout ?? '', source: `pull request ${pr}` };
}

/**
 * Returns { diff, source }.
 * - staged: only what is staged (`git diff --cached`);
 * - base: `<base>...HEAD` (what the branch adds since it left base); `auto` = default branch;
 * - neither: uncommitted changes (`git diff HEAD`); when the working tree is clean, the branch
 *   against the default branch, so "review my work" does the expected thing either way.
 */
export function collectDiff(repo, { staged = false, base } = {}) {
  if (!git(repo, ['rev-parse', '--is-inside-work-tree']).ok) throw new CliError(`not a git repository: ${repo}`, EXIT.INPUT);
  if (staged && base) throw new CliError('use either --staged or --base, not both', EXIT.INPUT);
  const hasHead = isCommit(repo, 'HEAD');
  const branch = hasHead ? git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out.trim() : '(no commits)';
  const run = (args, source) => {
    const r = git(repo, [...DIFF, ...args]);
    if (!r.ok) throw new CliError(`git ${args.join(' ')} failed: ${r.err}`, EXIT.INPUT);
    return { diff: r.out, source };
  };
  const against = (ref) => {
    if (!ref) throw new CliError('no default branch found (origin/HEAD, main, master): pass --base <ref>', EXIT.INPUT);
    if (!isCommit(repo, ref)) throw new CliError(`unknown base ref: ${ref}`, EXIT.INPUT);
    if (!hasHead) throw new CliError('the repository has no commits yet: use --staged', EXIT.INPUT);
    return run([`${ref}...HEAD`], `branch ${branch} vs ${ref}`);
  };

  if (staged || !hasHead) return run(['--cached'], hasHead ? 'staged changes' : 'staged changes (no commits yet)');
  if (base) return against(base === 'auto' ? defaultBase(repo) : base);
  const local = run(['HEAD'], `uncommitted changes on ${branch}`);
  if (local.diff.trim()) return local;
  const ref = defaultBase(repo);
  const onBase = !ref || ref === branch || ref.endsWith(`/${branch}`);
  return onBase ? local : against(ref);
}
