#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const pkg = loadPackageJSON();
const args = process.argv.slice(2);

const NODE_CONFIG_DIR_ENV = 'NODE_WXCLI_CONFIG_DIR';
const KEYRING_BACKEND_ENV = 'WXCLI_KEYRING_BACKEND';
const BACKEND_AUTO = 'auto';
const BACKEND_KEYCHAIN = 'keychain';
const BACKEND_FILE = 'file';
const VALID_BACKENDS = new Set([BACKEND_AUTO, BACKEND_KEYCHAIN, BACKEND_FILE]);
const DEFAULT_API_BASE_URL = 'https://api.weixin.qq.com';
const TOKEN_ENDPOINT_PATH = '/cgi-bin/token';
const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
const RETRY_BASE_DELAY_MS = 500;
const MAX_RETRIES_429 = 3;
const MAX_RETRIES_5XX = 2;
const INLINE_STYLE_MAX_SPECIFICITY = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
const KNOWN_MEDIA_TYPES = ['screen', 'print'];
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
]);
const INHERITABLE_STYLE_PROPERTIES = new Set([
  'color',
  'direction',
  'font',
  'font-family',
  'font-size',
  'font-style',
  'font-stretch',
  'font-variant',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
  'text-indent',
  'text-transform',
  'visibility',
  'white-space',
  'word-spacing'
]);

let goRuntimeAvailableCache = null;

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

main().catch((err) => {
  if (err instanceof CliError) {
    process.stderr.write(`node-wxcli: ${err.message}\n`);
    process.exit(err.code);
  }
  const message = err && err.message ? err.message : String(err);
  process.stderr.write(`node-wxcli: ${message}\n`);
  process.exit(1);
});

async function main() {
  if (args.length === 0 || isHelpToken(args[0])) {
    printHelp();
    return;
  }

  if (isVersionToken(args[0])) {
    process.stdout.write(`${pkg.version || '0.0.0'}\n`);
    return;
  }

  if (args[0] === 'core') {
    runGoCore(args.slice(1));
    return;
  }

  const rootParsed = parseLeadingRootFlagsLoose(args);
  if (!rootParsed) {
    runGoCore(args);
    return;
  }

  const { flags: rootFlags, command, rest } = rootParsed;
  if (!command) {
    printHelp();
    return;
  }

  if (command === 'auth') {
    await runAuth(rest, rootFlags);
    return;
  }
  if (command === 'config') {
    runConfig(rest, rootFlags);
    return;
  }
  if (command === 'draft') {
    await runDraft(rest, rootFlags);
    return;
  }
  if (command === 'material') {
    await runMaterial(rest, rootFlags);
    return;
  }

  runGoCore(args);
}

function usage(message) {
  throw new CliError(2, message || 'invalid usage');
}

function loadPackageJSON() {
  const packagePath = path.join(rootDir, 'package.json');
  try {
    return JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  } catch {
    return {};
  }
}

function printHelp() {
  const name = pkg.name || 'node-wxcli';
  const version = pkg.version || '0.0.0';

  const nodeConfig = safePath(nodeConfigPath);
  const nodeSecrets = safePath(nodeSecretsPath);
  const lines = [
    `${name} v${version}`,
    '',
    'Node CLI for wxcli with staged command parity.',
    '',
    'Usage:',
    '  node-wxcli --help',
    '  node-wxcli --version',
    '  node-wxcli [root flags] auth <subcommand> [flags]',
    '  node-wxcli [root flags] config path',
    '  node-wxcli [root flags] draft <subcommand> [flags]',
    '  node-wxcli [root flags] material <subcommand> [flags]',
    '  node-wxcli core [wxcli args...]',
    '  node-wxcli [wxcli args...]',
    '',
    'Root Flags:',
    '  -j, --json      Output JSON',
    '  -p, --plain     Output plain key=value lines when supported',
    '  --no-input      Never prompt; fail instead',
    '  --base-url URL  Override API base URL',
    '  --color MODE    Compatibility flag',
    '  -v, --verbose   Compatibility flag',
    '',
    'Node-native parity (stage-2):',
    '  auth set/login/status/clear/keyring',
    '  config path',
    '  draft add/get/list/delete',
    '  material get/list/delete/count/upload/add-news/update-news',
    '',
    'Node-mode storage:',
    `  config:  ${nodeConfig}`,
    `  secrets: ${nodeSecrets}`,
    '',
    'Examples:',
    '  node-wxcli auth set --appid APPID --appsecret SECRET',
    '  node-wxcli auth status --json',
    '  node-wxcli config path',
    '  node-wxcli draft list --json',
    '  node-wxcli material count',
    '  node-wxcli core --help',
    '',
    'Notes:',
    '  - Commands outside the Node-native parity set are forwarded to the Go core CLI.',
    '  - Uses ./bin/wxcli when available, otherwise runs go run ./src/cmd/wxcli.',
    '  - Go toolchain is required when ./bin/wxcli is not present.',
    `  - Set ${NODE_CONFIG_DIR_ENV} to override the Node-mode storage directory.`
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printAuthHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] auth set --appid APPID --appsecret SECRET [--name NAME]',
    '  node-wxcli [root flags] auth login [--name NAME]',
    '  node-wxcli [root flags] auth status',
    '  node-wxcli [root flags] auth clear',
    '  node-wxcli [root flags] auth keyring [auto|keychain|file]',
    '',
    'Notes:',
    `  - ${KEYRING_BACKEND_ENV} overrides configured keyring backend.`,
    '  - Node mode stores credentials in a local secrets file.'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printConfigHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] config path'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printDraftHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] draft add --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '  node-wxcli [root flags] draft get MEDIA_ID',
    '  node-wxcli [root flags] draft list [flags]',
    '  node-wxcli [root flags] draft delete MEDIA_ID',
    '',
    'Subcommands:',
    '  add     Add a draft',
    '  get     Get a draft',
    '  list    List drafts',
    '  delete  Delete a draft'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printDraftAddHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] draft add --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '',
    'Flags:',
    '  --title STRING                    Article title',
    "  --content STRING                  Article content (HTML or Markdown); use '-' for stdin",
    '  --format auto|html|markdown       Content format (default: auto)',
    '  --css-path PATH                   Optional CSS file path',
    '  --author STRING                   Article author',
    '  --need-open-comment 0|1           Open comment (default: 1)',
    '  --need_open_comment 0|1           Alias of --need-open-comment',
    '  --only-fans-can-comment 0|1       Only fans can comment (default: 0)',
    '  --only_fans_can_comment 0|1       Alias of --only-fans-can-comment',
    '  --thumb-media-id STRING           Thumb media ID',
    '',
    'Notes:',
    '  - markdown + css rendering in this command is pure JavaScript (no Go helper).'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printDraftGetHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] draft get MEDIA_ID'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printDraftListHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] draft list [flags]',
    '',
    'Flags:',
    '  --offset N       Offset (default: 0)',
    '  --count N        Count 1-20 (default: 10)',
    '  --no-content N   Skip content (default: 1)'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printDraftDeleteHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] draft delete MEDIA_ID'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material get MEDIA_ID [flags]',
    '  node-wxcli [root flags] material list [flags]',
    '  node-wxcli [root flags] material delete MEDIA_ID',
    '  node-wxcli [root flags] material count',
    '  node-wxcli [root flags] material upload --file FILE [flags]',
    '  node-wxcli [root flags] material add-news --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '  node-wxcli [root flags] material update-news MEDIA_ID --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '',
    'Subcommands:',
    '  get/list/delete/count/upload/add-news/update-news'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialGetHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material get MEDIA_ID [flags]',
    '',
    'Flags:',
    "  --output PATH   Write binary material to file (use '-' for stdout)"
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialListHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material list [flags]',
    '',
    'Flags:',
    '  --type STRING    Material type: news|image|video|voice (default: news)',
    '  --offset N       Offset (default: 0)',
    '  --count N        Count 1-20 (default: 10)'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialDeleteHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material delete MEDIA_ID'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialCountHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material count'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialUploadHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material upload --file FILE [flags]',
    '',
    'Flags:',
    '  --type image|voice|video|thumb   Material type (default: image)',
    '  --file PATH                       Path to file',
    '  --title STRING                    Video title (video only)',
    '  --description STRING              Video description (video only)'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialAddNewsHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material add-news --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '',
    'Flags:',
    '  --title STRING                   Article title',
    "  --content STRING                 Article content (HTML); use '-' for stdin",
    '  --thumb-media-id STRING          Thumb media ID',
    '  --author STRING                  Article author',
    '  --digest STRING                  Article digest',
    '  --content-source-url STRING      Original article URL',
    '  --show-cover-pic 0|1             Show cover pic (default: 0)',
    '  --need-open-comment 0|1          Open comment (default: 0)',
    '  --only-fans-can-comment 0|1      Only fans can comment (default: 0)'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printMaterialUpdateNewsHelp() {
  const lines = [
    'Usage:',
    '  node-wxcli [root flags] material update-news MEDIA_ID --title TITLE --content CONTENT --thumb-media-id MEDIA_ID [flags]',
    '',
    'Flags:',
    '  --index N                        Article index (default: 0)',
    '  --title STRING                   Article title',
    "  --content STRING                 Article content (HTML); use '-' for stdin",
    '  --thumb-media-id STRING          Thumb media ID',
    '  --author STRING                  Article author',
    '  --digest STRING                  Article digest',
    '  --content-source-url STRING      Original article URL',
    '  --show-cover-pic 0|1             Show cover pic (default: 0)',
    '  --need-open-comment 0|1          Open comment (default: 0)',
    '  --only-fans-can-comment 0|1      Only fans can comment (default: 0)'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function runAuth(argv, baseFlags) {
  const leading = consumeLeadingRootFlags(argv, baseFlags);
  let commandArgs = leading.rest;
  let flags = leading.flags;

  if (commandArgs.length === 0 || isHelpToken(commandArgs[0])) {
    printAuthHelp();
    return;
  }

  const subcommand = commandArgs[0];
  const parsed = consumeInlineRootFlags(commandArgs.slice(1), flags);
  flags = parsed.flags;
  commandArgs = parsed.rest;
  validateOutputFlags(flags);

  switch (subcommand) {
    case 'set':
      runAuthSet(commandArgs, flags);
      return;
    case 'login':
      await runAuthLogin(commandArgs, flags);
      return;
    case 'status':
      runAuthStatus(commandArgs, flags);
      return;
    case 'clear':
      runAuthClear(commandArgs, flags);
      return;
    case 'keyring':
      runAuthKeyring(commandArgs, flags);
      return;
    case 'help':
      printAuthHelp();
      return;
    default:
      usage(`unknown auth subcommand: ${subcommand}`);
  }
}

function runConfig(argv, baseFlags) {
  const leading = consumeLeadingRootFlags(argv, baseFlags);
  let commandArgs = leading.rest;
  let flags = leading.flags;

  if (commandArgs.length === 0 || isHelpToken(commandArgs[0])) {
    printConfigHelp();
    return;
  }

  const subcommand = commandArgs[0];
  const parsed = consumeInlineRootFlags(commandArgs.slice(1), flags);
  flags = parsed.flags;
  commandArgs = parsed.rest;
  validateOutputFlags(flags);

  switch (subcommand) {
    case 'path':
      runConfigPath(commandArgs, flags);
      return;
    case 'help':
      printConfigHelp();
      return;
    default:
      usage(`unknown config subcommand: ${subcommand}`);
  }
}

async function runDraft(argv, baseFlags) {
  const leading = consumeLeadingRootFlags(argv, baseFlags);
  let commandArgs = leading.rest;
  let flags = leading.flags;

  if (commandArgs.length === 0 || isHelpToken(commandArgs[0])) {
    printDraftHelp();
    return;
  }

  const subcommand = commandArgs[0];
  const parsed = consumeInlineRootFlags(commandArgs.slice(1), flags);
  flags = parsed.flags;
  commandArgs = parsed.rest;
  validateOutputFlags(flags);

  switch (subcommand) {
    case 'add':
      await runDraftAdd(commandArgs, flags);
      return;
    case 'get':
      await runDraftGet(commandArgs, flags);
      return;
    case 'list':
      await runDraftList(commandArgs, flags);
      return;
    case 'delete':
      await runDraftDelete(commandArgs, flags);
      return;
    case 'help':
      printDraftHelp();
      return;
    default:
      usage(`unknown draft subcommand: ${subcommand}`);
  }
}

async function runMaterial(argv, baseFlags) {
  const leading = consumeLeadingRootFlags(argv, baseFlags);
  let commandArgs = leading.rest;
  let flags = leading.flags;

  if (commandArgs.length === 0 || isHelpToken(commandArgs[0])) {
    printMaterialHelp();
    return;
  }

  const subcommand = commandArgs[0];
  const parsed = consumeInlineRootFlags(commandArgs.slice(1), flags);
  flags = parsed.flags;
  commandArgs = parsed.rest;
  validateOutputFlags(flags);

  switch (subcommand) {
    case 'get':
      await runMaterialGet(commandArgs, flags);
      return;
    case 'list':
      await runMaterialList(commandArgs, flags);
      return;
    case 'delete':
      await runMaterialDelete(commandArgs, flags);
      return;
    case 'count':
      await runMaterialCount(commandArgs, flags);
      return;
    case 'upload':
      await runMaterialUpload(commandArgs, flags);
      return;
    case 'add-news':
      await runMaterialAddNews(commandArgs, flags);
      return;
    case 'update-news':
      await runMaterialUpdateNews(commandArgs, flags);
      return;
    case 'help':
      printMaterialHelp();
      return;
    default:
      usage(`unknown material subcommand: ${subcommand}`);
  }
}

async function runDraftAdd(argv, flags) {
  if (hasHelpToken(argv)) {
    printDraftAddHelp();
    return;
  }
  const parsed = parseDraftAddFlags(argv);
  if (!parsed.title || !parsed.content || !parsed.thumbMediaID) {
    usage('draft add requires --title, --content, and --thumb-media-id');
  }

  let content = parsed.content;
  if (content === '-') {
    content = readStdinText();
  }

  const format = normalizeDraftFormat(parsed.format, content);
  let rendered = content;
  if (format === 'markdown') {
    const normalized = preprocessMarkdownContent(content);
    const cssText = parsed.cssPath ? readTextFile(parsed.cssPath, '--css-path') : '';
    rendered = renderMarkdownWithParity(normalized, cssText, parsed.title);
  } else if (parsed.cssPath) {
    const cssText = readTextFile(parsed.cssPath, '--css-path');
    rendered = inlineCSS(rendered, cssText);
  }

  const accessToken = await getValidAccessToken(flags);
  const response = await draftPost(flags.baseURL, accessToken, '/cgi-bin/draft/add', {
    articles: [
      {
        title: parsed.title,
        author: parsed.author,
        content: rendered,
        need_open_comment: parsed.needOpenComment,
        only_fans_can_comment: parsed.onlyFansCanComment,
        thumb_media_id: parsed.thumbMediaID
      }
    ]
  });

  if (flags.json) {
    writeJSON({ media_id: response.media_id || '' });
    return;
  }
  writeOutputPair('media_id', response.media_id || '', flags);
}

async function runDraftGet(argv, flags) {
  if (hasHelpToken(argv)) {
    printDraftGetHelp();
    return;
  }
  const parsed = parseSinglePositional('draft get', argv);
  const accessToken = await getValidAccessToken(flags);
  const response = await draftPost(flags.baseURL, accessToken, '/cgi-bin/draft/get', {
    media_id: parsed.value
  });

  if (flags.json) {
    writeJSON(response);
    return;
  }

  const items = Array.isArray(response.news_item) ? response.news_item : [];
  for (const item of items) {
    writeOutputPair('title', item && typeof item.title === 'string' ? item.title : '', flags);
    writeOutputPair('author', item && typeof item.author === 'string' ? item.author : '', flags);
  }
}

async function runDraftList(argv, flags) {
  if (hasHelpToken(argv)) {
    printDraftListHelp();
    return;
  }
  const parsed = parseDraftListFlags(argv);
  if (parsed.count < 1 || parsed.count > 20) {
    usage('count must be 1-20');
  }

  const accessToken = await getValidAccessToken(flags);
  const response = await draftPost(flags.baseURL, accessToken, '/cgi-bin/draft/batchget', {
    offset: parsed.offset,
    count: parsed.count,
    no_content: parsed.noContent
  });

  if (flags.json) {
    writeJSON(response);
    return;
  }

  writeOutputPair('total_count', normalizeNumber(response.total_count), flags);
  writeOutputPair('item_count', normalizeNumber(response.item_count), flags);
  const items = Array.isArray(response.item) ? response.item : [];
  for (const item of items) {
    writeOutputPair('media_id', item && typeof item.media_id === 'string' ? item.media_id : '', flags);
  }
}

async function runDraftDelete(argv, flags) {
  if (hasHelpToken(argv)) {
    printDraftDeleteHelp();
    return;
  }
  const parsed = parseSinglePositional('draft delete', argv);
  const accessToken = await getValidAccessToken(flags);
  await draftPost(flags.baseURL, accessToken, '/cgi-bin/draft/delete', {
    media_id: parsed.value
  });

  if (flags.json) {
    writeJSON({ deleted: true });
    return;
  }
  writeOutputPair('deleted', true, flags);
}

async function runMaterialGet(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialGetHelp();
    return;
  }
  const parsed = parseMaterialGetFlags(argv);
  const accessToken = await getValidAccessToken(flags);
  const response = await materialPostRaw(flags.baseURL, accessToken, '/cgi-bin/material/get_material', {
    media_id: parsed.mediaID
  });

  const contentType = response.contentType;
  const filename = response.filename;
  const body = response.data;

  if (looksLikeJSON(body, contentType)) {
    const payload = decodeAPIJSONBuffer(body);
    if (flags.json) {
      writeJSONRawBuffer(body);
      return;
    }

    if (isRecord(payload) && Array.isArray(payload.news_item) && payload.news_item.length > 0) {
      for (const item of payload.news_item) {
        writeOutputPair('title', item && typeof item.title === 'string' ? item.title : '', flags);
        writeOutputPair('author', item && typeof item.author === 'string' ? item.author : '', flags);
        writeOutputPair('url', item && typeof item.url === 'string' ? item.url : '', flags);
      }
      return;
    }

    if (isRecord(payload) && typeof payload.down_url === 'string' && payload.down_url !== '') {
      writeOutputPair('title', typeof payload.title === 'string' ? payload.title : '', flags);
      writeOutputPair('description', typeof payload.description === 'string' ? payload.description : '', flags);
      writeOutputPair('down_url', payload.down_url, flags);
      return;
    }

    const trimmed = body.toString('utf8').trim();
    writeOutputPair('json', trimmed, flags);
    return;
  }

  if (!body || body.length === 0) {
    throw new CliError(1, 'empty material response');
  }
  if (!parsed.output) {
    throw new CliError(1, 'binary material returned; use --output to save');
  }
  if (parsed.output === '-') {
    if (flags.json || flags.plain) {
      usage('binary output is not compatible with --json/--plain');
    }
    process.stdout.write(body);
    return;
  }

  const outputPath = resolveMaterialOutput(parsed.output, filename, parsed.mediaID);
  try {
    fs.writeFileSync(outputPath, body, { mode: 0o644 });
  } catch (err) {
    throw new CliError(1, `write ${outputPath}: ${err.message}`);
  }

  if (flags.json) {
    writeJSON({
      saved: true,
      path: outputPath,
      content_type: contentType,
      size: body.length,
      filename
    });
    return;
  }

  writeOutputPair('saved', true, flags);
  writeOutputPair('path', outputPath, flags);
  if (contentType) {
    writeOutputPair('content_type', contentType, flags);
  }
  writeOutputPair('size', body.length, flags);
  if (filename) {
    writeOutputPair('filename', filename, flags);
  }
}

async function runMaterialUpload(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialUploadHelp();
    return;
  }
  const parsed = parseMaterialUploadFlags(argv);
  if (!isValidUploadMaterialType(parsed.type)) {
    usage('type must be image|voice|video|thumb');
  }
  if (parsed.type === 'video') {
    if (!parsed.title.trim()) {
      usage('title is required for video uploads');
    }
    if (!parsed.description.trim()) {
      usage('description is required for video uploads');
    }
  }

  const accessToken = await getValidAccessToken(flags);
  const query = { type: parsed.type };
  const extraFields = {};
  if (parsed.type === 'video' && (parsed.title || parsed.description)) {
    extraFields.description = JSON.stringify({
      title: parsed.title,
      introduction: parsed.description
    });
  }

  const body = await materialPostMultipart(
    flags.baseURL,
    accessToken,
    '/cgi-bin/material/add_material',
    query,
    parsed.file,
    'media',
    extraFields
  );
  const response = decodeAPIJSONBuffer(body);

  if (flags.json) {
    writeJSON(response);
    return;
  }

  writeOutputPair('media_id', response.media_id || '', flags);
  if (typeof response.url === 'string' && response.url !== '') {
    writeOutputPair('url', response.url, flags);
  }
}

