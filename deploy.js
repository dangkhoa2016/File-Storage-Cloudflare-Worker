#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root_dir = path.dirname(fileURLToPath(import.meta.url));
const template_placeholder_pattern = /__([A-Z0-9_]+)__/g;
const direct_config_by_env = {
  dev: 'wrangler.dev.jsonc'
};
const templated_deploy_by_env = {
  staging: {
    template_file_name: 'wrangler.staging.template.jsonc',
    generated_file_name: 'wrangler.staging.jsonc',
    env_file_name: '.env.staging',
    example_file_name: '.env.staging.example'
  },
  prod: {
    template_file_name: 'wrangler.prod.template.jsonc',
    generated_file_name: 'wrangler.prod.jsonc',
    env_file_name: '.env.production',
    example_file_name: '.env.production.example'
  }
};

function print_help() {
  console.log(`Usage: node deploy.js [options] [-- <wrangler deploy args>]

Options:
  --env, -e <dev|staging|prod>  Select deployment environment
  --dry-run[=true|false]        Dry-run is enabled by default; use --dry-run=false to deploy for real
  --render-only                 Render the generated Wrangler config file and exit
  --print-only                  Print the resolved deployment command and exit
  --help, -h                    Show this help

If --env is omitted, deploy.js infers the environment from the current git branch:
  main/master  -> prod
  staging/stag -> staging
  everything else -> dev

Staging and production deploys render config from template placeholders using
their real env files (.env.staging / .env.production). The .example files are
only committed references for teammates.`);
}

function parse_boolean_flag(value, flag_name) {
  const normalized = String(value ?? '').trim().toLowerCase();

  if (normalized === '' || ['true', '1', 'yes', 'on'].includes(normalized))
    return true;

  if (['false', '0', 'no', 'off'].includes(normalized))
    return false;

  throw new Error(`Invalid value for ${flag_name}: ${value}`);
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
    env_name: null,
    dry_run: true,
    render_only: false,
    print_only: false,
    passthrough_args: []
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    if (arg === '--') {
      result.passthrough_args.push(...argv.slice(index + 1));
      break;
    }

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

    if (arg === '--dry-run') {
      const next_arg = argv[index + 1];

      if (!next_arg || next_arg.startsWith('--')) {
        result.dry_run = true;
        continue;
      }

      result.dry_run = parse_boolean_flag(next_arg, '--dry-run');
      index++;
      continue;
    }

    if (arg.startsWith('--dry-run=')) {
      result.dry_run = parse_boolean_flag(arg.slice('--dry-run='.length), '--dry-run');
      continue;
    }

    if (arg === '--no-dry-run') {
      result.dry_run = false;
      continue;
    }

    if (arg === '--render-only') {
      result.render_only = true;
      continue;
    }

    if (arg === '--print-only') {
      result.print_only = true;
      continue;
    }

    if (arg === '--config' || arg === '--env-file')
      throw new Error(`${arg} is managed by deploy.js. Use --env to pick the config.`);

    result.passthrough_args.push(arg);
  }

  return result;
}

function get_current_branch() {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: root_dir,
      encoding: 'utf8'
    }).trim();
  } catch {
    return null;
  }
}

function infer_env_from_branch(branch_name) {
  switch (branch_name) {
    case 'main':
    case 'master':
    case 'production':
      return 'prod';
    case 'staging':
    case 'stag':
      return 'staging';
    default:
      return 'dev';
  }
}

function resolve_direct_config_file(env_name) {
  const file_name = direct_config_by_env[env_name];

  if (!file_name)
    throw new Error(`No direct Wrangler config is defined for environment "${env_name}".`);

  if (!fs.existsSync(path.join(root_dir, file_name)))
    throw new Error(`Missing Wrangler config file ${file_name}.`);

  return file_name;
}

function parse_env_file(file_path) {
  const env = {};
  const lines = fs.readFileSync(file_path, 'utf8').split(/\r?\n/);

  for (const raw_line of lines) {
    const trimmed_line = raw_line.trim();

    if (!trimmed_line || trimmed_line.startsWith('#'))
      continue;

    const separator_index = trimmed_line.indexOf('=');

    if (separator_index === -1)
      continue;

    const key = trimmed_line.slice(0, separator_index).trim();
    const value = trimmed_line.slice(separator_index + 1).trim();

    env[key] = value;
  }

  return env;
}

function get_scalar_env_values(env) {
  return Object.fromEntries(
    Object.entries(env)
      .filter(([, value]) => value !== null && typeof value !== 'function' && typeof value !== 'object')
      .map(([key, value]) => [key, String(value)])
  );
}

function escape_json_string(value) {
  return JSON.stringify(String(value)).slice(1, -1);
}

function collect_unresolved_placeholder_names(content) {
  return [...new Set(content.matchAll(template_placeholder_pattern).map(([, name]) => name))];
}

async function load_template_values({ template_file_name, env_file_name, example_file_name }) {
  const config_path = path.join(root_dir, template_file_name);
  const env_path = path.join(root_dir, env_file_name);

  if (!fs.existsSync(config_path))
    throw new Error(`Missing template config ${template_file_name}.`);

  if (!fs.existsSync(env_path)) {
    throw new Error(
      `Missing ${env_file_name}. Create it from ${example_file_name} and fill in the real values before deploy.`
    );
  }

  const proxy = await getPlatformProxy({
    configPath: config_path,
    envFiles: [env_file_name],
    remoteBindings: false
  });

  try {
    const env_values = {
      ...parse_env_file(env_path),
      ...get_scalar_env_values(proxy.env)
    };

    if (!env_values.PREVIEW_KV_NAMESPACE_ID && env_values.KV_NAMESPACE_ID)
      env_values.PREVIEW_KV_NAMESPACE_ID = env_values.KV_NAMESPACE_ID;

    return env_values;
  } finally {
    await proxy.dispose();
  }
}

