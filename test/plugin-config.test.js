'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const readJson = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

const { constellation } = readJson('plugins/constellation/.mcp.json').mcpServers;

test('the MCP server gets the access key together with the address it belongs to', () => {
  assert.deepStrictEqual([...constellation.env_vars].sort(), ['CONSTELLATION_ACCESS_KEY', 'CONSTELLATION_API_URL']);
});

test('the MCP server does not serve the skills that the plugin already ships', () => {
  assert.deepStrictEqual(constellation.args, ['-y', '@constellationdev/mcp@latest', '--no-skills']);
});

test('the skills lock names a full commit, not a branch or tag', () => {
  assert.match(readJson('skills.lock.json').commit, /^[0-9a-f]{40}$/);
});
