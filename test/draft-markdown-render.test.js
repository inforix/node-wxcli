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
