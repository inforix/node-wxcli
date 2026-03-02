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
    '  node-wxcli core [wxcli args...]',
    '  node-wxcli [wxcli args...]',
    '',
    'Root Flags:',
    '  -j, --json      Output JSON',
    '  -p, --plain     Output plain key=value lines when supported',
    '  --no-input      Never prompt; fail instead',
    '  --base-url URL  Compatibility flag (forwarded in core mode)',
    '  --color MODE    Compatibility flag (forwarded in core mode)',
    '  -v, --verbose   Compatibility flag (forwarded in core mode)',
    '',
    'Node-native parity (stage-2):',
    '  auth set/login/status/clear/keyring',
    '  config path',
    '',
    'Node-mode storage:',
    `  config:  ${nodeConfig}`,
    `  secrets: ${nodeSecrets}`,
    '',
    'Examples:',
    '  node-wxcli auth set --appid APPID --appsecret SECRET',
    '  node-wxcli auth status --json',
    '  node-wxcli config path',
    '  node-wxcli core --help',
    '',
    'Notes:',
    '  - Non-native commands are forwarded to the Go core CLI.',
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

  const goCheck = spawnSync('go', ['version'], {
    cwd: rootDir,
    stdio: 'ignore'
  });

  if (goCheck.error || goCheck.status !== 0) {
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
