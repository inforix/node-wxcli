'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'bin', 'node-wxcli.js');

function loadDraftRendererFromCLI() {
  const source = fs.readFileSync(cliPath, 'utf8');
  const withoutMain = source.replace(/main\(\)\.catch\(\(err\) => \{[\s\S]*?\n\}\);\n/, '');
  if (withoutMain === source) {
    throw new Error('failed to isolate renderer from bin/node-wxcli.js');
  }

  const sandbox = {
    require,
    module: { exports: {} },
    exports: {},
    __filename: cliPath,
    __dirname: path.dirname(cliPath),
    process,
    console,
    Buffer,
    setTimeout,
    clearTimeout,
    setImmediate,
    clearImmediate
  };

  vm.runInNewContext(
    `${withoutMain}\nmodule.exports = { preprocessMarkdownContent, renderMarkdownWithParity, inlineCSS };`,
    sandbox,
    { filename: cliPath }
  );

  return sandbox.module.exports;
}

test('draft markdown/css rendering stays JS-only with inline styles', () => {
  const { preprocessMarkdownContent, renderMarkdownWithParity } = loadDraftRendererFromCLI();

  const markdown = '# Article Title\n\n- item A\n\n- item B\n\n```js\nconsole.log("ok")\nconsole.log("next")\n```\n';
  const css = 'h1 { color: #222; } li { line-height: 1.8; } code { font-family: "SFMono-Regular", "Consolas"; }';

  const normalized = preprocessMarkdownContent(markdown);
  const content = renderMarkdownWithParity(normalized, css, 'Article Title');

  assert.ok(content.length > 0, 'rendered html should not be empty');
  assert.ok(!content.includes('<style>'), 'should inline css instead of prepending <style>');
  assert.ok(!/<h1\b/i.test(content), 'title heading should be removed');
  assert.ok(content.includes('line-height: 1.8;'), 'list styles should be inlined');
  assert.ok(content.includes("font-family: 'SFMono-Regular', 'Consolas';"), 'code styles should be inlined');
  assert.ok(content.includes('<br/>'), 'code block newlines should be preserved as <br/>');
});

test('inlineCSS supports descendant selectors in JS pipeline', () => {
  const { inlineCSS } = loadDraftRendererFromCLI();

  const html = '<div><p>hello</p></div>';
  const css = 'div p { color: red; }';
  const out = inlineCSS(html, css, 'screen');

  assert.ok(out.includes('color: red;'), 'descendant selector style should be inlined');
  assert.ok(!out.includes('<style>'), 'style tags should not be emitted');
});

test('inlineCSS supports sibling combinators and structural pseudo-classes', () => {
  const { inlineCSS } = loadDraftRendererFromCLI();

  const html = '<ul><li class="first">A</li><li id="middle">B</li><li>C</li></ul>';
  const css = [
    'li + li { margin-top: 8px; }',
    'li:first-child { color: red; }',
    'li:last-child { font-weight: 700; }',
    'li:nth-child(2) { text-decoration: underline; }',
    'li#middle ~ li { letter-spacing: 1px; }'
  ].join('\n');
  const out = inlineCSS(html, css, 'screen');

  assert.match(out, /<li class="first" style="[^"]*color: red;[^"]*">A<\/li>/);
  assert.match(out, /<li id="middle" style="[^"]*margin-top: 8px;[^"]*text-decoration: underline;[^"]*">B<\/li>/);
  assert.match(out, /<li style="[^"]*font-weight: 700;[^"]*letter-spacing: 1px;[^"]*margin-top: 8px;[^"]*">C<\/li>/);
});

test('inlineCSS supports attribute operators and media query filtering', () => {
  const { inlineCSS } = loadDraftRendererFromCLI();
  const html = '<a href="https://example.com/post" data-role="btn primary" lang="en-US">x</a><p>t</p>';
  const css = [
    'a[href^="https://"][href$="/post"][data-role~="primary"][lang|="en"] { color: blue; }',
    'p { color: red; }',
    '@media print { p { color: black; } }',
    '@media not screen { p { background: yellow; } }'
  ].join('\n');

  const screenOut = inlineCSS(html, css, 'screen');
  assert.match(screenOut, /<a[^>]*style="[^"]*color: blue;[^"]*">x<\/a>/);
  assert.match(screenOut, /<p style="[^"]*color: red;[^"]*">t<\/p>/);
  assert.ok(!screenOut.includes('background: yellow;'));

  const printOut = inlineCSS(html, css, 'print');
  assert.match(printOut, /<p style="[^"]*background: yellow;[^"]*color: black;[^"]*">t<\/p>/);
});

test('renderMarkdownWithParity handles gfm-like tables, blockquotes, tasks, and links', () => {
  const { renderMarkdownWithParity } = loadDraftRendererFromCLI();
  const markdown = [
    '> Quoted line',
    '',
    '| Col A | Col B |',
    '| :--- | ---: |',
    '| ~~old~~ | [link](https://example.com) |',
    '',
    '- [x] done',
    '- [ ] todo',
    '',
    'Visit https://example.com'
  ].join('\n');

  const out = renderMarkdownWithParity(markdown, '', '');

  assert.ok(out.includes('<blockquote>'), 'blockquote should be rendered');
  assert.ok(out.includes('<table>'), 'table should be rendered');
  assert.ok(out.includes('<th style="text-align: left;">Col A</th>'));
  assert.ok(out.includes('<th style="text-align: right;">Col B</th>'));
  assert.ok(out.includes('<del>old</del>'));
  assert.ok(out.includes('<input type="checkbox" disabled="" checked=""/> done'));
  assert.ok(out.includes('<input type="checkbox" disabled=""/> todo'));
  assert.ok(out.includes('<a href="https://example.com">https://example.com</a>'));
});
