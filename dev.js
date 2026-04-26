#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root_dir = path.dirname(fileURLToPath(import.meta.url));
const config_candidates = {
  dev: ['wrangler.dev.jsonc'],
  staging: ['wrangler.staging.jsonc', 'wrangler.staging.template.jsonc'],
  prod: ['wrangler.prod.jsonc', 'wrangler.prod.template.jsonc']
};

function print_help() {
  console.log(`Usage: node dev.js [options] [-- <wrangler dev args>]

Options:
  --env, -e <dev|staging|prod>  Select config environment. Default: dev
  --print-only                  Print resolved config vars and exit
  --help, -h                    Show this help

All other args are forwarded to wrangler dev.`);
}

function normalize_env_name(value) {
  const normalized = String(value ?? '').trim().toLowerCase();

  switch (normalized) {
    case 'dev':
    case 'development':
      return 'dev';
    case 'staging':
    case 'stage':
      return 'staging';
    case 'prod':
    case 'production':
      return 'prod';
    default:
      throw new Error(`Unsupported environment: ${value}`);
  }
}

function parse_cli_args(argv) {
  const result = {
    env_name: 'dev',
    print_only: false,
    passthrough_args: []
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    if (arg === '--help' || arg === '-h') {
      print_help();
      process.exit(0);
    }

    if (arg === '--env' || arg === '-e') {
      const value = argv[index + 1];

      if (!value)
        throw new Error('Missing value for --env');

      result.env_name = normalize_env_name(value);
      index++;
      continue;
    }

    if (arg === '--print-only') {
      result.print_only = true;
      continue;
    }

    if (arg === '--config' || arg === '--env-file')
      throw new Error(`${arg} is managed by dev.js. Use --env to pick the config.`);

    result.passthrough_args.push(arg);
  }

  return result;
}

function resolve_config_file(env_name) {
  const candidates = config_candidates[env_name] ?? [];

  for (const file_name of candidates) {
    if (fs.existsSync(path.join(root_dir, file_name))) {
      return {
        file_name,
        is_fallback: file_name.endsWith('.template.jsonc')
      };
    }
  }

  throw new Error(`No Wrangler config found for environment "${env_name}".`);
}

function is_sensitive_key(key) {
  return /(TOKEN|SECRET|PASSWORD|PRIVATE_KEY|ACCESS_KEY)/i.test(key);
}

function mask_value(key, value) {
  const string_value = String(value);

  if (!is_sensitive_key(key))
    return string_value;

  if (string_value.length <= 8)
    return '***';

  return `${string_value.slice(0, 4)}${'*'.repeat(string_value.length - 8)}${string_value.slice(-4)}`;
}

function get_scalar_entries(env) {
  return Object.entries(env)
    .filter(([, value]) => value !== null && typeof value !== 'function' && typeof value !== 'object')
    .sort(([left_key], [right_key]) => left_key.localeCompare(right_key));
}

function print_config_table({ env_name, config_file_name, entries, used_fallback }) {
  console.log('\nWrangler dev configuration');
  console.log(`  env: ${env_name}`);
  console.log(`  config: ${config_file_name}`);

  if (used_fallback)
    console.log('  note: using template config fallback because the generated config is missing');

  if (entries.length === 0) {
    console.log('\n  (no plain vars loaded)\n');
    return;
  }

  const key_width = Math.max(...entries.map(([key]) => key.length), 10);

  console.log(`\n  ${'KEY'.padEnd(key_width)}  VALUE`);
  console.log(`  ${'-'.repeat(key_width)}  ${'-'.repeat(40)}`);

  for (const [key, value] of entries)
    console.log(`  ${key.padEnd(key_width)}  ${mask_value(key, value)}`);

  console.log();
}

function get_wrangler_bin_path() {
  const wrangler_package_path = require.resolve('wrangler/package.json');
  return path.join(path.dirname(wrangler_package_path), 'bin', 'wrangler.js');
}

function run_wrangler_dev({ config_file_name, passthrough_args }) {
  const wrangler_cli_path = get_wrangler_bin_path();
  const args = [
    wrangler_cli_path,
    'dev',
    '--config',
    config_file_name,
    ...passthrough_args
  ];

  execFileSync(process.execPath, args, {
    cwd: root_dir,
    stdio: 'inherit'
  });
}

async function main() {
  const { env_name, print_only, passthrough_args } = parse_cli_args(process.argv.slice(2));
  const { file_name: config_file_name, is_fallback } = resolve_config_file(env_name);
  const config_path = path.join(root_dir, config_file_name);
  const proxy = await getPlatformProxy({
    configPath: config_path,
    remoteBindings: false
  });

  try {
    const entries = get_scalar_entries(proxy.env);
    print_config_table({ env_name, config_file_name, entries, used_fallback: is_fallback });
  } finally {
    await proxy.dispose();
  }

  if (print_only)
    return;

  run_wrangler_dev({ config_file_name, passthrough_args });
}

main().catch((error) => {
  console.error(`\nError: ${error.message}`);
  process.exit(1);
});