async function runMaterialAddNews(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialAddNewsHelp();
    return;
  }
  const parsed = parseMaterialAddNewsFlags(argv);
  if (!parsed.title || !parsed.content || !parsed.thumbMediaID) {
    usage('material add-news requires --title, --content, and --thumb-media-id');
  }
  let content = parsed.content;
  if (content === '-') {
    content = readStdinText();
  }

  const accessToken = await getValidAccessToken(flags);
  const response = decodeAPIJSONBuffer(
    await materialPostJSONBuffer(flags.baseURL, accessToken, '/cgi-bin/material/add_news', {
      articles: [
        {
          title: parsed.title,
          thumb_media_id: parsed.thumbMediaID,
          author: parsed.author,
          digest: parsed.digest,
          show_cover_pic: parsed.showCoverPic,
          content,
          content_source_url: parsed.contentSourceURL,
          need_open_comment: parsed.needOpenComment,
          only_fans_can_comment: parsed.onlyFansCanComment
        }
      ]
    })
  );

  if (flags.json) {
    writeJSON({ media_id: response.media_id || '' });
    return;
  }
  writeOutputPair('media_id', response.media_id || '', flags);
}

async function runMaterialUpdateNews(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialUpdateNewsHelp();
    return;
  }
  const parsed = parseMaterialUpdateNewsFlags(argv);
  if (!parsed.mediaID || !parsed.title || !parsed.content || !parsed.thumbMediaID) {
    usage('material update-news requires MEDIA_ID, --title, --content, and --thumb-media-id');
  }
  if (parsed.index < 0) {
    usage('index must be >= 0');
  }
  let content = parsed.content;
  if (content === '-') {
    content = readStdinText();
  }

  const accessToken = await getValidAccessToken(flags);
  decodeAPIJSONBuffer(
    await materialPostJSONBuffer(flags.baseURL, accessToken, '/cgi-bin/material/update_news', {
      media_id: parsed.mediaID,
      index: parsed.index,
      articles: {
        title: parsed.title,
        thumb_media_id: parsed.thumbMediaID,
        author: parsed.author,
        digest: parsed.digest,
        show_cover_pic: parsed.showCoverPic,
        content,
        content_source_url: parsed.contentSourceURL,
        need_open_comment: parsed.needOpenComment,
        only_fans_can_comment: parsed.onlyFansCanComment
      }
    })
  );

  if (flags.json) {
    writeJSON({ updated: true });
    return;
  }
  writeOutputPair('updated', true, flags);
}

async function runMaterialList(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialListHelp();
    return;
  }
  const parsed = parseMaterialListFlags(argv);
  if (parsed.count < 1 || parsed.count > 20) {
    usage('count must be 1-20');
  }
  if (!isValidMaterialType(parsed.type)) {
    usage('type must be news|image|video|voice');
  }

  const accessToken = await getValidAccessToken(flags);
  const response = decodeAPIJSONBuffer(
    await materialPostJSONBuffer(flags.baseURL, accessToken, '/cgi-bin/material/batchget_material', {
      type: parsed.type,
      offset: parsed.offset,
      count: parsed.count
    })
  );

  if (flags.json) {
    writeJSON(response);
    return;
  }

  writeOutputPair('total_count', normalizeNumber(response.total_count), flags);
  writeOutputPair('item_count', normalizeNumber(response.item_count), flags);
  const items = Array.isArray(response.item) ? response.item : [];
  for (const item of items) {
    writeOutputPair('media_id', item && typeof item.media_id === 'string' ? item.media_id : '', flags);
    if (item && typeof item.name === 'string' && item.name !== '') {
      writeOutputPair('name', item.name, flags);
    }
    if (item && typeof item.url === 'string' && item.url !== '') {
      writeOutputPair('url', item.url, flags);
    }
    const newsItems = item && isRecord(item.content) && Array.isArray(item.content.news_item) ? item.content.news_item : [];
    if (newsItems.length > 0) {
      writeOutputPair('news_count', newsItems.length, flags);
      for (let i = 0; i < newsItems.length; i += 1) {
        const title = newsItems[i] && typeof newsItems[i].title === 'string' ? newsItems[i].title : '';
        if (flags.plain) {
          writeOutputPair(`news_title_${i}`, title, flags);
        } else {
          process.stdout.write(`news_title[${i}]\t${title}\n`);
        }
      }
    }
  }
}

async function runMaterialDelete(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialDeleteHelp();
    return;
  }
  const parsed = parseSinglePositional('material delete', argv);
  const accessToken = await getValidAccessToken(flags);
  decodeAPIJSONBuffer(
    await materialPostJSONBuffer(flags.baseURL, accessToken, '/cgi-bin/material/del_material', {
      media_id: parsed.value
    })
  );

  if (flags.json) {
    writeJSON({ deleted: true });
    return;
  }
  writeOutputPair('deleted', true, flags);
}

async function runMaterialCount(argv, flags) {
  if (hasHelpToken(argv)) {
    printMaterialCountHelp();
    return;
  }
  if (argv.length > 0) {
    usage('material count does not accept arguments');
  }
  const accessToken = await getValidAccessToken(flags);
  const response = decodeAPIJSONBuffer(await materialGetJSONBuffer(flags.baseURL, accessToken, '/cgi-bin/material/get_materialcount'));

  if (flags.json) {
    writeJSON(response);
    return;
  }
  writeOutputPair('voice_count', normalizeNumber(response.voice_count), flags);
  writeOutputPair('video_count', normalizeNumber(response.video_count), flags);
  writeOutputPair('image_count', normalizeNumber(response.image_count), flags);
  writeOutputPair('news_count', normalizeNumber(response.news_count), flags);
}

function runAuthSet(argv, flags) {
  if (argv.length === 1 && isHelpToken(argv[0])) {
    printAuthHelp();
    return;
  }
  const parsed = parseAuthSetFlags(argv);
  if (flags.noInput && (!parsed.appID || !parsed.appSecret)) {
    usage('--no-input requires --appid and --appsecret');
  }
  if (!parsed.appID || !parsed.appSecret) {
    usage('missing appid/appsecret');
  }
  storeCredentials({
    appID: parsed.appID,
    appSecret: parsed.appSecret,
    name: parsed.name
  });
  if (flags.json) {
    writeJSON({ stored: true });
    return;
  }
  process.stdout.write('stored\ttrue\n');
}

async function runAuthLogin(argv, flags) {
  if (argv.length === 1 && isHelpToken(argv[0])) {
    printAuthHelp();
    return;
  }
  const parsed = parseAuthLoginFlags(argv);
  if (flags.noInput) {
    usage('--no-input cannot be used with auth login');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new CliError(1, 'auth login requires an interactive terminal');
  }

  const creds = await promptForCredentials();
  if (!creds.appID || !creds.appSecret) {
    usage('missing appid/appsecret');
  }

  storeCredentials({
    appID: creds.appID,
    appSecret: creds.appSecret,
    name: parsed.name
  });
  if (flags.json) {
    writeJSON({ stored: true });
    return;
  }
  process.stdout.write('stored\ttrue\n');
}

