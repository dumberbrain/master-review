# Development

How this repository is organized and how to change it safely. The same rules are in
[AGENTS.md](../AGENTS.md) for AI agents working on the repository.

## Layout

```
.claude/skills/              ← SOURCE OF TRUTH (edit here)
  review-diff/
    SKILL.md                 steps the agent follows
    bin/review.mjs           helper CLI: parse, rule, lines, validate, render, rules
    lib/                     diff parsing, triage, rule index and patch batches (digest), framework
                             detection (stack), findings validation, rendering, rules, languages
    rules/config.json        languages, built-in packs, skip globs (shared with review-repo and review-change)
    rules/packs/<pack>/      rule files, one folder per resource (shared)
  review-change/
    SKILL.md
    bin/review.mjs           ← copied from review-diff
    bin/context.mjs          helper CLI: project context for a parsed diff (own)
    lib/project.mjs          structure, context files, tests, head/base checkout (own)
    lib/*, rules/*           ← copied from review-diff
  review-repo/
    SKILL.md
    bin/review-repo.mjs      helper CLI: scan, validate, render, rules
    lib/scan.mjs             inventory and signals
    lib/repo-findings.mjs    findings validation
    lib/repo-render.mjs      report rendering
    lib/{digest,errors,languages,rules,stack}.mjs   ← copied from review-diff
    rules/packs/repo/        REPO-* rules, the "repo" pack (own)
    rules/*                  ← copied from review-diff
  improve-review-skills/     maintainer skill, this repository only (INTERNAL in sync-skills.mjs)
    bin/learn.mjs            helper CLI: fetch, rules, check
    lib/sources.mjs          download skills / pages as text (never scripts)
    lib/maintain.mjs         repository rule index, next ids, pack registration check
    lib/{digest,errors,rules,stack}.mjs   ← copied from review-diff
.agents/skills/              ← generated mirror (Codex, Copilot, Gemini CLI, Cursor)
.junie/skills/               ← generated mirror (Junie)
.claude-plugin/marketplace.json  ← Claude Code marketplace (lists plugins/master-review)
plugins/master-review/       ← Claude Code plugin: .claude-plugin/plugin.json + skills/ (generated mirror)
scripts/
  sync-skills.mjs            regenerates mirrors and shared copies; --check reports drift
  install-skills.mjs         installs skills into another repository or ~/
test/                        node:test suites
docs/                        documentation
AGENTS.md, CLAUDE.md         instructions for agents working on this repository
```

## Single source of truth

The skills exist in several places, because every agent reads its own folder and every skill
folder must be self-contained. Only one place is edited:

| Change | Edit | Then |
|-|-|-|
| A skill's steps, helper or own files | `.claude/skills/<skill>/` | `npm run sync` |
| Shared rules, rule config or shared libs | `.claude/skills/review-diff/` | `npm run sync` |
| REPO rules | `.claude/skills/review-repo/rules/packs/repo/repo.md` | `npm run sync` |

`sync` copies shared paths without deleting files that exist only in the target. When you
delete or rename a shared rule file, also delete the old copy under `review-repo/rules/` and
`review-change/rules/` by hand. The mirrors are cleaned up automatically.

`npm run sync` does two things:

- it copies the shared paths listed in `SHARED` in `scripts/sync-skills.mjs` from
  `review-diff` to `review-repo` and `review-change`;
- it mirrors every `.claude/skills/<skill>/` exactly into `.agents/skills/`,
  `.junie/skills/` and `plugins/master-review/skills/`.

`npm test` includes `sync --check` and fails when anything is out of date, so a forgotten sync
cannot be committed unnoticed.

## Tests

```bash
npm test        # Node.js >= 22 for the test runner; the skills themselves need >= 18
```

| Suite | Covers |
|-|-|
| `test/review-diff/*` | diff parsing (including quoted non-ASCII paths), globs, findings validation, rendering, CLI end-to-end |
| `test/review-change/*` | project context: head/base/differs/missing checkout, structure, context files, matching tests, CLI errors |
| `test/review-repo/*` | scanner (inventory, signals, secret redaction, scope), findings validation, report, CLI end-to-end, reviewing another folder with `--root` |
| `test/rules.test.mjs` | lints all built-in packs; project config (`review.config.json`): packs on/off, own packs, overrides, errors |
| `test/skills.test.mjs` | `SKILL.md` portability (name, description, `$ARGUMENTS` note, imports) |
| `test/sync.test.mjs` | sync behaviour and that the repository is in sync |
| `test/install.test.mjs` | install script |

Fixtures that look like secrets are built at runtime (`['AKIA', '…'].join('')`), so no
secret-like string is committed.

## Changing a skill

1. Edit under `.claude/skills/<skill>/`.
2. If you change the helper's input or output (CLI flags, JSON fields, exit codes), update
   `SKILL.md` in the same change. The agent only knows what `SKILL.md` tells it.
3. Add or adjust tests.
4. `npm run sync`, then `npm test`.
5. Try it for real: run the skill in an agent on a small diff or repository and read the
   report.

## Adding a new skill

1. Create `.claude/skills/<name>/SKILL.md` following
   [the portability rules](agents.md#rules-for-portable-skills), plus `bin/` and `lib/` as
   needed.
2. If it needs shared files from `review-diff`, add an entry to `SHARED` in
   `scripts/sync-skills.mjs`.
3. Add tests under `test/<name>/`. `test/skills.test.mjs` picks up the new `SKILL.md`
   automatically.
4. `npm run sync`, `npm test`, and document it in `docs/` and the README.

## Releasing to other repositories

There is no package. Teams install with `scripts/install-skills.mjs` (see
[agents.md](agents.md#installing)) and re-run it to update. Mention rule changes in the commit
message, because they change review results.

## Public copy (`scripts/export-public.mjs`)
`npm run export -- --out <folder> --repo-url <public clone url> [--force]` writes a shareable copy outside this repository: the clone url (and folder) in the docs become the public one, packs get topic names (`owasp` → `security`, … see `PACKS` in `scripts/export-public.mjs`), pack titles/urls, `sources` lines and source names in rule headings and docs are removed, and the copy gets its own empty git history. It fails when anything still names a resource (fix `DOC_EDITS` in scripts/export-public.mjs) or when `npm test` fails in the copy. Lines mentioning export-public are dropped from the copy.

## Commit conventions

[Conventional Commits](https://www.conventionalcommits.org/): `feat(review-repo): …`,
`fix(review-diff): …`, `docs: …`, `test: …`, `chore: …`. Do not commit review outputs
(`review.md`, `repo-review*.md`, `.review-comment/`, `.review-change/`, `.review-repo/`); they are
in `.gitignore`.