function render_template(template_content, replacement_values) {
  return template_content.replace(template_placeholder_pattern, (match, placeholder_name) => {
    const replacement = replacement_values[placeholder_name];

    if (replacement === undefined || replacement === null)
      return match;

    return escape_json_string(replacement);
  });
}

function assert_placeholder_free_content(content, config_file_name, env_name) {
  if (env_name === 'dev')
    return;

  const unresolved_placeholder_names = collect_unresolved_placeholder_names(content);

  if (unresolved_placeholder_names.length === 0)
    return;

  const unresolved_lines = content
    .split('\n')
    .map((line, index) => ({ line, line_number: index + 1 }))
    .filter(({ line }) => collect_unresolved_placeholder_names(line).length > 0)
    .map(({ line, line_number }) => `  L${line_number}: ${line.trim()}`)
    .join('\n');

  throw new Error(
    `Config ${config_file_name} still contains unresolved placeholders and is not ready for ${env_name} deploy:\n${unresolved_lines}`
  );
}

function assert_placeholder_free(config_file_name, env_name) {
  const config_path = path.join(root_dir, config_file_name);
  const content = fs.readFileSync(config_path, 'utf8');
  assert_placeholder_free_content(content, config_file_name, env_name);
}

async function prepare_deploy_config({ env_name, print_only }) {
  if (env_name === 'dev') {
    const config_file_name = resolve_direct_config_file(env_name);

    return {
      config_file_name,
      source_file_name: config_file_name,
      example_file_name: null,
      generated_config: false,
      rendered_content: null
    };
  }

  const settings = templated_deploy_by_env[env_name];

  if (!settings)
    throw new Error(`No deploy template settings are defined for environment "${env_name}".`);

  const template_path = path.join(root_dir, settings.template_file_name);
  const replacement_values = await load_template_values(settings);
  const template_content = fs.readFileSync(template_path, 'utf8');
  const rendered_content = render_template(template_content, replacement_values);

  assert_placeholder_free_content(rendered_content, settings.generated_file_name, env_name);

  if (!print_only)
    fs.writeFileSync(path.join(root_dir, settings.generated_file_name), rendered_content);

  return {
    config_file_name: settings.generated_file_name,
    source_file_name: settings.template_file_name,
    env_file_name: settings.env_file_name,
    example_file_name: settings.example_file_name,
    generated_config: !print_only,
    rendered_content
  };
}

function get_wrangler_bin_path() {
  const wrangler_package_path = require.resolve('wrangler/package.json');
  return path.join(path.dirname(wrangler_package_path), 'bin', 'wrangler.js');
}

function print_summary({
  env_name,
  branch_name,
  config_file_name,
  source_file_name,
  env_file_name,
  example_file_name,
  dry_run,
  passthrough_args,
  generated_config
}) {
  console.log('\nWrangler deploy configuration');
  console.log(`  env: ${env_name}`);
  console.log(`  branch: ${branch_name ?? '(unavailable)'}`);
  console.log(`  config: ${config_file_name}`);
  console.log(`  env-file: ${env_file_name}`);
  console.log(`  mode: ${dry_run ? 'dry-run' : 'deploy'}`);

  if (source_file_name !== config_file_name)
    console.log(`  template: ${source_file_name}`);

  if (example_file_name)
    console.log(`  example: ${example_file_name}`);

  if (generated_config)
    console.log(`  generated: ${config_file_name} was rendered from ${source_file_name}`);

  if (passthrough_args.length > 0)
    console.log(`  passthrough: ${passthrough_args.join(' ')}`);

  console.log();
}

function run_wrangler_deploy({ config_file_name, dry_run, passthrough_args }) {
  const wrangler_cli_path = get_wrangler_bin_path();
  const args = [
    wrangler_cli_path,
    'deploy',
    '--config',
    config_file_name,
    ...passthrough_args
  ];

  if (dry_run)
    args.push('--dry-run');

  execFileSync(process.execPath, args, {
    cwd: root_dir,
    stdio: 'inherit'
  });
}

async function main() {
  const { env_name: explicit_env_name, dry_run, render_only, print_only, passthrough_args } = parse_cli_args(process.argv.slice(2));
  const branch_name = get_current_branch();
  const env_name = explicit_env_name ?? infer_env_from_branch(branch_name);
  const {
    config_file_name,
    source_file_name,
    env_file_name,
    example_file_name,
    generated_config,
    rendered_content
  } = await prepare_deploy_config({
    env_name,
    print_only
  });

  if (rendered_content !== null) {
    assert_placeholder_free_content(rendered_content, config_file_name, env_name);
  } else {
    assert_placeholder_free(config_file_name, env_name);
  }

  print_summary({
    env_name,
    branch_name,
    config_file_name,
    source_file_name,
    env_file_name,
    example_file_name,
    dry_run,
    passthrough_args,
    generated_config
  });

  if (print_only || render_only)
    return;

  run_wrangler_deploy({ config_file_name, dry_run, passthrough_args });
}

try {
  await main();
} catch (error) {
  console.error(`\nError: ${error.message}`);
  process.exit(1);
}