function runAuthStatus(argv, flags) {
  if (argv.length > 0) {
    usage('auth status does not accept arguments');
  }

  const cfg = readNodeConfig();
  const secrets = readNodeSecrets();
  const backendInfo = resolveKeyringBackendInfo(cfg);

  const appID = cfg.app_id || '';
  const hasSecret = Boolean(appID && secrets.app_secrets[appID]);
  let tokenExpiry = '';
  if (appID && secrets.access_tokens[appID]) {
    const tokenInfo = secrets.access_tokens[appID];
    if (typeof tokenInfo.expires_at === 'string') {
      tokenExpiry = tokenInfo.expires_at;
    }
  }

  if (flags.json) {
    writeJSON({
      appid: appID,
      has_appsecret: hasSecret,
      access_token_expires_at: tokenExpiry,
      keyring_backend: backendInfo.value,
      keyring_backend_source: backendInfo.source
    });
    return;
  }

  if (flags.plain) {
    process.stdout.write(`appid=${appID}\n`);
    process.stdout.write(`has_appsecret=${hasSecret}\n`);
    process.stdout.write(`access_token_expires_at=${tokenExpiry}\n`);
    process.stdout.write(`keyring_backend=${backendInfo.value}\n`);
    process.stdout.write(`keyring_backend_source=${backendInfo.source}\n`);
    return;
  }

  process.stdout.write(`appid\t${appID}\n`);
  process.stdout.write(`has_appsecret\t${hasSecret}\n`);
  process.stdout.write(`access_token_expires_at\t${tokenExpiry}\n`);
  process.stdout.write(`keyring_backend\t${backendInfo.value}\n`);
  process.stdout.write(`keyring_backend_source\t${backendInfo.source}\n`);
}

function runAuthClear(argv, flags) {
  if (argv.length > 0) {
    usage('auth clear does not accept arguments');
  }

  const cfg = readNodeConfig();
  const secrets = readNodeSecrets();
  if (cfg.app_id) {
    delete secrets.app_secrets[cfg.app_id];
    delete secrets.access_tokens[cfg.app_id];
    writeNodeSecrets(secrets);
  }

  if (flags.json) {
    writeJSON({ cleared: true });
    return;
  }
  process.stdout.write('cleared\ttrue\n');
}

function runAuthKeyring(argv, flags) {
  if (argv.length === 1 && isHelpToken(argv[0])) {
    printAuthHelp();
    return;
  }

  let backend = '';
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    const backendOpt = readOptionValueStrict(argv, i, '--backend');
    if (backendOpt) {
      backend = ensureSingleBackend(backend, backendOpt.value);
      i = backendOpt.nextIndex;
      continue;
    }
    if (token.startsWith('-')) {
      usage(`unknown flag for auth keyring: ${token}`);
    }
    backend = ensureSingleBackend(backend, token);
    i += 1;
  }

  const cfg = readNodeConfig();
  if (backend) {
    const normalized = normalizeBackend(backend);
    if (!normalized) {
      usage('backend must be auto|keychain|file');
    }
    cfg.keyring_backend = normalized;
    writeNodeConfig(cfg);
  }
  const backendInfo = resolveKeyringBackendInfo(readNodeConfig());

  if (flags.json) {
    writeJSON({
      keyring_backend: backendInfo.value,
      keyring_backend_source: backendInfo.source
    });
    return;
  }
  if (flags.plain) {
    process.stdout.write(`keyring_backend=${backendInfo.value}\n`);
    process.stdout.write(`keyring_backend_source=${backendInfo.source}\n`);
    return;
  }
  process.stdout.write(`keyring_backend\t${backendInfo.value}\n`);
  process.stdout.write(`keyring_backend_source\t${backendInfo.source}\n`);
}

function runConfigPath(argv, flags) {
  if (argv.length > 0) {
    usage('config path does not accept arguments');
  }
  const cfgPath = nodeConfigPath();
  if (flags.json) {
    writeJSON({ path: cfgPath });
    return;
  }
  process.stdout.write(`${cfgPath}\n`);
}

function storeCredentials(input) {
  const cfg = readNodeConfig();
  cfg.app_id = input.appID;
  if (input.name) {
    cfg.name = input.name;
  }
  writeNodeConfig(cfg);

  const secrets = readNodeSecrets();
  secrets.app_secrets[input.appID] = input.appSecret;
  writeNodeSecrets(secrets);
}

function parseAuthSetFlags(argv) {
  const parsed = { appID: '', appSecret: '', name: '' };
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];

    const appID = readOptionValueStrict(argv, i, '--appid');
    if (appID) {
      parsed.appID = appID.value;
      i = appID.nextIndex;
      continue;
    }

    const appSecret = readOptionValueStrict(argv, i, '--appsecret');
    if (appSecret) {
      parsed.appSecret = appSecret.value;
      i = appSecret.nextIndex;
      continue;
    }

    const name = readOptionValueStrict(argv, i, '--name');
    if (name) {
      parsed.name = name.value;
      i = name.nextIndex;
      continue;
    }

    if (token.startsWith('-')) {
      usage(`unknown flag for auth set: ${token}`);
    }
    usage(`unexpected argument for auth set: ${token}`);
  }
  return parsed;
}

function parseAuthLoginFlags(argv) {
  const parsed = { name: '' };
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    const name = readOptionValueStrict(argv, i, '--name');
    if (name) {
      parsed.name = name.value;
      i = name.nextIndex;
      continue;
    }
    if (token.startsWith('-')) {
      usage(`unknown flag for auth login: ${token}`);
    }
    usage(`unexpected argument for auth login: ${token}`);
  }
  return parsed;
}

function parseDraftAddFlags(argv) {
  const parsed = {
    title: '',
    content: '',
    format: 'auto',
    cssPath: '',
    author: '',
    needOpenComment: 1,
    onlyFansCanComment: 0,
    thumbMediaID: ''
  };
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];

    const title = readOptionValueStrict(argv, i, '--title');
    if (title) {
      parsed.title = title.value;
      i = title.nextIndex;
      continue;
    }

    const content = readOptionValueStrict(argv, i, '--content');
    if (content) {
      parsed.content = content.value;
      i = content.nextIndex;
      continue;
    }

    const format = readOptionValueStrict(argv, i, '--format');
    if (format) {
      parsed.format = format.value;
      i = format.nextIndex;
      continue;
    }

    const cssPath = readOptionValueStrict(argv, i, '--css-path');
    if (cssPath) {
      parsed.cssPath = cssPath.value;
      i = cssPath.nextIndex;
      continue;
    }

    const author = readOptionValueStrict(argv, i, '--author');
    if (author) {
      parsed.author = author.value;
      i = author.nextIndex;
      continue;
    }

    const needOpenComment = readOptionValueStrict(argv, i, '--need-open-comment') || readOptionValueStrict(argv, i, '--need_open_comment');
    if (needOpenComment) {
      parsed.needOpenComment = parseIntFlagValue(needOpenComment.value, '--need-open-comment');
      i = needOpenComment.nextIndex;
      continue;
    }

    const onlyFansCanComment = readOptionValueStrict(argv, i, '--only-fans-can-comment') || readOptionValueStrict(argv, i, '--only_fans_can_comment');
    if (onlyFansCanComment) {
      parsed.onlyFansCanComment = parseIntFlagValue(onlyFansCanComment.value, '--only-fans-can-comment');
      i = onlyFansCanComment.nextIndex;
      continue;
    }

    const thumbMediaID = readOptionValueStrict(argv, i, '--thumb-media-id');
    if (thumbMediaID) {
      parsed.thumbMediaID = thumbMediaID.value;
      i = thumbMediaID.nextIndex;
      continue;
    }

    if (token.startsWith('-')) {
      usage(`unknown flag for draft add: ${token}`);
    }
    usage(`unexpected argument for draft add: ${token}`);
  }
  return parsed;
}

function parseDraftListFlags(argv) {
  const parsed = {
    offset: 0,
    count: 10,
    noContent: 1
  };

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    const offset = readOptionValueStrict(argv, i, '--offset');
    if (offset) {
      parsed.offset = parseIntFlagValue(offset.value, '--offset');
      i = offset.nextIndex;
      continue;
    }
    const count = readOptionValueStrict(argv, i, '--count');
    if (count) {
      parsed.count = parseIntFlagValue(count.value, '--count');
      i = count.nextIndex;
      continue;
    }
    const noContent = readOptionValueStrict(argv, i, '--no-content');
    if (noContent) {
      parsed.noContent = parseIntFlagValue(noContent.value, '--no-content');
      i = noContent.nextIndex;
      continue;
    }
    if (token.startsWith('-')) {
      usage(`unknown flag for draft list: ${token}`);
    }
    usage(`unexpected argument for draft list: ${token}`);
  }

  return parsed;
}

function parseMaterialGetFlags(argv) {
  const parsed = {
    mediaID: '',
    output: ''
  };
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    const output = readOptionValueStrict(argv, i, '--output');
    if (output) {
      parsed.output = output.value;
      i = output.nextIndex;
      continue;
    }
    if (token.startsWith('-')) {
      usage(`unknown flag for material get: ${token}`);
    }
    if (parsed.mediaID) {
      usage(`unexpected argument for material get: ${token}`);
    }
    parsed.mediaID = token;
    i += 1;
  }
  if (!parsed.mediaID) {
    usage('material get requires MEDIA_ID');
  }
  return parsed;
}

function parseMaterialUploadFlags(argv) {
  const parsed = {
    type: 'image',
    file: '',
    title: '',
    description: ''
  };

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    const type = readOptionValueStrict(argv, i, '--type');
    if (type) {
      parsed.type = type.value;
      i = type.nextIndex;
      continue;
    }
    const file = readOptionValueStrict(argv, i, '--file');
    if (file) {
      parsed.file = file.value;
      i = file.nextIndex;
      continue;
    }
    const title = readOptionValueStrict(argv, i, '--title');
    if (title) {
      parsed.title = title.value;
      i = title.nextIndex;
      continue;
    }
    const description = readOptionValueStrict(argv, i, '--description');
    if (description) {
      parsed.description = description.value;
      i = description.nextIndex;
      continue;
    }
    if (token.startsWith('-')) {
      usage(`unknown flag for material upload: ${token}`);
    }
    usage(`unexpected argument for material upload: ${token}`);
  }

  if (!parsed.file) {
    usage('material upload requires --file');
  }

  return parsed;
}

function parseMaterialAddNewsFlags(argv) {
  const parsed = {
    title: '',
    content: '',
    thumbMediaID: '',
    author: '',
    digest: '',
    contentSourceURL: '',
    showCoverPic: 0,
    needOpenComment: 0,
    onlyFansCanComment: 0
  };

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];

    const title = readOptionValueStrict(argv, i, '--title');
    if (title) {
      parsed.title = title.value;
      i = title.nextIndex;
      continue;
    }
    const content = readOptionValueStrict(argv, i, '--content');
    if (content) {
      parsed.content = content.value;
      i = content.nextIndex;
      continue;
    }
    const thumbMediaID = readOptionValueStrict(argv, i, '--thumb-media-id');
    if (thumbMediaID) {
      parsed.thumbMediaID = thumbMediaID.value;
      i = thumbMediaID.nextIndex;
      continue;
    }
    const author = readOptionValueStrict(argv, i, '--author');
    if (author) {
      parsed.author = author.value;
      i = author.nextIndex;
      continue;
    }
    const digest = readOptionValueStrict(argv, i, '--digest');
    if (digest) {
      parsed.digest = digest.value;
      i = digest.nextIndex;
      continue;
    }
    const contentSourceURL = readOptionValueStrict(argv, i, '--content-source-url');
    if (contentSourceURL) {
      parsed.contentSourceURL = contentSourceURL.value;
      i = contentSourceURL.nextIndex;
      continue;
    }
    const showCoverPic = readOptionValueStrict(argv, i, '--show-cover-pic');
    if (showCoverPic) {
      parsed.showCoverPic = parseIntFlagValue(showCoverPic.value, '--show-cover-pic');
      i = showCoverPic.nextIndex;
      continue;
    }
    const needOpenComment = readOptionValueStrict(argv, i, '--need-open-comment');
    if (needOpenComment) {
      parsed.needOpenComment = parseIntFlagValue(needOpenComment.value, '--need-open-comment');
      i = needOpenComment.nextIndex;
      continue;
    }
    const onlyFansCanComment = readOptionValueStrict(argv, i, '--only-fans-can-comment');
    if (onlyFansCanComment) {
      parsed.onlyFansCanComment = parseIntFlagValue(onlyFansCanComment.value, '--only-fans-can-comment');
      i = onlyFansCanComment.nextIndex;
      continue;
    }

    if (token.startsWith('-')) {
      usage(`unknown flag for material add-news: ${token}`);
    }
    usage(`unexpected argument for material add-news: ${token}`);
  }

  return parsed;
}

