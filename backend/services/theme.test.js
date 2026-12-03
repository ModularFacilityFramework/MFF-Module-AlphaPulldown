const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Core's theme (CSS variables, dark mode included) is the only source of
// colours: a hex, rgb() or hsl() colour, or a colour word, in the frontend
// would stay the same in dark mode and drift from the rest of MFF.
test('the frontend takes every colour from the theme', () => {
  const root = path.join(__dirname, '../../frontend');
  const banned = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(|:\s*(?:white|black|red|green|blue|gray|grey|orange|yellow)\b|'(?:white|black|red|green|blue|gray|grey|orange|yellow)'/;
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|css)$/.test(entry.name)) {
        fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          if (banned.test(line)) found.push(`${path.relative(root, full)}:${i + 1}`);
        });
      }
    }
  };
  walk(root);
  assert.deepStrictEqual(found, []);
});
