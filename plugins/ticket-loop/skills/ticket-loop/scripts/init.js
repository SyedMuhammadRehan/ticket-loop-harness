#!/usr/bin/env node
// Write a starter profile for this repo from what the repo itself shows: its stack, its test
// command, its default branch, its ticket host. Every value is a guess to review, and the output
// says which ones it could not make. It never overwrites a profile and never runs mid-run, since
// the profile is the control plane a run is sealed against.
//
// usage: init.js [--dry-run]      run from anywhere inside the repo
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROFILE_REL = path.join('.agents', 'ticket-loop.config.json');
const IGNORES = ['.agents/ticket-runs/', '.claude/hooks/state/'];

function git(root, args) {
  const res = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 15000 });
  return res.status === 0 ? res.stdout.trim() : null;
}

function findRoot(start) {
  let dir = path.resolve(start);
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

// A test excluded in the runner's config passes by not running, so that config needs a person's
// clearance as a manifest does.
const RUNNER_CONFIG = /^((jest|vitest|playwright|cypress|karma)\.config\.[cm]?[jt]s|karma\.conf\.[cm]?js|\.mocharc(\.[a-z]+)?|pytest\.ini|tox\.ini|conftest\.py|dart_test\.yaml|phpunit\.xml(\.dist)?|\.rspec)$/;

function rootFiles(root) {
  try {
    return fs.readdirSync(root);
  } catch {
    return [];
  }
}

function runnerConfigs(root) {
  return rootFiles(root).filter((f) => RUNNER_CONFIG.test(f)).sort();
}

function read(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return null;
  }
}

function openRun(root) {
  const runs = path.join(root, '.agents', 'ticket-runs');
  try {
    return fs
      .readdirSync(runs, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.includes('._old_'))
      .find((e) => fs.existsSync(path.join(runs, e.name, 'budget.json')) && !fs.existsSync(path.join(runs, e.name, 'closed.json')));
  } catch {
    return null;
  }
}