function parseMaterialUpdateNewsFlags(argv) {
  const parsed = {
    mediaID: '',
    index: 0,
    title: '',
    content: '',
    thumbMediaID: '',
    author: '',
    digest: '',
    contentSourceURL: '',
    showCoverPic: 0,
    needOpenComment: 0,
    onlyFansCanComment: 0
  };

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];

    const index = readOptionValueStrict(argv, i, '--index');
    if (index) {
      parsed.index = parseIntFlagValue(index.value, '--index');
      i = index.nextIndex;
      continue;
    }
    const title = readOptionValueStrict(argv, i, '--title');
    if (title) {
      parsed.title = title.value;
      i = title.nextIndex;
      continue;
    }
    const content = readOptionValueStrict(argv, i, '--content');
    if (content) {
      parsed.content = content.value;
      i = content.nextIndex;
      continue;
    }
    const thumbMediaID = readOptionValueStrict(argv, i, '--thumb-media-id');
    if (thumbMediaID) {
      parsed.thumbMediaID = thumbMediaID.value;
      i = thumbMediaID.nextIndex;
      continue;
    }
    const author = readOptionValueStrict(argv, i, '--author');
    if (author) {
      parsed.author = author.value;
      i = author.nextIndex;
      continue;
    }
    const digest = readOptionValueStrict(argv, i, '--digest');
    if (digest) {
      parsed.digest = digest.value;
      i = digest.nextIndex;
      continue;
    }
    const contentSourceURL = readOptionValueStrict(argv, i, '--content-source-url');
    if (contentSourceURL) {
      parsed.contentSourceURL = contentSourceURL.value;
      i = contentSourceURL.nextIndex;
      continue;
    }
    const showCoverPic = readOptionValueStrict(argv, i, '--show-cover-pic');
    if (showCoverPic) {
      parsed.showCoverPic = parseIntFlagValue(showCoverPic.value, '--show-cover-pic');
      i = showCoverPic.nextIndex;
      continue;
    }
    const needOpenComment = readOptionValueStrict(argv, i, '--need-open-comment');
    if (needOpenComment) {
      parsed.needOpenComment = parseIntFlagValue(needOpenComment.value, '--need-open-comment');
      i = needOpenComment.nextIndex;
      continue;
    }
    const onlyFansCanComment = readOptionValueStrict(argv, i, '--only-fans-can-comment');
    if (onlyFansCanComment) {
      parsed.onlyFansCanComment = parseIntFlagValue(onlyFansCanComment.value, '--only-fans-can-comment');
      i = onlyFansCanComment.nextIndex;
      continue;
    }

    if (token.startsWith('-')) {
      usage(`unknown flag for material update-news: ${token}`);
    }
    if (parsed.mediaID) {
      usage(`unexpected argument for material update-news: ${token}`);
    }
    parsed.mediaID = token;
    i += 1;
  }

  return parsed;
}

function parseMaterialListFlags(argv) {
  const parsed = {
    type: 'news',
    offset: 0,
    count: 10
  };

  for (let i = 0; i < argv.length; ) {
    const token = argv[i];

    const type = readOptionValueStrict(argv, i, '--type');
    if (type) {
      parsed.type = type.value;
      i = type.nextIndex;
      continue;
    }
    const offset = readOptionValueStrict(argv, i, '--offset');
    if (offset) {
      parsed.offset = parseIntFlagValue(offset.value, '--offset');
      i = offset.nextIndex;
      continue;
    }
    const count = readOptionValueStrict(argv, i, '--count');
    if (count) {
      parsed.count = parseIntFlagValue(count.value, '--count');
      i = count.nextIndex;
      continue;
    }

    if (token.startsWith('-')) {
      usage(`unknown flag for material list: ${token}`);
    }
    usage(`unexpected argument for material list: ${token}`);
  }

  return parsed;
}

function parseSinglePositional(commandName, argv) {
  let value = '';
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('-')) {
      usage(`unknown flag for ${commandName}: ${token}`);
    }
    if (value) {
      usage(`unexpected argument for ${commandName}: ${token}`);
    }
    value = token;
  }
  if (!value) {
    usage(`${commandName} requires MEDIA_ID`);
  }
  return { value };
}

function parseIntFlagValue(raw, flagName) {
  if (!/^-?\d+$/.test(raw)) {
    usage(`${flagName} requires an integer value`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    usage(`${flagName} requires an integer value`);
  }
  return parsed;
}

function hasHelpToken(argv) {
  if (argv.some((token) => token === '-h' || token === '--help')) {
    return true;
  }
  return argv.length === 1 && argv[0] === 'help';
}

async function getValidAccessToken(flags) {
  const cfg = readNodeConfig();
  const appID = cfg.app_id || '';
  if (!appID) {
    throw new CliError(1, 'appid not configured');
  }

  const secrets = readNodeSecrets();
  const currentToken = appID ? secrets.access_tokens[appID] : null;
  if (currentToken && typeof currentToken.token === 'string' && currentToken.token) {
    const expiryMs = Date.parse(currentToken.expires_at || '');
    if (Number.isFinite(expiryMs) && expiryMs > Date.now() + TOKEN_REFRESH_SKEW_MS) {
      return currentToken.token;
    }
  }

  const appSecret = appID ? secrets.app_secrets[appID] : '';
  if (!appSecret) {
    throw new CliError(1, 'Secret not found in config. Run: node-wxcli auth set --appid <id> --appsecret <secret>');
  }

  const token = await refreshAccessToken(appID, appSecret, flags);
  return token;
}

async function refreshAccessToken(appID, appSecret, flags) {
  const tokenURL = tokenURLForBase(flags.baseURL);
  const urlObj = new URL(tokenURL);
  urlObj.searchParams.set('grant_type', 'client_credential');
  urlObj.searchParams.set('appid', appID);
  urlObj.searchParams.set('secret', appSecret);

  const raw = await requestWithRetry(() => ({
    url: urlObj.toString(),
    init: {
      method: 'GET'
    }
  }));
  const payload = decodeAPIJSONBuffer(raw.data);

  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  const expiresIn = Number(payload.expires_in);
  if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new CliError(1, 'token response missing access_token');
  }

  const secrets = readNodeSecrets();
  secrets.access_tokens[appID] = {
    token: accessToken,
    expires_at: new Date(Date.now() + expiresIn * 1000).toISOString()
  };
  writeNodeSecrets(secrets);
  return accessToken;
}

function tokenURLForBase(baseURL) {
  if (!baseURL || !baseURL.trim()) {
    return `${DEFAULT_API_BASE_URL}${TOKEN_ENDPOINT_PATH}`;
  }
  return buildAPIURL(baseURL, TOKEN_ENDPOINT_PATH);
}

async function draftPost(baseURL, accessToken, apiPath, payload) {
  return decodeAPIJSONBuffer(await materialPostJSONBuffer(baseURL, accessToken, apiPath, payload));
}

async function materialPostJSONBuffer(baseURL, accessToken, apiPath, payload) {
  const endpoint = buildAPIURL(baseURL, apiPath, { access_token: accessToken });
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  const raw = await requestWithRetry(() => ({
    url: endpoint,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8'
      },
      body
    }
  }));
  return raw.data;
}

async function materialPostRaw(baseURL, accessToken, apiPath, payload) {
  const endpoint = buildAPIURL(baseURL, apiPath, { access_token: accessToken });
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8');
  const raw = await requestWithRetry(() => ({
    url: endpoint,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8'
      },
      body
    }
  }));
  return {
    data: raw.data,
    contentType: raw.contentType,
    filename: raw.filename
  };
}

async function materialGetJSONBuffer(baseURL, accessToken, apiPath) {
  const endpoint = buildAPIURL(baseURL, apiPath, { access_token: accessToken });
  const raw = await requestWithRetry(() => ({
    url: endpoint,
    init: { method: 'GET' }
  }));
  return raw.data;
}

async function materialPostMultipart(baseURL, accessToken, apiPath, query, filePath, fileField, fields) {
  if (!filePath) {
    throw new CliError(1, 'missing file');
  }
  let fileData;
  try {
    fileData = fs.readFileSync(filePath);
  } catch (err) {
    throw new CliError(1, err.message);
  }
  const endpoint = buildAPIURL(baseURL, apiPath, {
    access_token: accessToken,
    ...query
  });
  const fileName = path.basename(filePath);

  const raw = await requestWithRetry(() => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields || {})) {
      form.append(key, value);
    }
    form.append(fileField, new Blob([fileData]), fileName);
    return {
      url: endpoint,
      init: {
        method: 'POST',
        body: form
      }
    };
  });
  return raw.data;
}

async function requestWithRetry(buildRequest) {
  let retries429 = 0;
  let retries5xx = 0;

  while (true) {
    const request = buildRequest();
    let response;
    try {
      response = await fetch(request.url, request.init);
    } catch (err) {
      const causeMessage = err && err.cause && err.cause.message ? `: ${err.cause.message}` : '';
      throw new CliError(1, `${err.message}${causeMessage}`);
    }

    let data;
    try {
      data = Buffer.from(await response.arrayBuffer());
    } catch (err) {
      throw new CliError(1, `read response: ${err.message}`);
    }

    if (response.status < 400) {
      return {
        status: response.status,
        data,
        contentType: response.headers.get('content-type') || '',
        filename: filenameFromContentDisposition(response.headers.get('content-disposition') || '')
      };
    }

    if (response.status === 429 && retries429 < MAX_RETRIES_429) {
      const delay = calculateBackoffDelay(retries429, response.headers.get('retry-after'));
      retries429 += 1;
      await sleep(delay);
      continue;
    }
    if (response.status >= 500 && retries5xx < MAX_RETRIES_5XX) {
      retries5xx += 1;
      await sleep(RETRY_BASE_DELAY_MS);
      continue;
    }

    return {
      status: response.status,
      data,
      contentType: response.headers.get('content-type') || '',
      filename: filenameFromContentDisposition(response.headers.get('content-disposition') || '')
    };
  }
}

function calculateBackoffDelay(attempt, retryAfter) {
  const parsedRetryAfter = parseRetryAfter(retryAfter);
  if (parsedRetryAfter >= 0) {
    return parsedRetryAfter;
  }
  const base = RETRY_BASE_DELAY_MS * (2 ** attempt);
  if (base <= 0) {
    return 0;
  }
  const jitterRange = Math.floor(base / 2);
  if (jitterRange <= 0) {
    return base;
  }
  return base + Math.floor(Math.random() * jitterRange);
}

function parseRetryAfter(value) {
  if (!value) {
    return -1;
  }
  if (/^\d+$/.test(value.trim())) {
    return Math.max(0, Number.parseInt(value.trim(), 10) * 1000);
  }
  const dateValue = Date.parse(value);
  if (!Number.isFinite(dateValue)) {
    return -1;
  }
  return Math.max(0, dateValue - Date.now());
}

function sleep(ms) {
  if (!ms || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeAPIJSONBuffer(data) {
  const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data || '');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (err) {
    throw new CliError(1, err.message);
  }
  if (isRecord(payload)) {
    const code = Number(payload.errcode);
    if (Number.isFinite(code) && code !== 0) {
      const message = typeof payload.errmsg === 'string' ? payload.errmsg : '';
      throw new CliError(1, `API error (${code}): ${message}`);
    }
  }
  return payload;
}

function writeJSONRawBuffer(data) {
  const text = Buffer.isBuffer(data) ? data.toString('utf8').trim() : String(data || '').trim();
  if (!text) {
    return;
  }
  process.stdout.write(text);
  if (!text.endsWith('\n')) {
    process.stdout.write('\n');
  }
}

function normalizeNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return 0;
  }
  return n;
}

function writeOutputPair(key, value, flags) {
  const text = typeof value === 'string' ? value : String(value);
  if (flags.plain) {
    process.stdout.write(`${key}=${text}\n`);
    return;
  }
  process.stdout.write(`${key}\t${text}\n`);
}

function buildAPIURL(baseURL, apiPath, query) {
  const normalizedBase = normalizeBaseURL(baseURL || DEFAULT_API_BASE_URL);
  const target = new URL(normalizedBase);
  const pathname = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  target.pathname = pathname;
  target.search = '';
  if (query && isRecord(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) {
        continue;
      }
      target.searchParams.set(key, String(value));
    }
  }
  return target.toString();
}

function normalizeBaseURL(baseURL) {
  const value = String(baseURL || '').trim();
  if (!value) {
    return DEFAULT_API_BASE_URL;
  }
  if (value.startsWith('http://') || value.startsWith('https://')) {
    return value;
  }
  return `https://${value}`;
}

function looksLikeJSON(data, contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.includes('application/json') || type.includes('text/plain')) {
    return true;
  }
  if (!Buffer.isBuffer(data)) {
    return false;
  }
  for (const byte of data) {
    if (byte === 32 || byte === 10 || byte === 13 || byte === 9) {
      continue;
    }
    if (byte === 123 || byte === 91) {
      return true;
    }
    return false;
  }
  return false;
}

function filenameFromContentDisposition(disposition) {
  if (!disposition) {
    return '';
  }
  const starMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (starMatch && starMatch[1]) {
    try {
      return path.basename(decodeURIComponent(starMatch[1]));
    } catch {
      return path.basename(starMatch[1]);
    }
  }
  const match = disposition.match(/filename="?([^";]+)"?/i);
  if (!match || !match[1]) {
    return '';
  }
  return path.basename(match[1]);
}

function resolveMaterialOutput(output, filename, mediaID) {
  try {
    const info = fs.statSync(output);
    if (info.isDirectory()) {
      return path.join(output, filename || mediaID);
    }
    return output;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return output;
    }
    throw new CliError(1, err.message);
  }
}

function isValidMaterialType(value) {
  return value === 'news' || value === 'image' || value === 'video' || value === 'voice';
}

function isValidUploadMaterialType(value) {
  return value === 'image' || value === 'voice' || value === 'video' || value === 'thumb';
}

function readStdinText() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (err) {
    throw new CliError(1, `read stdin: ${err.message}`);
  }
}

function readTextFile(filePath, flagName) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new CliError(1, `${flagName} read ${filePath}: ${err.message}`);
  }
}

function normalizeDraftFormat(format, content) {
  let value = typeof format === 'string' ? format.trim().toLowerCase() : '';
  if (!value) {
    value = 'auto';
  }
  if (value === 'auto') {
    return detectDraftFormat(content);
  }
  if (value === 'html' || value === 'markdown') {
    return value;
  }
  usage('format must be html|markdown|auto');
}

function detectDraftFormat(content) {
  const trimmed = typeof content === 'string' ? content.trim() : '';
  if (!trimmed) {
    return 'html';
  }
  if (trimmed.startsWith('<') && trimmed.includes('>')) {
    return 'html';
  }
  if (
    trimmed.includes('\n#') ||
    trimmed.includes('\n- ') ||
    trimmed.includes('\n* ') ||
    trimmed.includes('\n1. ') ||
    trimmed.includes('```') ||
    trimmed.includes('](')
  ) {
    return 'markdown';
  }
  return 'html';
}

