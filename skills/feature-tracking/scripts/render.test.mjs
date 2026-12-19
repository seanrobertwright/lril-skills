import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { esc, safeHref } from './lib/render.mjs';

describe('esc', () => {
  it('escapes HTML metacharacters', () => {
    assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    assert.equal(esc(null), '');
    assert.equal(esc(3), '3');
  });
});

describe('safeHref', () => {
  it('allows http, https and mailto links', () => {
    assert.equal(safeHref('https://example.com/a'), 'https://example.com/a');
    assert.equal(safeHref('http://example.com/'), 'http://example.com/');
    assert.equal(safeHref('mailto:someone@example.com'), 'mailto:someone@example.com');
  });

  it('allows relative links', () => {
    assert.equal(safeHref('#data-notes'), '#data-notes');
    assert.equal(safeHref('reports/a.html'), 'reports/a.html');
    assert.equal(safeHref('../a.html?x=1'), '../a.html?x=1');
  });

  it('refuses every other scheme and junk', () => {
    const bad = [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<b>',
      'file:///etc/passwd',
      'vbscript:x',
      '//evil.example.com/x',
      '\\\\evil\\share',
      '',
      null,
      42,
    ];
    for (const url of bad) assert.equal(safeHref(url), null, String(url));
  });
});