// One stack per repo; the first manifest found wins and the others are reported.
function detectStack(root) {
  const found = [];
  const pubspec = read(root, 'pubspec.yaml');
  if (pubspec !== null) {
    const flutter = /^\s*flutter\s*:\s*$|sdk:\s*flutter/m.test(pubspec);
    found.push({
      stack: flutter ? 'flutter' : 'dart',
      verify: {
        analyze: 'dart analyze',
        test: flutter ? 'flutter test' : 'dart test',
        pubGet: flutter ? 'flutter pub get' : 'dart pub get',
        codegen: /build_runner/.test(pubspec) ? 'dart run build_runner build --delete-conflicting-outputs' : null,
      },
      extensions: ['.dart'],
      exclude: '\\.(g|freezed|gr|config|gen)\\.dart$',
      postEdit: { format: 'dart format {file}', analyze: 'dart analyze {file}' },
      riskPaths: ['pubspec.yaml', 'pubspec.lock'],
      deps: { dir: '.dart_tool', lockfile: 'pubspec.lock' },
    });
  }
  const pkgText = read(root, 'package.json');
  if (pkgText !== null) {
    let scripts = {};
    try {
      scripts = JSON.parse(pkgText).scripts || {};
    } catch {
      scripts = {};
    }
    const hasTest = typeof scripts.test === 'string' && !/no test specified/.test(scripts.test);
    // null with no lockfile: `npm ci` refuses to run without one.
    const lock = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].find((f) => read(root, f) !== null) || null;
    const runner = lock === 'pnpm-lock.yaml' ? 'pnpm' : lock === 'yarn.lock' ? 'yarn' : 'npm';
    let hasDeps = false;
    try {
      const pkg = JSON.parse(pkgText);
      hasDeps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
    } catch {
      hasDeps = false;
    }
    const install = !lock ? (hasDeps ? 'npm install' : null) : runner === 'npm' ? 'npm ci' : `${runner} install --frozen-lockfile`;
    found.push({
      stack: 'node',
      verify: {
        analyze: scripts.lint ? `${runner} run lint` : scripts.typecheck ? `${runner} run typecheck` : null,
        test: hasTest ? `${runner} test` : null,
        pubGet: install,
        codegen: null,
      },
      inferred: [
        ...(lock || !hasDeps ? [] : ['no lockfile found, so verify.pubGet is npm install; commit a lockfile and switch to npm ci so every run installs the same tree']),
        ...(/"workspaces"/.test(pkgText) || ['pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'lerna.json'].some((f) => read(root, f) !== null) ? ['this is a workspace root, so verify.test runs every package; narrow it if a ticket only ever touches one'] : []),
      ],
      extensions: ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'],
      exclude: '\\.d\\.ts$',
      postEdit: null,
      riskPaths: lock ? ['package.json', lock] : ['package.json'],
      deps: { dir: 'node_modules', lockfile: lock },
    });
  }
  const pyproject = read(root, 'pyproject.toml');
  const requirements = read(root, 'requirements.txt');
  if (pyproject !== null || requirements !== null || read(root, 'setup.py') !== null) {
    const text = `${pyproject || ''}\n${requirements || ''}`;
    const ruff = /\bruff\b/.test(text);
    const pytest = /\bpytest\b/.test(text);
    const hasTestsDir = fs.existsSync(path.join(root, 'tests'));
    // pip install runs at every run's start against whatever pip is first on PATH, so it is only
    // proposed when the repo declares something to install.
    const declaresDeps = /^\s*dependencies\s*=\s*\[\s*["']/m.test(pyproject || '') || read(root, 'setup.py') !== null;
    found.push({
      stack: 'python',
      verify: {
        analyze: ruff ? 'ruff check .' : null,
        test: pytest ? 'pytest -q' : hasTestsDir ? 'python -m unittest discover' : null,
        pubGet: requirements !== null ? 'pip install -r requirements.txt' : /^\[tool\.poetry/m.test(pyproject || '') ? 'poetry install' : declaresDeps ? 'pip install -e .' : null,
        codegen: null,
      },
      inferred: !pytest && hasTestsDir ? ['verify.test was inferred from the tests/ folder (unittest); confirm it runs, e.g. py -m on Windows'] : [],
      extensions: ['.py'],
      exclude: null,
      postEdit: ruff ? { format: 'ruff format {file}', analyze: 'ruff check {file}' } : null,
      riskPaths: ['pyproject.toml', 'requirements*.txt', '**/migrations/**'],
      deps: { dir: null, lockfile: null },
    });
  }
  if (read(root, 'go.mod') !== null) {
    found.push({
      stack: 'go',
      verify: { analyze: 'go vet ./...', test: 'go test ./...', pubGet: 'go mod download', codegen: null },
      extensions: ['.go'],
      exclude: null,
      postEdit: { format: 'gofmt -w {file}', analyze: null },
      riskPaths: ['go.mod', 'go.sum'],
      deps: { dir: null, lockfile: null },
    });
  }
  return [...found, ...moreStacks(root)];
}

// The stacks whose commands follow from the manifest alone. A command is left null where the repo
// does not say which tool it uses.
function moreStacks(root) {
  const found = [];
  const has = (rel) => read(root, rel) !== null;
  const names = rootFiles(root);
  const add = (stack, verify, extensions, riskPaths, rest = {}) => found.push({ stack, verify: { analyze: null, test: null, pubGet: null, codegen: null, ...verify }, extensions, exclude: null, postEdit: null, riskPaths, deps: { dir: null, lockfile: null }, ...rest });

  if (has('Cargo.toml')) {
    add('rust', { analyze: 'cargo check --all-targets', test: 'cargo test', pubGet: 'cargo fetch' }, ['.rs'], ['Cargo.toml', 'Cargo.lock'], { postEdit: { format: 'rustfmt {file}' } });
  }
  const gradleFile = ['build.gradle.kts', 'build.gradle', 'settings.gradle.kts', 'settings.gradle'].find(has);
  if (gradleFile) {
    const gradle = has('gradlew') ? './gradlew' : 'gradle';
    const text = ['build.gradle.kts', 'build.gradle', 'app/build.gradle.kts', 'app/build.gradle'].map((f) => read(root, f) || '').join('\n');
    const android = /com\.android\.(application|library)|\bandroid\s*\{/.test(text);
    add(
      android ? 'android' : 'gradle',
      android ? { analyze: `${gradle} lintDebug`, test: `${gradle} testDebugUnitTest` } : { test: `${gradle} test` },
      ['.kt', '.java', '.kts', '.gradle'],
      ['**/build.gradle', '**/build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle/**'],
      { inferred: gradle === './gradlew' ? ['verify.test starts with ./gradlew; on Windows outside Git Bash it is gradlew.bat'] : [] }
    );
  }
  if (has('pom.xml')) {
    add('maven', { test: `${has('mvnw') ? './mvnw' : 'mvn'} -q test` }, ['.java', '.kt'], ['**/pom.xml']);
  }
  if (names.some((f) => /\.(sln|slnx|csproj|fsproj)$/i.test(f))) {
    add('dotnet', { analyze: 'dotnet build', test: 'dotnet test', pubGet: 'dotnet restore' }, ['.cs', '.fs'], ['**/*.csproj', '**/*.fsproj', '*.sln', 'Directory.Packages.props', '**/Migrations/**']);
  }
  const gemfile = read(root, 'Gemfile');
  if (gemfile !== null) {
    const rspec = /\brspec\b/.test(gemfile) || has('.rspec');
    add(
      'ruby',
      { analyze: /\brubocop\b/.test(gemfile) ? 'bundle exec rubocop' : null, test: rspec ? 'bundle exec rspec' : has('Rakefile') ? 'bundle exec rake test' : null, pubGet: 'bundle install' },
      ['.rb'],
      ['Gemfile', 'Gemfile.lock', 'db/migrate/**']
    );
  }
  const composer = read(root, 'composer.json');
  if (composer !== null) {
    let scripts = {};
    try {
      scripts = JSON.parse(composer).scripts || {};
    } catch {
      scripts = {};
    }
    const test = scripts.test ? 'composer test' : /"pestphp\/pest"/.test(composer) ? 'vendor/bin/pest' : /"phpunit\/phpunit"/.test(composer) ? 'vendor/bin/phpunit' : null;
    add(
      'php',
      { analyze: /"phpstan\/phpstan"/.test(composer) ? 'vendor/bin/phpstan analyse' : null, test, pubGet: 'composer install' },
      ['.php'],
      ['composer.json', 'composer.lock', 'database/migrations/**'],
      { deps: { dir: 'vendor', lockfile: has('composer.lock') ? 'composer.lock' : null } }
    );
  }
  const mix = read(root, 'mix.exs');
  if (mix !== null) {
    add(
      'elixir',
      { analyze: /:credo\b/.test(mix) ? 'mix credo' : 'mix compile --warnings-as-errors', test: 'mix test', pubGet: 'mix deps.get' },
      ['.ex', '.exs'],
      ['mix.exs', 'mix.lock', 'priv/repo/migrations/**'],
      { postEdit: { format: 'mix format {file}' } }
    );
  }
  if (has('Package.swift')) {
    add('swift', { analyze: 'swift build', test: 'swift test', pubGet: 'swift package resolve' }, ['.swift'], ['Package.swift', 'Package.resolved']);
  }
  if (has('CMakeLists.txt')) {
    add(
      'cmake',
      { test: 'ctest --test-dir build --output-on-failure', pubGet: 'cmake -S . -B build', codegen: 'cmake --build build' },
      ['.c', '.cc', '.cpp', '.cxx', '.h', '.hpp'],
      ['**/CMakeLists.txt'],
      { inferred: ['verify.test runs ctest over build/, which verify.codegen builds once at the start of a run; a test command that builds first catches a change that does not compile'] }
    );
  }
  if (names.some((f) => f.endsWith('.tf'))) {
    const tests = names.some((f) => f.endsWith('.tftest.hcl')) || fs.existsSync(path.join(root, 'tests'));
    add(
      'terraform',
      { analyze: 'terraform validate', test: tests ? 'terraform test' : null, pubGet: 'terraform init -backend=false' },
      ['.tf', '.hcl'],
      ['**/*.tfstate', '**/*.tfvars', '**/backend.tf', '.terraform.lock.hcl'],
      { postEdit: { format: 'terraform fmt {file}' } }
    );
  }
  return found;
}

// Folders a monorepo keeps its packages in, beside the repo's own top-level folders.
const PACKAGE_PARENTS = ['apps', 'packages', 'services', 'libs', 'modules', 'crates'];
const SKIPPED_FOLDERS = /^(\.|node_modules$|vendor$|build$|dist$|target$|out$|bin$|obj$)/;
const MAX_PACKAGES = 8;

function packageFolders(root) {
  const folders = (rel) => {
    try {
      return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIPPED_FOLDERS.test(e.name)).map((e) => (rel ? `${rel}/${e.name}` : e.name));
    } catch {
      return [];
    }
  };
  const top = folders('');
  return [...top, ...top.filter((d) => PACKAGE_PARENTS.includes(d)).flatMap(folders)].sort();
}

// The packages of a repo whose root has no manifest of its own, each with the stack found there.
function packageStacks(root) {
  return packageFolders(root)
    .map((rel) => ({ rel, stack: detectStack(path.join(root, rel))[0] }))
    .filter((p) => p.stack)
    .slice(0, MAX_PACKAGES);
}

// One command that runs each package's own, in its folder. `cd` and `&&` read the same in cmd.exe and sh.
function inEach(packages, key) {
  const steps = packages.filter((p) => p.stack.verify[key]);
  if (!steps.length) return null;
  return steps.map((p) => `cd ${p.rel} && ${p.stack.verify[key]} && cd ${p.rel.split('/').map(() => '..').join('/')}`).join(' && ').replace(/ && cd [./]+$/, '');
}

function combined(packages) {
  return {
    stack: [...new Set(packages.map((p) => p.stack.stack))].join('+'),
    verify: Object.fromEntries(['analyze', 'test', 'pubGet', 'codegen'].map((key) => [key, inEach(packages, key)])),
    extensions: [...new Set(packages.flatMap((p) => p.stack.extensions))],
    exclude: null,
    postEdit: null,
    riskPaths: [...new Set(packages.flatMap((p) => p.stack.riskPaths.map((g) => (g.startsWith('**/') ? g : `${p.rel}/${g}`))))],
    deps: { dir: null, lockfile: null },
    inferred: [
      `no manifest at the repo root, so the commands visit each package found: ${packages.map((p) => `${p.rel} (${p.stack.stack})`).join(', ')}`,
      ...packages.filter((p) => !p.stack.verify.test).map((p) => `${p.rel} names no test command, so verify.test leaves it out`),
      'every criterion\'s run: line starts with cd <package> && and then that package\'s test command',
    ],
  };
}

function defaultBranch(root) {
  const remote = git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (remote) return remote.replace(/^origin\//, '');
  for (const name of ['main', 'master', 'develop']) {
    if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null) return name;
  }
  return git(root, ['branch', '--show-current']) || 'main';
}

function ticketSource(root) {
  const url = git(root, ['remote', 'get-url', 'origin']) || '';
  if (/github\.com/i.test(url)) return { source: 'github', note: null };
  if (/gitlab/i.test(url)) return { source: 'gitlab', note: null };
  if (/bitbucket/i.test(url)) return { source: 'manual', note: 'the remote is Bitbucket, which is not a ticket source yet; set jira if the tickets live there' };
  return { source: 'manual', note: url ? null : 'no origin remote, so tickets are pasted in (manual)' };
}

function buildProfile(root) {
  let stacks = detectStack(root);
  const packages = stacks.length === 0 ? packageStacks(root) : [];
  if (packages.length) stacks = [combined(packages)];
  if (stacks.length === 0) return { error: 'no manifest of a stack this knows was found at the repo root (Dart, Node, Python, Go, Rust, Gradle, Maven, .NET, Ruby, PHP, Elixir, Swift, CMake, Terraform); copy a profile from config.example.json and set verify.test by hand' };
  const s = stacks[0];
  const base = defaultBranch(root);
  const ticket = ticketSource(root);
  const stopGate = { extensions: s.extensions, mode: 'full', worktrees: 'run', baseRef: base, timeoutMs: 300000 };
  if (s.exclude) stopGate.exclude = s.exclude;
  const hooks = { stopGate };
  if (s.postEdit) hooks.postEdit = { extensions: s.extensions, ...(s.exclude ? { exclude: s.exclude } : {}), ...Object.fromEntries(Object.entries(s.postEdit).filter(([, v]) => v)) };
  const profile = {
    stack: s.stack,
    ticketSource: ticket.source,
    designSource: 'none',
    verify: s.verify,
    riskPaths: [...s.riskPaths, ...runnerConfigs(root)],
    worktreePrefix: `../${path.basename(root)}-ticket-`,
    memoryFile: '.agents/ticket-loop-memory.md',
    deps: s.deps,
    attribution: { commitTrailer: null },
    hooks,
  };
  const review = [];
  const elsewhere = packages.length ? [] : packageStacks(root).filter((p) => p.stack.stack !== s.stack);
  if (elsewhere.length) review.push(`other stacks sit in subfolders and are not in verify.test: ${elsewhere.map((p) => `${p.rel} (${p.stack.stack})`).join(', ')}; add their commands if tickets touch them`);
  if (stacks.length > 1) review.push(`several stacks found (${stacks.map((x) => x.stack).join(', ')}); the profile uses ${s.stack}`);
  if (s.verify.test === null) review.push('verify.test could not be found; set it before the first run');
  if (s.verify.analyze === null) review.push('verify.analyze could not be found; optional, but set the repo\'s linter or type checker if it has one');
  review.push(...(s.inferred || []));
  if (s.verify.pubGet) {
    const global = /^pip /.test(s.verify.pubGet) ? '; point it at a virtualenv if it would touch a global install' : '';
    review.push(`verify.pubGet (${s.verify.pubGet}) runs at the start of every run${global}`);
  }
  review.push('commit the profile and the .gitignore change to your default branch: runs work in a worktree cut from it, and the team shares one profile');
  if (ticket.note) review.push(ticket.note);
  review.push(`baseRef is ${base}; change it if tickets branch from somewhere else`);
  review.push('riskPaths holds only dependency manifests and test-runner config; add auth, API contracts and migrations for this repo');
  return { profile, review };
}

function ensureIgnored(root, dryRun) {
  const added = [];
  for (const entry of IGNORES) {
    const res = spawnSync('git', ['-C', root, 'check-ignore', '-q', `${entry}probe`], { timeout: 15000 });
    if (res.status !== 0) added.push(entry);
  }
  if (added.length && !dryRun) {
    const file = path.join(root, '.gitignore');
    const existing = read(root, '.gitignore') || '';
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(file, `${sep}# ticket-loop run state\n${added.join('\n')}\n`);
  }
  return added;
}

const USAGE = 'usage: init.js [--dry-run]\n  writes .agents/ticket-loop.config.json from this repo and gitignores run state;\n  --dry-run prints what it would write and changes nothing';

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === '--help' || a === '-h')) {
    console.log(USAGE);
    return;
  }
  const unknown = args.filter((a) => a !== '--dry-run');
  if (unknown.length) {
    console.error(`init: unknown argument ${unknown[0]}\n${USAGE}`);
    process.exit(2);
  }
  const dryRun = args.includes('--dry-run');
  const root = findRoot(process.cwd());
  if (!root) {
    console.error('init: not inside a git repository');
    process.exit(1);
  }
  const target = path.join(root, PROFILE_REL);
  if (fs.existsSync(target)) {
    console.error(`init: ${target} already exists — edit it rather than regenerate it; doctor.js reports what is wrong with it`);
    process.exit(1);
  }
  const run = openRun(root);
  if (run) {
    console.error(`init: ticket run ${run.name} is open, and the profile is frozen while a run is active`);
    process.exit(1);
  }
  const built = buildProfile(root);
  if (built.error) {
    console.error(`init: ${built.error}`);
    process.exit(1);
  }
  const text = JSON.stringify(built.profile, null, 2) + '\n';
  const ignored = ensureIgnored(root, dryRun);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  console.log(`${dryRun ? 'would write' : 'wrote'} ${target}:\n${text}`);
  if (ignored.length) console.log(`${dryRun ? 'would add' : 'added'} to .gitignore: ${ignored.join(' ')}`);
  console.log(`review before the first run:\n${built.review.map((r) => `  - ${r}`).join('\n')}`);
}

if (require.main === module) main();
module.exports = { buildProfile, detectStack, findRoot, openRun, ensureIgnored, PROFILE_REL };