function preprocessMarkdownContent(input) {
  let out = stripMarkdownFrontMatter(input);
  out = stripLeadingMarkdownByline(out);
  out = stripLeadingMarkdownH1(out);
  return out;
}

function stripMarkdownFrontMatter(input) {
  if (!input || !input.trim()) {
    return input;
  }
  const normalized = String(input).replace(/^\uFEFF/, '');
  const lines = normalized.split('\n');
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return input;
  }
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return input;
  }
  const rest = lines.slice(end + 1).join('\n');
  return rest.startsWith('\n') ? rest.slice(1) : rest;
}

function stripLeadingMarkdownByline(input) {
  if (!input || !input.trim()) {
    return input;
  }
  const lines = String(input).split('\n');
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) {
    idx += 1;
  }
  if (idx >= lines.length) {
    return input;
  }
  if (!/^\*?\s*作者[:：].+\*?\s*$/.test(lines[idx].trim())) {
    return input;
  }
  lines.splice(idx, 1);
  while (idx < lines.length && !lines[idx].trim()) {
    lines.splice(idx, 1);
  }
  return lines.join('\n');
}

function stripLeadingMarkdownH1(input) {
  if (!input || !input.trim()) {
    return input;
  }
  const lines = String(input).split('\n');
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) {
    idx += 1;
  }
  if (idx >= lines.length) {
    return input;
  }
  if (!/^#\s+.+$/.test(lines[idx].trim())) {
    return input;
  }
  lines.splice(idx, 1);
  while (idx < lines.length && !lines[idx].trim()) {
    lines.splice(idx, 1);
  }
  return lines.join('\n');
}

