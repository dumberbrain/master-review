#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CliError, EXIT } from '../lib/errors.mjs';
import { checkRepo, loadRepoRules, nextIds, repoIndex, repoRoot } from '../lib/maintain.mjs';
import { fetchSources } from '../lib/sources.mjs';

const USAGE = `usage: learn.mjs <command> [args]

  fetch <url> [<url>...] [--out <dir>]   download skills / guideline pages as text
        (default --out .learn-review/sources; skills.sh, github.com and any http(s) page)
  rules [--pack <name>] [--out <file>]   index of every rule in this repository + next free ids
        (default --out .learn-review/rules.md)
  check                                  lint rule packs and their registration (config,
                                         export PACKS, docs pack table and rule counts)

--repo <dir>: the master-review repository (default: found from the current directory).
GITHUB_TOKEN (optional) raises the GitHub API rate limit.

exit codes: 0 ok, 1 invalid input or problems found by check`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help') flags.help = true;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i];
    else positional.push(a);
  }
  return { positional, flags };
}

function print(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

const commands = {
  async fetch({ positional, flags }) {
    if (!positional.length) throw new CliError(`missing <url>\n\n${USAGE}`, EXIT.INPUT);
    const out = flags.out ?? '.learn-review/sources';
    const results = await fetchSources(positional, out);
    print({
      out: out.replace(/\\/g, '/'),
      sources: results.map(({ url, status, reason, slug, dir, repo, ref, sha, license, skillDir, files, skippedFiles, notes }) => ({
        url, status, reason, slug, dir, repo, ref, sha, license, skillDir,
        files: files?.map((f) => f.path), bytes: files?.reduce((n, f) => n + f.bytes, 0), skippedFiles, notes,
      })),
    });
    if (results.every((r) => r.status === 'invalid')) process.exitCode = EXIT.INPUT;
  },

  rules({ flags }) {
    const root = repoRoot(flags.repo);
    const ruleSet = loadRepoRules(root);
    const { text, rules } = repoIndex(ruleSet, { pack: flags.pack });
    const out = flags.out ?? '.learn-review/rules.md';
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, text);
    print({
      index: out.replace(/\\/g, '/'),
      rules,
      packs: Object.values(ruleSet.packs).map((p) => ({ name: p.name, enabled: p.enabled, files: ruleSet.files.filter((f) => f.pack === p.name).map((f) => f.id) })),
      languages: Object.keys(ruleSet.languages),
      nextIds: nextIds(ruleSet),
    });
  },

  check({ flags }) {
    const r = checkRepo(repoRoot(flags.repo));
    print(r);
    if (r.problems.length) process.exitCode = EXIT.INPUT;
  },
};

async function main(argv) {
  const { positional, flags } = parseArgs(argv);
  const [cmd, ...rest] = positional;
  if (!cmd || flags.help || !commands[cmd]) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = cmd && !commands[cmd] ? EXIT.INPUT : EXIT.OK;
    return;
  }
  await commands[cmd]({ positional: rest, flags });
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`improve-review-skills: ${e instanceof CliError ? e.message : e?.message ?? e}\n`);
  process.exitCode = e instanceof CliError ? e.exitCode : EXIT.INPUT;
});
