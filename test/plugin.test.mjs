import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { availableSkills } from '../scripts/install-skills.mjs';
import { ROOT } from './helpers.mjs';

// The repository is a Claude Code plugin marketplace: .claude-plugin/marketplace.json lists the
// plugin, whose skills/ folder is a mirror of .claude/skills/ kept by `npm run sync`.
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

test('marketplace.json lists every plugin with a valid local source', () => {
  const market = readJson('.claude-plugin/marketplace.json');
  assert.match(market.name, KEBAB);
  assert.ok(market.owner?.name, 'owner.name is required');
  assert.ok(Array.isArray(market.plugins) && market.plugins.length > 0);
  for (const p of market.plugins) {
    assert.match(p.name, KEBAB);
    assert.match(p.source, /^\.\//, 'relative sources start with ./');
    const manifest = readJson(path.posix.join(p.source, '.claude-plugin/plugin.json'));
    assert.equal(manifest.name, p.name, 'plugin.json name must match the marketplace entry');
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/, 'version: semver (bump it to ship an update)');
  }
});

test('the plugin ships every skill from .claude/skills', () => {
  const dir = path.join(ROOT, 'plugins/master-review/skills');
  const shipped = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual(shipped, [...availableSkills()].sort());
  for (const skill of shipped) assert.ok(fs.existsSync(path.join(dir, skill, 'SKILL.md')));
});