function renderMarkdownToHTML(input) {
  const lines = String(input || '').replace(/\r\n/g, '\n').split('\n');
  const output = [];
  let inCodeBlock = false;
  let codeFence = '';
  let listMode = '';
  let paragraphLines = [];

  const closeList = () => {
    if (listMode === 'ul') {
      output.push('</ul>');
      listMode = '';
    } else if (listMode === 'ol') {
      output.push('</ol>');
      listMode = '';
    }
  };

  const flushParagraph = () => {
    if (paragraphLines.length === 0) {
      return;
    }
    output.push(`<p>${joinMarkdownParagraph(paragraphLines)}</p>`);
    paragraphLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(```+|~~~+)\s*([A-Za-z0-9_-]+)?\s*$/);
    if (fenceMatch) {
      flushParagraph();
      closeList();
      if (!inCodeBlock) {
        const lang = fenceMatch[2] ? ` class="language-${escapeAttributeValue(fenceMatch[2])}"` : '';
        output.push(`<pre><code${lang}>`);
        inCodeBlock = true;
        codeFence = fenceMatch[1];
      } else {
        if (fenceMatch[1].startsWith(codeFence[0])) {
          output.push('</code></pre>');
          inCodeBlock = false;
          codeFence = '';
        } else {
          output.push(`${escapeHTML(line)}\n`);
        }
      }
      continue;
    }
    if (inCodeBlock) {
      output.push(`${escapeHTML(line)}\n`);
      continue;
    }
    if (trimmed === '') {
      flushParagraph();
      closeList();
      continue;
    }

    const quoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      closeList();
      const quoteLines = [];
      while (i < lines.length) {
        const candidate = lines[i];
        const candidateMatch = candidate.match(/^\s*>\s?(.*)$/);
        if (candidateMatch) {
          quoteLines.push(candidateMatch[1]);
          i += 1;
          continue;
        }
        if (candidate.trim() === '') {
          quoteLines.push('');
          i += 1;
          continue;
        }
        break;
      }
      i -= 1;
      output.push(`<blockquote>${renderMarkdownToHTML(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    if (/^((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(trimmed)) {
      flushParagraph();
      closeList();
      output.push('<hr/>');
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isMarkdownTableDelimiter(lines[i + 1])) {
      flushParagraph();
      closeList();
      const headers = splitMarkdownTableRow(trimmed);
      const alignments = parseMarkdownTableAlignments(lines[i + 1], headers.length);
      i += 1;
      const rows = [];
      while (i + 1 < lines.length) {
        const candidate = lines[i + 1];
        if (candidate.trim() === '' || !candidate.includes('|')) {
          break;
        }
        rows.push(candidate);
        i += 1;
      }
      output.push(renderMarkdownTable(headers, alignments, rows));
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1].length;
      output.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
    if (unordered) {
      flushParagraph();
      if (listMode !== 'ul') {
        closeList();
        output.push('<ul>');
        listMode = 'ul';
      }
      output.push(`<li>${renderMarkdownListItem(unordered[1])}</li>`);
      continue;
    }

    const ordered = line.match(/^\s*\d+\.\s+(.+)$/);
    if (ordered) {
      flushParagraph();
      if (listMode !== 'ol') {
        closeList();
        output.push('<ol>');
        listMode = 'ol';
      }
      output.push(`<li>${renderMarkdownListItem(ordered[1])}</li>`);
      continue;
    }

    closeList();
    paragraphLines.push(line.replace(/^\s+/, ''));
  }

  if (inCodeBlock) {
    output.push('</code></pre>');
  }
  if (paragraphLines.length > 0) {
    output.push(`<p>${joinMarkdownParagraph(paragraphLines)}</p>`);
  }
  closeList();
  return output.join('\n').trim();
}

function joinMarkdownParagraph(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    return '';
  }
  let out = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = String(lines[i] || '');
    const cleaned = line.replace(/ {2,}$/, '').trim();
    if (i > 0) {
      const prevLine = String(lines[i - 1] || '');
      out += / {2,}$/.test(prevLine) ? '<br/>' : ' ';
    }
    out += renderInlineMarkdown(cleaned);
  }
  return out.trim();
}

function renderMarkdownListItem(text) {
  const task = String(text || '').trim().match(/^\[( |x|X)\]\s+(.+)$/);
  if (!task) {
    return renderInlineMarkdown(text);
  }
  const checked = task[1].toLowerCase() === 'x';
  const marker = checked ? '<input type="checkbox" disabled="" checked=""/>' : '<input type="checkbox" disabled=""/>';
  return `${marker} ${renderInlineMarkdown(task[2])}`;
}

function isMarkdownTableDelimiter(line) {
  const cells = splitMarkdownTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function parseMarkdownTableAlignments(line, width) {
  const cells = splitMarkdownTableRow(line);
  const alignments = [];
  for (let i = 0; i < width; i += 1) {
    const marker = (cells[i] || '').trim();
    if (/^:-+:$/.test(marker)) {
      alignments.push('center');
      continue;
    }
    if (/^:-+$/.test(marker)) {
      alignments.push('left');
      continue;
    }
    if (/^-+:$/.test(marker)) {
      alignments.push('right');
      continue;
    }
    alignments.push('');
  }
  return alignments;
}

function splitMarkdownTableRow(line) {
  const text = String(line || '').trim();
  if (!text) {
    return [];
  }
  let source = text;
  if (source.startsWith('|')) {
    source = source.slice(1);
  }
  if (source.endsWith('|')) {
    source = source.slice(0, -1);
  }
  const cells = [];
  let current = '';
  let escaped = false;
  for (const ch of source) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function renderMarkdownTable(headers, alignments, rows) {
  const width = headers.length;
  let out = '<table><thead><tr>';
  for (let i = 0; i < width; i += 1) {
    const align = alignments[i] ? ` style="text-align: ${alignments[i]};"` : '';
    out += `<th${align}>${renderInlineMarkdown(headers[i] || '')}</th>`;
  }
  out += '</tr></thead>';
  if (rows.length > 0) {
    out += '<tbody>';
    for (const row of rows) {
      const cells = splitMarkdownTableRow(row);
      out += '<tr>';
      for (let i = 0; i < width; i += 1) {
        const align = alignments[i] ? ` style="text-align: ${alignments[i]};"` : '';
        out += `<td${align}>${renderInlineMarkdown(cells[i] || '')}</td>`;
      }
      out += '</tr>';
    }
    out += '</tbody>';
  }
  out += '</table>';
  return out;
}

function renderInlineMarkdown(text) {
  let out = String(text || '');
  const stash = [];
  const place = (html) => {
    const token = `\u0000${stash.length}\u0000`;
    stash.push(html);
    return token;
  };

  // Preserve escaped markdown symbols before formatting.
  out = out.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, (_, symbol) => place(escapeHTML(symbol)));

  out = out.replace(/`([^`]+)`/g, (_, code) => place(`<code>${escapeHTML(code)}</code>`));
  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_, alt, url) => place(`<img src="${escapeAttributeValue(url)}" alt="${escapeAttributeValue(alt)}"/>`)
  );
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, label, url) => place(`<a href="${escapeAttributeValue(url)}">${escapeHTML(label)}</a>`)
  );
  out = out.replace(
    /<((?:https?:\/\/|mailto:)[^ >]+)>/g,
    (_, url) => place(`<a href="${escapeAttributeValue(url)}">${escapeHTML(url)}</a>`)
  );
  out = out.replace(
    /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
    (_, prefix, url) => `${prefix}${place(`<a href="${escapeAttributeValue(url)}">${escapeHTML(url)}</a>`)}`
  );

  out = escapeHTML(out);
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, index) => stash[Number(index)] || '');
  return out;
}

function renderMarkdownWithParity(markdown, css, title) {
  let rendered = renderMarkdownToHTML(markdown);
  if (css && css.trim()) {
    rendered = inlineCSS(rendered, css, 'screen');
  }
  rendered = stripTitleHeadingHTML(rendered, title);
  return finalizeMarkdownHTML(rendered);
}

function inlineCSS(html, css, media = 'screen') {
  if (!css || !css.trim()) {
    return html;
  }
  const rules = parseCSSRules(css);
  if (rules.length === 0) {
    return html;
  }
  const tree = parseHTMLFragment(html);
  applyInlineStyles(tree, rules, media);
  return serializeHTMLFragment(tree).trim();
}

function stripTitleHeadingHTML(html, title) {
  if (!html || !title || !title.trim()) {
    return html;
  }
  const target = title.trim().toLowerCase();
  let removed = false;
  return html.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi, (match) => {
    if (removed) {
      return match;
    }
    const text = stripTags(match).trim().toLowerCase();
    if (text === target) {
      removed = true;
      return '';
    }
    return match;
  });
}

function finalizeMarkdownHTML(html) {
  if (!html) {
    return '';
  }
  let out = String(html).trim();
  out = tightenListParagraphs(out);
  out = removeListBreaks(out);
  out = stripNewlinesFromHTML(out);
  out = unescapeStyleEntities(out);
  return out.trim();
}

function parseCSSRules(input) {
  const source = stripCSSComments(String(input || ''));
  const rules = [];
  let order = 0;

  const parseBlock = (blockSource, media) => {
    let idx = 0;
    while (idx < blockSource.length) {
      idx = skipWhitespace(blockSource, idx);
      if (idx >= blockSource.length) {
        break;
      }

      if (blockSource.startsWith('@media', idx)) {
        const mediaHeadStart = idx + '@media'.length;
        const openBrace = findNextBlockStart(blockSource, mediaHeadStart);
        if (openBrace < 0) {
          break;
        }
        const extracted = extractCSSBlock(blockSource, openBrace);
        if (!extracted) {
          break;
        }
        const mediaCondition = blockSource.slice(mediaHeadStart, openBrace).trim();
        const nestedMedia = combineMediaScopes(media, parseMediaTypes(mediaCondition));
        parseBlock(extracted.content, nestedMedia);
        idx = extracted.nextIndex;
        continue;
      }

      if (blockSource[idx] === '@') {
        idx = skipAtRule(blockSource, idx);
        continue;
      }

      const openBrace = findNextBlockStart(blockSource, idx);
      if (openBrace < 0) {
        break;
      }
      const selectorSource = blockSource.slice(idx, openBrace).trim();
      const extracted = extractCSSBlock(blockSource, openBrace);
      if (!extracted) {
        break;
      }
      const declarations = parseCSSDeclarations(extracted.content);
      if (Object.keys(declarations).length > 0) {
        for (const selectorText of splitCSSSelectors(selectorSource)) {
          const selector = parseSelector(selectorText);
          if (!selector) {
            continue;
          }
          rules.push({
            selector,
            declarations: { ...declarations },
            specificity: selector.specificity,
            order,
            media
          });
          order += 1;
        }
      }
      idx = extracted.nextIndex;
    }
  };

  parseBlock(source, '');
  return rules;
}

function stripCSSComments(input) {
  return input.replace(/\/\*[\s\S]*?\*\//g, '');
}

function skipWhitespace(input, start) {
  let idx = start;
  while (idx < input.length && /\s/.test(input[idx])) {
    idx += 1;
  }
  return idx;
}

function findNextBlockStart(input, start) {
  let quote = '';
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === '{' && bracketDepth === 0 && parenDepth === 0) {
      return idx;
    }
  }

  return -1;
}

function extractCSSBlock(input, openBraceIndex) {
  if (openBraceIndex < 0 || openBraceIndex >= input.length || input[openBraceIndex] !== '{') {
    return null;
  }

  let depth = 0;
  let quote = '';
  for (let idx = openBraceIndex; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          content: input.slice(openBraceIndex + 1, idx),
          nextIndex: idx + 1
        };
      }
    }
  }

  return null;
}

function findNextTokenOutside(input, start, target) {
  let quote = '';
  let bracketDepth = 0;
  let parenDepth = 0;

  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (bracketDepth === 0 && parenDepth === 0 && ch === target) {
      return idx;
    }
  }

  return -1;
}

function skipAtRule(input, start) {
  const nextSemicolon = findNextTokenOutside(input, start, ';');
  const nextBlock = findNextBlockStart(input, start);

  if (nextSemicolon >= 0 && (nextBlock < 0 || nextSemicolon < nextBlock)) {
    return nextSemicolon + 1;
  }
  if (nextBlock >= 0) {
    const extracted = extractCSSBlock(input, nextBlock);
    if (extracted) {
      return extracted.nextIndex;
    }
  }
  return input.length;
}

function splitCSSSelectors(input) {
  const selectors = [];
  let quote = '';
  let bracketDepth = 0;
  let parenDepth = 0;
  let start = 0;

  for (let idx = 0; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
      const candidate = input.slice(start, idx).trim();
      if (candidate) {
        selectors.push(candidate);
      }
      start = idx + 1;
    }
  }

  const tail = input.slice(start).trim();
  if (tail) {
    selectors.push(tail);
  }

  return selectors;
}

function parseCSSDeclarations(input) {
  const out = {};
  let idx = 0;

  while (idx < input.length) {
    idx = skipWhitespace(input, idx);
    if (idx >= input.length) {
      break;
    }

    const colon = findDeclarationColon(input, idx);
    if (colon < 0) {
      break;
    }
    const property = input.slice(idx, colon).trim().toLowerCase();
    idx = colon + 1;
    const end = findDeclarationEnd(input, idx);
    const value = normalizeCSSValue(input.slice(idx, end).trim());
    idx = end + (end < input.length && input[end] === ';' ? 1 : 0);
    if (!property || !value) {
      continue;
    }
    out[property] = value;
  }

  return out;
}

function findDeclarationColon(input, start) {
  let quote = '';
  let parenDepth = 0;

  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === ':' && parenDepth === 0) {
      return idx;
    }
    if (ch === ';' && parenDepth === 0) {
      return -1;
    }
  }

  return -1;
}

function findDeclarationEnd(input, start) {
  let quote = '';
  let parenDepth = 0;

  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      return idx;
    }
  }

  return input.length;
}

function normalizeCSSValue(value) {
  if (!value) {
    return '';
  }
  return value.replace(/"/g, "'").trim();
}

function parseMediaTypes(input) {
  const text = String(input || '').trim().toLowerCase();
  if (!text) {
    return '';
  }

  const allowed = new Set();
  for (const mediaType of KNOWN_MEDIA_TYPES) {
    if (mediaQueryMatchesRequested(text, mediaType)) {
      allowed.add(mediaType);
    }
  }
  return mediaScopeFromSet(allowed);
}

function mediaMatches(ruleMedia, requested) {
  const normalizedRule = String(ruleMedia || '').trim().toLowerCase();
  if (!normalizedRule || normalizedRule === 'all') {
    return true;
  }
  if (normalizedRule === 'none') {
    return false;
  }
  const normalizedRequested = String(requested || '').trim().toLowerCase();
  if (!normalizedRequested) {
    return false;
  }
  return mediaQueryMatchesRequested(normalizedRule, normalizedRequested);
}

function mediaQueryMatchesRequested(queryList, requested) {
  const queries = splitCSSSelectors(String(queryList || '').trim());
  if (queries.length === 0) {
    return false;
  }
  return queries.some((query) => singleMediaQueryMatches(query, requested));
}

function singleMediaQueryMatches(query, requested) {
  const text = String(query || '').trim().toLowerCase();
  if (!text) {
    return false;
  }

  // Approximate media feature predicates as true, and evaluate media type + modifiers.
  const typeMatch = text.match(/^(?:(only|not)\s+)?(?:(all|screen|print))?/i);
  const modifier = typeMatch && typeMatch[1] ? typeMatch[1].toLowerCase() : '';
  const mediaType = typeMatch && typeMatch[2] ? typeMatch[2].toLowerCase() : '';

  let result = true;
  if (mediaType === 'screen' || mediaType === 'print') {
    result = requested === mediaType;
  } else if (mediaType === 'all') {
    result = true;
  } else {
    // Queries like "(max-width: 600px)" apply to all media types.
    result = true;
  }

  if (modifier === 'not') {
    return !result;
  }
  return result;
}

function combineMediaScopes(parentScope, childScope) {
  const parentSet = mediaScopeToSet(parentScope);
  const childSet = mediaScopeToSet(childScope);
  if (!parentSet) {
    return childScope || '';
  }
  if (!childSet) {
    return parentScope || '';
  }
  const out = new Set();
  for (const mediaType of KNOWN_MEDIA_TYPES) {
    if (parentSet.has(mediaType) && childSet.has(mediaType)) {
      out.add(mediaType);
    }
  }
  return mediaScopeFromSet(out);
}

function mediaScopeToSet(scope) {
  const normalized = String(scope || '').trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized === 'none') {
    return new Set();
  }
  if (normalized === 'all') {
    return new Set(KNOWN_MEDIA_TYPES);
  }
  const out = new Set();
  for (const mediaType of KNOWN_MEDIA_TYPES) {
    if (mediaQueryMatchesRequested(normalized, mediaType)) {
      out.add(mediaType);
    }
  }
  return out;
}

function mediaScopeFromSet(set) {
  if (!set || !(set instanceof Set)) {
    return '';
  }
  if (set.size === 0) {
    return 'none';
  }
  if (set.size === KNOWN_MEDIA_TYPES.length) {
    return 'all';
  }
  return KNOWN_MEDIA_TYPES.filter((mediaType) => set.has(mediaType)).join(',');
}

function parseSelector(selectorText) {
  const trimmed = String(selectorText || '').trim();
  if (!trimmed) {
    return null;
  }
  const segments = [];
  const combinators = [null];
  let pendingCombinator = null;
  let buffer = '';
  let quote = '';
  let bracketDepth = 0;
  let parenDepth = 0;

  const pushSegment = () => {
    const token = buffer.trim();
    buffer = '';
    if (!token) {
      return false;
    }
    const segment = parseSimpleSelector(token);
    if (!segment) {
      return false;
    }
    segments.push(segment);
    if (segments.length > 1) {
      combinators[segments.length - 1] = pendingCombinator || ' ';
    }
    pendingCombinator = null;
    return true;
  };

  for (let idx = 0; idx < trimmed.length; idx += 1) {
    const ch = trimmed[idx];
    if (quote) {
      buffer += ch;
      if (ch === '\\') {
        if (idx + 1 < trimmed.length) {
          buffer += trimmed[idx + 1];
          idx += 1;
        }
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      buffer += ch;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buffer += ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      buffer += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      buffer += ch;
      continue;
    }
    if (bracketDepth > 0 || parenDepth > 0) {
      buffer += ch;
      continue;
    }
    if (ch === '>' || ch === '+' || ch === '~') {
      if (buffer.trim()) {
        if (!pushSegment()) {
          return null;
        }
      } else if (segments.length === 0) {
        return null;
      } else if (pendingCombinator && pendingCombinator !== ' ') {
        return null;
      }
      pendingCombinator = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (buffer.trim()) {
        if (!pushSegment()) {
          return null;
        }
        if (!pendingCombinator) {
          pendingCombinator = ' ';
        }
      }
      continue;
    }
    buffer += ch;
  }

  if (buffer.trim()) {
    if (!pushSegment()) {
      return null;
    }
  }
  if (segments.length === 0 || pendingCombinator) {
    return null;
  }

  const specificity = [0, 0, 0];
  for (const segment of segments) {
    specificity[0] += segment.specificity[0];
    specificity[1] += segment.specificity[1];
    specificity[2] += segment.specificity[2];
  }

  return {
    segments,
    combinators,
    specificity
  };
}

function parseSimpleSelector(token) {
  const text = String(token || '').trim();
  if (!text) {
    return null;
  }

  let idx = 0;
  let tag = '*';
  const ids = [];
  const classes = [];
  const attrs = [];
  const pseudos = [];

  if (text[idx] === '*') {
    idx += 1;
  } else {
    const tagName = readSelectorIdentifier(text, idx);
    if (tagName) {
      tag = tagName.toLowerCase();
      idx += tagName.length;
    }
  }

  while (idx < text.length) {
    const ch = text[idx];
    if (ch === '#') {
      const ident = readSelectorIdentifier(text, idx + 1);
      if (!ident) {
        return null;
      }
      ids.push(ident);
      idx += ident.length + 1;
      continue;
    }
    if (ch === '.') {
      const ident = readSelectorIdentifier(text, idx + 1);
      if (!ident) {
        return null;
      }
      classes.push(ident);
      idx += ident.length + 1;
      continue;
    }
    if (ch === '[') {
      const end = findAttributeSelectorEnd(text, idx + 1);
      if (end < 0) {
        return null;
      }
      const parsedAttr = parseAttributeSelector(text.slice(idx + 1, end));
      if (!parsedAttr) {
        return null;
      }
      attrs.push(parsedAttr);
      idx = end + 1;
      continue;
    }
    if (ch === ':') {
      if (text[idx + 1] === ':') {
        return null;
      }
      const pseudoName = readSelectorIdentifier(text, idx + 1);
      if (!pseudoName) {
        return null;
      }
      idx += pseudoName.length + 1;
      let argument = '';
      if (text[idx] === '(') {
        const arg = readPseudoArgument(text, idx);
        if (!arg) {
          return null;
        }
        argument = arg.value;
        idx = arg.nextIndex;
      }
      pseudos.push({ name: pseudoName.toLowerCase(), argument });
      continue;
    }
    return null;
  }

  const pseudoSpecificity = [0, 0, 0];
  for (const pseudo of pseudos) {
    if (pseudo.name === 'where') {
      continue;
    }
    if (pseudo.name === 'is' || pseudo.name === 'not') {
      const pseudoSpec = computePseudoArgumentSpecificity(pseudo.argument);
      if (!pseudoSpec) {
        return null;
      }
      pseudoSpecificity[0] += pseudoSpec[0];
      pseudoSpecificity[1] += pseudoSpec[1];
      pseudoSpecificity[2] += pseudoSpec[2];
      continue;
    }
    pseudoSpecificity[1] += 1;
  }

  return {
    tag,
    ids,
    classes,
    attrs,
    pseudos,
    specificity: [
      ids.length + pseudoSpecificity[0],
      classes.length + attrs.length + pseudoSpecificity[1],
      (tag === '*' ? 0 : 1) + pseudoSpecificity[2]
    ]
  };
}

function readSelectorIdentifier(input, start) {
  let idx = start;
  while (idx < input.length && /[A-Za-z0-9_-]/.test(input[idx])) {
    idx += 1;
  }
  if (idx === start) {
    return '';
  }
  return input.slice(start, idx);
}

function readPseudoArgument(input, start) {
  if (input[start] !== '(') {
    return null;
  }
  let depth = 0;
  let quote = '';
  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return {
          value: input.slice(start + 1, idx).trim(),
          nextIndex: idx + 1
        };
      }
    }
  }
  return null;
}

function computePseudoArgumentSpecificity(argument) {
  const parts = splitCSSSelectors(String(argument || '').trim());
  if (parts.length === 0) {
    return null;
  }
  let max = null;
  for (const part of parts) {
    const parsed = parseSelector(part);
    if (!parsed) {
      continue;
    }
    if (!max || compareSpecificity(parsed.specificity, max) > 0) {
      max = parsed.specificity;
    }
  }
  return max;
}

function findAttributeSelectorEnd(input, start) {
  let quote = '';
  for (let idx = start; idx < input.length; idx += 1) {
    const ch = input[idx];
    if (quote) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ']') {
      return idx;
    }
  }
  return -1;
}

function parseAttributeSelector(content) {
  const text = String(content || '').trim();
  if (!text) {
    return null;
  }
  const match = text.match(/^([^\s~|^$*!=]+)\s*(?:(~=|\|=|\^=|\$=|\*=|=)\s*(.+))?$/);
  if (!match) {
    return null;
  }
  const name = match[1].trim().toLowerCase();
  if (!name) {
    return null;
  }
  if (typeof match[2] === 'undefined') {
    return { name, operator: 'exists', value: '' };
  }
  let value = match[3].trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  }
  return { name, operator: match[2], value };
}

function parseHTMLFragment(html) {
  const source = String(html || '');
  const root = { type: 'root', children: [] };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<![^>]*>|<\/?[A-Za-z][^>]*>|[^<]+|</g;
  let match;

  while ((match = tokenPattern.exec(source)) !== null) {
    const token = match[0];
    const parent = stack[stack.length - 1];
    if (token === '<') {
      parent.children.push({ type: 'text', content: '<', parent });
      continue;
    }
    if (token.startsWith('<!--') || token.startsWith('<!')) {
      parent.children.push({ type: 'raw', content: token, parent });
      continue;
    }
    if (token.startsWith('</')) {
      const closeName = token.slice(2, -1).trim().toLowerCase();
      if (!closeName) {
        continue;
      }
      for (let idx = stack.length - 1; idx >= 1; idx -= 1) {
        const node = stack[idx];
        if (node.type === 'element' && node.tagName === closeName) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }
    if (token.startsWith('<')) {
      const selfClosing = /\/>\s*$/.test(token);
      const inner = token.slice(1, token.length - (selfClosing ? 2 : 1)).trim();
      if (!inner) {
        continue;
      }
      const nameMatch = inner.match(/^([^\s/>]+)/);
      if (!nameMatch) {
        continue;
      }
      const tagName = nameMatch[1].toLowerCase();
      const attrSource = inner.slice(nameMatch[1].length).trim();
      const node = {
        type: 'element',
        tagName,
        attrs: parseTagAttributes(attrSource),
        children: [],
        parent
      };
      parent.children.push(node);
      if (!selfClosing && !VOID_HTML_TAGS.has(tagName)) {
        stack.push(node);
      }
      continue;
    }
    parent.children.push({ type: 'text', content: token, parent });
  }

  return root;
}

function parseTagAttributes(input) {
  const attrs = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(input)) !== null) {
    const name = match[1].toLowerCase();
    const value = typeof match[2] === 'string' ? match[2] : typeof match[3] === 'string' ? match[3] : match[4];
    attrs[name] = typeof value === 'string' ? value : '';
  }
  return attrs;
}

function applyInlineStyles(root, rules, media) {
  const elements = [];
  walkElementNodes(root, (node) => {
    elements.push(node);
  });

  for (const element of elements) {
    const styles = {};
    for (const rule of rules) {
      if (!mediaMatches(rule.media, media)) {
        continue;
      }
      if (!matchesSelector(element, rule.selector)) {
        continue;
      }
      applyStyleDeclarations(styles, rule.declarations, rule.specificity, rule.order);
    }

    const inline = element.attrs.style;
    if (inline && inline.trim()) {
      applyStyleDeclarations(styles, parseCSSDeclarations(inline), INLINE_STYLE_MAX_SPECIFICITY, Number.MAX_SAFE_INTEGER);
    }

    const formatted = formatStyleDeclarations(styles);
    if (formatted) {
      element.attrs.style = formatted;
    } else {
      delete element.attrs.style;
    }
  }
}

function walkElementNodes(node, visitor) {
  if (!node || !Array.isArray(node.children)) {
    return;
  }
  for (const child of node.children) {
    if (child.type === 'element') {
      visitor(child);
      walkElementNodes(child, visitor);
    }
  }
}

function matchesSelector(node, selector) {
  if (!node || node.type !== 'element' || !selector || selector.segments.length === 0) {
    return false;
  }

  const { segments, combinators } = selector;
  let current = node;
  let idx = segments.length - 1;

  if (!matchesSimpleSelector(current, segments[idx])) {
    return false;
  }

  while (idx > 0) {
    const combinator = combinators[idx] || ' ';
    const target = segments[idx - 1];

    if (combinator === '>') {
      current = parentElement(current);
      if (!current || !matchesSimpleSelector(current, target)) {
        return false;
      }
      idx -= 1;
      continue;
    }
    if (combinator === '+') {
      current = previousElementSibling(current);
      if (!current || !matchesSimpleSelector(current, target)) {
        return false;
      }
      idx -= 1;
      continue;
    }
    if (combinator === '~') {
      let probe = previousElementSibling(current);
      let found = false;
      while (probe) {
        if (matchesSimpleSelector(probe, target)) {
          found = true;
          current = probe;
          break;
        }
        probe = previousElementSibling(probe);
      }
      if (!found) {
        return false;
      }
      idx -= 1;
      continue;
    }

    let probe = parentElement(current);
    let found = false;
    while (probe) {
      if (matchesSimpleSelector(probe, target)) {
        found = true;
        current = probe;
        break;
      }
      probe = parentElement(probe);
    }
    if (!found) {
      return false;
    }
    idx -= 1;
  }

  return true;
}

function parentElement(node) {
  let parent = node ? node.parent : null;
  while (parent) {
    if (parent.type === 'element') {
      return parent;
    }
    parent = parent.parent;
  }
  return null;
}

function previousElementSibling(node) {
  if (!node) {
    return null;
  }
  const parent = node.parent;
  if (!parent || !Array.isArray(parent.children)) {
    return null;
  }
  let prev = null;
  for (const child of parent.children) {
    if (child === node) {
      return prev;
    }
    if (child.type === 'element') {
      prev = child;
    }
  }
  return null;
}

function elementChildren(parent) {
  if (!parent || !Array.isArray(parent.children)) {
    return [];
  }
  return parent.children.filter((child) => child.type === 'element');
}

function matchesSimpleSelector(node, simple) {
  if (!node || node.type !== 'element' || !simple) {
    return false;
  }
  if (simple.tag !== '*' && node.tagName !== simple.tag) {
    return false;
  }

  const nodeId = String(node.attrs.id || '');
  for (const id of simple.ids) {
    if (nodeId !== id) {
      return false;
    }
  }

  const classSet = new Set(String(node.attrs.class || '').split(/\s+/).filter(Boolean));
  for (const className of simple.classes) {
    if (!classSet.has(className)) {
      return false;
    }
  }

  for (const attr of simple.attrs) {
    if (!matchesAttributeSelector(node, attr)) {
      return false;
    }
  }

  for (const pseudo of simple.pseudos || []) {
    if (!matchesPseudoClass(node, pseudo)) {
      return false;
    }
  }

  return true;
}

function matchesAttributeSelector(node, attr) {
  if (!(attr.name in node.attrs)) {
    return false;
  }
  if (attr.operator === 'exists') {
    return true;
  }
  const value = String(node.attrs[attr.name]);
  const expected = String(attr.value || '');
  switch (attr.operator) {
    case '=':
      return value === expected;
    case '~=':
      return value.split(/\s+/).filter(Boolean).includes(expected);
    case '|=':
      return value === expected || value.startsWith(`${expected}-`);
    case '^=':
      return expected ? value.startsWith(expected) : false;
    case '$=':
      return expected ? value.endsWith(expected) : false;
    case '*=':
      return expected ? value.includes(expected) : false;
    default:
      return false;
  }
}

function matchesPseudoClass(node, pseudo) {
  if (!pseudo || !pseudo.name) {
    return false;
  }
  const name = pseudo.name;
  switch (name) {
    case 'root':
      return !parentElement(node);
    case 'empty':
      return isEmptyElement(node);
    case 'first-child':
      return elementIndex(node, false, false) === 1;
    case 'last-child':
      return elementIndex(node, false, true) === 1;
    case 'only-child':
      return elementCount(node, false) === 1;
    case 'first-of-type':
      return elementIndex(node, true, false) === 1;
    case 'last-of-type':
      return elementIndex(node, true, true) === 1;
    case 'only-of-type':
      return elementCount(node, true) === 1;
    case 'nth-child':
      return matchesNthExpression(elementIndex(node, false, false), pseudo.argument);
    case 'nth-last-child':
      return matchesNthExpression(elementIndex(node, false, true), pseudo.argument);
    case 'nth-of-type':
      return matchesNthExpression(elementIndex(node, true, false), pseudo.argument);
    case 'nth-last-of-type':
      return matchesNthExpression(elementIndex(node, true, true), pseudo.argument);
    case 'not':
      return !matchesSelectorListOnNode(node, pseudo.argument);
    case 'is':
    case 'where':
      return matchesSelectorListOnNode(node, pseudo.argument);
    default:
      // Dynamic pseudo-classes like :hover are not applicable in static rendering.
      return false;
  }
}

function matchesSelectorListOnNode(node, selectorList) {
  const selectors = splitCSSSelectors(String(selectorList || '').trim());
  if (selectors.length === 0) {
    return false;
  }
  for (const selectorText of selectors) {
    const parsed = parseSelector(selectorText);
    if (!parsed) {
      continue;
    }
    if (matchesSelector(node, parsed)) {
      return true;
    }
  }
  return false;
}

function isEmptyElement(node) {
  if (!node || !Array.isArray(node.children)) {
    return true;
  }
  for (const child of node.children) {
    if (child.type === 'element') {
      return false;
    }
    if (child.type === 'text' && String(child.content || '').trim() !== '') {
      return false;
    }
  }
  return true;
}

function elementCount(node, ofType) {
  const parent = node ? node.parent : null;
  const children = elementChildren(parent);
  if (!ofType) {
    return children.length;
  }
  return children.filter((child) => child.tagName === node.tagName).length;
}

function elementIndex(node, ofType, fromEnd) {
  const parent = node ? node.parent : null;
  const children = elementChildren(parent);
  const filtered = ofType ? children.filter((child) => child.tagName === node.tagName) : children;
  if (filtered.length === 0) {
    return 0;
  }
  if (!fromEnd) {
    for (let idx = 0; idx < filtered.length; idx += 1) {
      if (filtered[idx] === node) {
        return idx + 1;
      }
    }
    return 0;
  }
  for (let idx = filtered.length - 1; idx >= 0; idx -= 1) {
    if (filtered[idx] === node) {
      return filtered.length - idx;
    }
  }
  return 0;
}

function matchesNthExpression(index, expression) {
  if (index <= 0) {
    return false;
  }
  const parsed = parseNthExpression(expression);
  if (!parsed) {
    return false;
  }
  const { a, b } = parsed;
  if (a === 0) {
    return index === b;
  }
  const diff = index - b;
  if (a > 0) {
    return diff >= 0 && diff % a === 0;
  }
  return diff <= 0 && diff % a === 0;
}

function parseNthExpression(expression) {
  const raw = String(expression || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) {
    return null;
  }
  if (raw === 'odd') {
    return { a: 2, b: 1 };
  }
  if (raw === 'even') {
    return { a: 2, b: 0 };
  }
  if (/^[+-]?\d+$/.test(raw)) {
    return { a: 0, b: Number.parseInt(raw, 10) };
  }
  const match = raw.match(/^([+-]?\d*)n([+-]\d+)?$/);
  if (!match) {
    return null;
  }
  const coeff = match[1];
  const a = coeff === '' || coeff === '+' ? 1 : coeff === '-' ? -1 : Number.parseInt(coeff, 10);
  const b = match[2] ? Number.parseInt(match[2], 10) : 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return null;
  }
  return { a, b };
}

function applyStyleDeclarations(target, declarations, specificity, order) {
  for (const [property, rawValue] of Object.entries(declarations)) {
    const prop = property.trim().toLowerCase();
    const value = String(rawValue || '').trim();
    if (!prop || !value) {
      continue;
    }
    const existing = target[prop];
    if (!existing) {
      target[prop] = { value, specificity, order };
      continue;
    }
    if (shouldOverrideStyle(existing, specificity, order)) {
      target[prop] = { value, specificity, order };
    }
  }
}

function shouldOverrideStyle(existing, specificity, order) {
  const cmp = compareSpecificity(specificity, existing.specificity);
  if (cmp > 0) {
    return true;
  }
  if (cmp < 0) {
    return false;
  }
  return order >= existing.order;
}

function compareSpecificity(left, right) {
  if (left[0] !== right[0]) {
    return left[0] > right[0] ? 1 : -1;
  }
  if (left[1] !== right[1]) {
    return left[1] > right[1] ? 1 : -1;
  }
  if (left[2] !== right[2]) {
    return left[2] > right[2] ? 1 : -1;
  }
  return 0;
}

function formatStyleDeclarations(styles) {
  const keys = Object.keys(styles).sort();
  const parts = [];
  for (const key of keys) {
    const value = styles[key] && styles[key].value ? String(styles[key].value).trim() : '';
    if (!value) {
      continue;
    }
    parts.push(`${key}: ${value};`);
  }
  return parts.join(' ');
}

function serializeHTMLFragment(root) {
  if (!root || !Array.isArray(root.children)) {
    return '';
  }
  return root.children.map((child) => serializeHTMLNode(child)).join('');
}

function serializeHTMLNode(node) {
  if (!node) {
    return '';
  }
  if (node.type === 'text') {
    return node.content;
  }
  if (node.type === 'raw') {
    return node.content;
  }
  if (node.type !== 'element') {
    return '';
  }

  const attrs = formatTagAttributes(node.attrs);
  if (VOID_HTML_TAGS.has(node.tagName)) {
    return `<${node.tagName}${attrs}/>`;
  }

  const children = Array.isArray(node.children) ? node.children.map((child) => serializeHTMLNode(child)).join('') : '';
  return `<${node.tagName}${attrs}>${children}</${node.tagName}>`;
}

function formatTagAttributes(attrs) {
  const entries = Object.entries(attrs || {});
  if (entries.length === 0) {
    return '';
  }
  const parts = [];
  for (const [name, value] of entries) {
    if (typeof value !== 'string') {
      parts.push(name);
      continue;
    }
    parts.push(`${name}="${escapeAttributeValue(value)}"`);
  }
  return ` ${parts.join(' ')}`;
}

function escapeAttributeValue(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;');
}

function tightenListParagraphs(html) {
  const root = parseHTMLFragment(html);
  walkElementNodes(root, (node) => {
    if (node.tagName !== 'li' || !Array.isArray(node.children) || node.children.length === 0) {
      return;
    }
    const nextChildren = [];
    for (const child of node.children) {
      if (child.type === 'element' && child.tagName === 'p') {
        transferInheritableStyles(child, node);
        if (Array.isArray(child.children) && child.children.length > 0) {
          for (const grandchild of child.children) {
            grandchild.parent = node;
            nextChildren.push(grandchild);
          }
        }
      } else {
        nextChildren.push(child);
      }
    }
    node.children = nextChildren;
  });
  return serializeHTMLFragment(root).trim();
}

function transferInheritableStyles(fromNode, toNode) {
  const fromStyle = parseCSSDeclarations(fromNode.attrs.style || '');
  const toStyle = parseCSSDeclarations(toNode.attrs.style || '');
  let changed = false;

  for (const [property, value] of Object.entries(fromStyle)) {
    if (!INHERITABLE_STYLE_PROPERTIES.has(property)) {
      continue;
    }
    if (toStyle[property]) {
      continue;
    }
    toStyle[property] = value;
    changed = true;
  }

  if (changed) {
    toNode.attrs.style = formatStyleDeclarations(
      Object.fromEntries(
        Object.entries(toStyle).map(([property, value]) => [
          property,
          { value, specificity: INLINE_STYLE_MAX_SPECIFICITY, order: Number.MAX_SAFE_INTEGER }
        ])
      )
    );
  }
}

function removeListBreaks(html) {
  const root = parseHTMLFragment(html);

  const prune = (node, insideList) => {
    if (!node || !Array.isArray(node.children)) {
      return;
    }
    const inList = insideList || (node.type === 'element' && (node.tagName === 'ul' || node.tagName === 'ol' || node.tagName === 'li'));
    const kept = [];
    for (const child of node.children) {
      if (inList && child.type === 'element' && child.tagName === 'br') {
        continue;
      }
      kept.push(child);
      prune(child, inList);
    }
    node.children = kept;
  };

  prune(root, false);
  return serializeHTMLFragment(root).trim();
}

function stripNewlinesFromHTML(html) {
  const root = parseHTMLFragment(html);

  const rewrite = (node, inCodeBlock) => {
    if (!node || !Array.isArray(node.children)) {
      return;
    }
    const isCodeBlock = inCodeBlock || (node.type === 'element' && (node.tagName === 'pre' || node.tagName === 'code'));
    const next = [];

    for (const child of node.children) {
      if (child.type === 'text') {
        const text = String(child.content || '');
        if (isCodeBlock) {
          const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          const lines = normalized.split('\n');
          for (let idx = 0; idx < lines.length; idx += 1) {
            const part = lines[idx];
            if (part) {
              next.push({ type: 'text', content: part, parent: node });
            }
            if (idx < lines.length - 1) {
              next.push({ type: 'element', tagName: 'br', attrs: {}, children: [], parent: node });
            }
          }
        } else {
          const compact = text.replace(/\r\n/g, '').replace(/\r/g, '').replace(/\n/g, '');
          if (compact) {
            next.push({ type: 'text', content: compact, parent: node });
          }
        }
        continue;
      }
      rewrite(child, isCodeBlock);
      next.push(child);
    }

    node.children = next;
  };

  rewrite(root, false);
  return serializeHTMLFragment(root).trim();
}

function unescapeStyleEntities(html) {
  const key = 'style="';
  let out = '';
  let idx = 0;

  while (idx < html.length) {
    const pos = html.indexOf(key, idx);
    if (pos < 0) {
      out += html.slice(idx);
      break;
    }
    out += html.slice(idx, pos + key.length);
    let cursor = pos + key.length;
    while (cursor < html.length && html[cursor] !== '"') {
      cursor += 1;
    }
    const styleValue = html.slice(pos + key.length, cursor).replace(/&#39;/g, "'").replace(/&apos;/g, "'");
    out += styleValue;
    if (cursor < html.length) {
      out += '"';
      idx = cursor + 1;
    } else {
      idx = cursor;
    }
  }

  return out;
}

function stripTags(html) {
  return String(html || '').replace(/<[^>]+>/g, '');
}

function escapeHTML(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ensureSingleBackend(current, next) {
  if (current) {
    usage('backend must be provided at most once');
  }
  return next;
}

function isHelpToken(token) {
  return token === '--help' || token === '-h' || token === 'help';
}

function isVersionToken(token) {
  return token === '--version' || token === '-V';
}

function defaultRootFlags() {
  return {
    json: false,
    plain: false,
    noInput: false,
    color: 'auto',
    baseURL: '',
    verbose: false
  };
}

function validateOutputFlags(flags) {
  if (flags.json && flags.plain) {
    usage('cannot use --json and --plain together');
  }
}

function parseLeadingRootFlagsLoose(argv) {
  let i = 0;
  const flags = defaultRootFlags();
  while (i < argv.length) {
    const token = argv[i];
    if (token === '--') {
      i += 1;
      break;
    }
    if (!token.startsWith('-')) {
      break;
    }
    if (token === '--json' || token === '-j') {
      flags.json = true;
      i += 1;
      continue;
    }
    if (token === '--plain' || token === '-p') {
      flags.plain = true;
      i += 1;
      continue;
    }
    if (token === '--no-input') {
      flags.noInput = true;
      i += 1;
      continue;
    }
    if (token === '--verbose' || token === '-v') {
      flags.verbose = true;
      i += 1;
      continue;
    }
    const color = readOptionValueLoose(argv, i, '--color');
    if (color) {
      flags.color = color.value;
      i = color.nextIndex;
      continue;
    }
    const baseURL = readOptionValueLoose(argv, i, '--base-url');
    if (baseURL) {
      flags.baseURL = baseURL.value;
      i = baseURL.nextIndex;
      continue;
    }
    return null;
  }
  return {
    flags,
    command: argv[i] || '',
    rest: argv.slice(i + 1)
  };
}

function consumeLeadingRootFlags(argv, inputFlags) {
  const flags = cloneRootFlags(inputFlags);
  let i = 0;
  while (i < argv.length) {
    const token = argv[i];
    if (!token.startsWith('-')) {
      break;
    }
    if (token === '--json' || token === '-j') {
      flags.json = true;
      i += 1;
      continue;
    }
    if (token === '--plain' || token === '-p') {
      flags.plain = true;
      i += 1;
      continue;
    }
    if (token === '--no-input') {
      flags.noInput = true;
      i += 1;
      continue;
    }
    if (token === '--verbose' || token === '-v') {
      flags.verbose = true;
      i += 1;
      continue;
    }
    const color = readOptionValueStrict(argv, i, '--color');
    if (color) {
      flags.color = color.value;
      i = color.nextIndex;
      continue;
    }
    const baseURL = readOptionValueStrict(argv, i, '--base-url');
    if (baseURL) {
      flags.baseURL = baseURL.value;
      i = baseURL.nextIndex;
      continue;
    }
    break;
  }
  return { flags, rest: argv.slice(i) };
}

function consumeInlineRootFlags(argv, inputFlags) {
  const flags = cloneRootFlags(inputFlags);
  const rest = [];
  for (let i = 0; i < argv.length; ) {
    const token = argv[i];
    if (token === '--json' || token === '-j') {
      flags.json = true;
      i += 1;
      continue;
    }
    if (token === '--plain' || token === '-p') {
      flags.plain = true;
      i += 1;
      continue;
    }
    if (token === '--no-input') {
      flags.noInput = true;
      i += 1;
      continue;
    }
    if (token === '--verbose' || token === '-v') {
      flags.verbose = true;
      i += 1;
      continue;
    }
    const color = readOptionValueStrict(argv, i, '--color');
    if (color) {
      flags.color = color.value;
      i = color.nextIndex;
      continue;
    }
    const baseURL = readOptionValueStrict(argv, i, '--base-url');
    if (baseURL) {
      flags.baseURL = baseURL.value;
      i = baseURL.nextIndex;
      continue;
    }
    rest.push(token);
    i += 1;
  }
  return { flags, rest };
}

function cloneRootFlags(flags) {
  return {
    json: Boolean(flags && flags.json),
    plain: Boolean(flags && flags.plain),
    noInput: Boolean(flags && flags.noInput),
    color: flags && typeof flags.color === 'string' ? flags.color : 'auto',
    baseURL: flags && typeof flags.baseURL === 'string' ? flags.baseURL : '',
    verbose: Boolean(flags && flags.verbose)
  };
}

function readOptionValueLoose(argv, index, option) {
  const token = argv[index];
  if (token === option) {
    if (index + 1 >= argv.length) {
      return null;
    }
    return { value: argv[index + 1], nextIndex: index + 2 };
  }
  const prefix = `${option}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value === '') {
      return null;
    }
    return { value, nextIndex: index + 1 };
  }
  return null;
}

function readOptionValueStrict(argv, index, option) {
  const token = argv[index];
  if (token === option) {
    if (index + 1 >= argv.length) {
      usage(`${option} requires a value`);
    }
    return { value: argv[index + 1], nextIndex: index + 2 };
  }
  const prefix = `${option}=`;
  if (token.startsWith(prefix)) {
    const value = token.slice(prefix.length);
    if (value === '') {
      usage(`${option} requires a value`);
    }
    return { value, nextIndex: index + 1 };
  }
  return null;
}

function writeJSON(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function prompt(question, options = {}) {
  const rl = options.interface;
  const mask = Boolean(options.mask);
  const text = typeof question === 'string' ? question : '';
  return new Promise((resolve, reject) => {
    if (mask) {
      rl.stdoutMuted = true;
      rl.question('', (answer) => {
        rl.stdoutMuted = false;
        rl.output.write('\n');
        resolve(answer);
      });
      return;
    }
    rl.question(text, (answer) => resolve(answer));
  });
}

async function promptForCredentials() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true
  });

  const originalWrite = rl._writeToOutput;
  rl.stdoutMuted = false;
  rl._writeToOutput = function _writeToOutput(stringToWrite) {
    if (rl.stdoutMuted) {
      rl.output.write('*');
      return;
    }
    originalWrite.call(rl, stringToWrite);
  };

  try {
    const appID = (await prompt('AppID: ', { interface: rl })).trim();
    process.stdout.write('AppSecret: ');
    const appSecret = (await prompt('', { interface: rl, mask: true })).trim();
    return { appID, appSecret };
  } finally {
    rl.close();
  }
}

