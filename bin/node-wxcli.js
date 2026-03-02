#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const pkg = loadPackageJSON();
const args = process.argv.slice(2);

if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
  printHelp();
  process.exit(0);
}

if (args[0] === '--version' || args[0] === '-V') {
  process.stdout.write(`${pkg.version || '0.0.0'}\n`);
  process.exit(0);
}

if (args[0] === 'core') {
  runGoCore(args.slice(1));
} else {
  runGoCore(args);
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

  const lines = [
    `${name} v${version}`,
    '',
    'Node CLI wrapper for wxcli Go core.',
    '',
    'Usage:',
    '  node-wxcli --help',
    '  node-wxcli --version',
    '  node-wxcli core [wxcli args...]',
    '  node-wxcli [wxcli args...]',
    '',
    'Examples:',
    '  node-wxcli core --help',
    '  node-wxcli auth status --json',
    '',
    'Notes:',
    '  - Non-wrapper arguments are forwarded to the Go core CLI.',
    '  - Uses ./bin/wxcli when available, otherwise runs go run ./src/cmd/wxcli.',
    '  - Go toolchain is required when ./bin/wxcli is not present.'
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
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
