import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Every template file starts with the template version header documented in the templates
 * README: `// feature-tracking template: <path> v<version>`, where `<path>` is the file's path
 * inside the templates folder and `<version>` is a positive integer.
 */
const TEMPLATES = fileURLToPath(new URL('../templates/', import.meta.url));
const HEADER_RE = /^\/\/ feature-tracking template: (\S+) v([1-9]\d*)$/;

function templateFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return templateFiles(path);
    return name === 'README.md' ? [] : [path];
  });
}

describe('template version headers', () => {
  const files = templateFiles(TEMPLATES);

  it('finds the template files', () => {
    assert.ok(files.length > 0);
  });

  for (const file of files) {
    const path = relative(TEMPLATES, file).split('\\').join('/');
    it(`${path} starts with a header naming itself`, () => {
      const firstLine = readFileSync(file, 'utf8').split(/\r?\n/, 1)[0];
      const match = HEADER_RE.exec(firstLine);
      assert.ok(match, `first line is not a template header: ${firstLine}`);
      assert.equal(match[1], path);
    });
  }
});
