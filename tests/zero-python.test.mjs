import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function walk(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === '.git' || entry === 'node_modules' || entry === 'dist') continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, found);
    else if (entry.endsWith('.py') || entry.endsWith('.pyc')) {
      found.push(path.relative(REPO_ROOT, full));
    }
  }
  return found;
}

test('Repository contains 100% zero .py and .pyc files', () => {
  const pythonFiles = walk(REPO_ROOT);
  assert.deepEqual(pythonFiles, [], `Found forbidden Python files:\n${pythonFiles.join('\n')}`);
});