function resolveKeyringBackendInfo(cfg) {
  const envBackend = normalizeBackend(process.env[KEYRING_BACKEND_ENV]);
  if (envBackend) {
    return { value: envBackend, source: 'env' };
  }
  const configBackend = normalizeBackend(cfg.keyring_backend);
  if (configBackend) {
    return { value: configBackend, source: 'config' };
  }
  return { value: BACKEND_FILE, source: 'node-default' };
}

function normalizeBackend(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.trim().toLowerCase();
  if (!VALID_BACKENDS.has(normalized)) {
    return '';
  }
  return normalized;
}

function readNodeConfig() {
  const parsed = readJSONFile(nodeConfigPath(), {});
  return {
    app_id: typeof parsed.app_id === 'string' ? parsed.app_id : '',
    name: typeof parsed.name === 'string' ? parsed.name : '',
    keyring_backend: normalizeBackend(parsed.keyring_backend)
  };
}

function writeNodeConfig(cfg) {
  const payload = {
    app_id: typeof cfg.app_id === 'string' ? cfg.app_id : ''
  };
  if (cfg.name) {
    payload.name = cfg.name;
  }
  const backend = normalizeBackend(cfg.keyring_backend);
  if (backend) {
    payload.keyring_backend = backend;
  }
  writeJSONFile(nodeConfigPath(), payload);
}

function readNodeSecrets() {
  const parsed = readJSONFile(nodeSecretsPath(), {});
  const appSecrets = {};
  if (isRecord(parsed.app_secrets)) {
    for (const [key, value] of Object.entries(parsed.app_secrets)) {
      if (typeof value === 'string') {
        appSecrets[key] = value;
      }
    }
  }

  const accessTokens = {};
  if (isRecord(parsed.access_tokens)) {
    for (const [key, value] of Object.entries(parsed.access_tokens)) {
      if (isRecord(value) && typeof value.token === 'string') {
        accessTokens[key] = {
          token: value.token,
          expires_at: typeof value.expires_at === 'string' ? value.expires_at : ''
        };
      }
    }
  }

  return {
    app_secrets: appSecrets,
    access_tokens: accessTokens
  };
}

function writeNodeSecrets(secrets) {
  const payload = {
    app_secrets: isRecord(secrets.app_secrets) ? secrets.app_secrets : {},
    access_tokens: isRecord(secrets.access_tokens) ? secrets.access_tokens : {}
  };
  writeJSONFile(nodeSecretsPath(), payload);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nodeConfigPath() {
  return path.join(nodeConfigDir(), 'config.json');
}

function nodeSecretsPath() {
  return path.join(nodeConfigDir(), 'secrets.json');
}

function nodeConfigDir() {
  const override = process.env[NODE_CONFIG_DIR_ENV];
  if (typeof override === 'string' && override.trim() !== '') {
    return path.resolve(expandHomeDir(override.trim()));
  }
  return path.join(userConfigDir(), 'node-wxcli');
}

function userConfigDir() {
  const home = os.homedir();
  if (!home) {
    throw new CliError(1, 'failed to resolve home directory');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support');
  }
  if (process.env.XDG_CONFIG_HOME) {
    return process.env.XDG_CONFIG_HOME;
  }
  return path.join(home, '.config');
}

function writeJSONFile(filePath, value) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const body = `${JSON.stringify(value, null, 2)}\n`;
  try {
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw new CliError(1, `write ${filePath}: ${err.message}`);
  }
}

function readJSONFile(filePath, fallbackValue) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return fallbackValue;
    }
    throw new CliError(1, `read ${filePath}: ${err.message}`);
  }

  try {
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return fallbackValue;
    }
    return parsed;
  } catch (err) {
    throw new CliError(1, `parse ${filePath}: ${err.message}`);
  }
}

function ensureDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  } catch (err) {
    throw new CliError(1, `ensure dir ${dirPath}: ${err.message}`);
  }
}

function expandHomeDir(inputPath) {
  if (inputPath === '~') {
    return os.homedir();
  }
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function safePath(pathFn) {
  try {
    return pathFn();
  } catch {
    return 'unavailable';
  }
}

function runGoCore(coreArgs) {
  const localBinary = path.join(rootDir, 'bin', 'wxcli');
  if (isExecutable(localBinary)) {
    runCommand(localBinary, coreArgs, rootDir);
    return;
  }

  const goMainDir = path.join(rootDir, 'src', 'cmd', 'wxcli');
  if (!fs.existsSync(goMainDir)) {
    process.stderr.write('node-wxcli: Go core entrypoint is missing: ./src/cmd/wxcli\n');
    process.stderr.write('node-wxcli: Placeholder mode only. Restore source files to enable core commands.\n');
    process.exit(2);
  }

  if (!hasGoRuntime()) {
    process.stderr.write('node-wxcli: Go runtime is required to run core commands.\n');
    process.stderr.write('node-wxcli: Install Go 1.24+ (or provide ./bin/wxcli) and retry.\n');
    process.exit(127);
  }

  runCommand('go', ['run', './src/cmd/wxcli', ...coreArgs], rootDir);
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function runCommand(command, commandArgs, cwd) {
  const result = spawnSync(command, commandArgs, {
    cwd,
    stdio: 'inherit',
    env: process.env
  });

  if (result.error) {
    process.stderr.write(`node-wxcli: failed to start core command: ${result.error.message}\n`);
    process.exit(1);
  }

  process.exit(typeof result.status === 'number' ? result.status : 1);
}

function hasGoRuntime() {
  if (goRuntimeAvailableCache !== null) {
    return goRuntimeAvailableCache;
  }
  const goCheck = spawnSync('go', ['version'], {
    cwd: rootDir,
    stdio: 'ignore'
  });
  goRuntimeAvailableCache = !goCheck.error && goCheck.status === 0;
  return goRuntimeAvailableCache;
}
