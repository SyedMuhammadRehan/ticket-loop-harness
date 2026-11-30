'use strict';
// A green suite proves nothing about a stray console.log or a committed credential, so the stop
// gate checks the diff as well as the exit code. These cases are the ones that decide whether
// the check is worth having: what it catches, and what it must not.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { HOOKS_DIR } = require('./helpers.js');

const { scanDiff, addedLines } = require(path.join(HOOKS_DIR, 'hygiene.js'));

function diff(file, added, removed = []) {
  const body = [...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${removed.length || 1} +1,${added.length} @@\n${body}`;
}

test('a console.log on an added line is reported', () => {
  const found = scanDiff(diff('src/app.js', ['console.log("here");']));
  assert.strictEqual(found.length, 1, JSON.stringify(found));
  assert.strictEqual(found[0].kind, 'debug');
  assert.strictEqual(found[0].file, 'src/app.js');
});

test('a debugger statement on an added line is reported', () => {
  const found = scanDiff(diff('src/app.js', ['  debugger;']));
  assert.strictEqual(found.length, 1, JSON.stringify(found));
  assert.strictEqual(found[0].kind, 'debug');
});

// The whole point of reading the diff rather than the file: reformatting a file that already
// had logging must not blame the change that reformatted it.
test('pre-existing logging on an untouched line is not reported', () => {
  const unified =
    'diff --git a/src/app.js b/src/app.js\n--- a/src/app.js\n+++ b/src/app.js\n' +
    '@@ -1,3 +1,3 @@\n console.log("old");\n-const a = 1\n+const a = 1;\n';
  assert.deepStrictEqual(scanDiff(unified), []);
});

test('a removed console.log is not reported', () => {
  const found = scanDiff(diff('src/app.js', ['const a = 1;'], ['console.log("gone");']));
  assert.deepStrictEqual(found, []);
});

test('a credential-shaped assignment is reported, without echoing the value', () => {
  const found = scanDiff(diff('src/auth.js', ['const apiKey = "sk-live-9f2a7c41b8";']));
  assert.strictEqual(found.length, 1, JSON.stringify(found));
  assert.strictEqual(found[0].kind, 'secret');
  assert.ok(found[0].text.includes('<redacted>'), found[0].text);
  assert.ok(!found[0].text.includes('sk-live-9f2a7c41b8'), 'the value was echoed back into the session');
});

// Fixtures need credential-shaped strings to test credential handling.
test('a credential-shaped assignment in a test file is not reported', () => {
  for (const file of ['tests/auth.test.js', 'e2e/login.spec.js', 'src/__tests__/token.js']) {
    assert.deepStrictEqual(scanDiff(diff(file, ['const password = "hunter2hunter2";'])), [], file);
  }
});

test('an obvious placeholder is not reported as a secret', () => {
  for (const value of ['xxxxxxxxxxxx', 'change-me-please', 'your-token-here', '${TOKEN_FROM_ENV}']) {
    assert.deepStrictEqual(scanDiff(diff('src/config.js', [`const token = "${value}";`])), [], value);
  }
});

test('a short value is not reported as a secret', () => {
  assert.deepStrictEqual(scanDiff(diff('src/config.js', ['const token = "abc";'])), []);
});

test('the extensions filter bounds which files are scanned', () => {
  const unified = diff('docs/notes.md', ['console.log("in prose");']);
  assert.strictEqual(scanDiff(unified).length, 1, 'unfiltered, every added line is in scope');
  assert.deepStrictEqual(scanDiff(unified, { extensions: ['.js'] }), []);
});

test('added lines carry the new-file line number', () => {
  const unified =
    'diff --git a/src/app.js b/src/app.js\n--- a/src/app.js\n+++ b/src/app.js\n' +
    '@@ -10,2 +10,3 @@\n const a = 1;\n+console.log("two");\n const b = 2;\n';
  const found = scanDiff(unified);
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].line, 11);
});

test('a new file is scanned and a deleted file contributes nothing', () => {
  const created =
    'diff --git a/src/new.js b/src/new.js\n--- /dev/null\n+++ b/src/new.js\n@@ -0,0 +1,1 @@\n+console.log("new");\n';
  assert.strictEqual(scanDiff(created).length, 1);
  const deleted =
    'diff --git a/src/old.js b/src/old.js\n--- a/src/old.js\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-console.log("old");\n';
  assert.deepStrictEqual(scanDiff(deleted), []);
});

test('malformed or empty input yields nothing rather than throwing', () => {
  for (const input of ['', null, undefined, 'not a diff at all', '@@ garbage @@\n+console.log("x");']) {
    assert.deepStrictEqual(scanDiff(input), [], JSON.stringify(input));
  }
  assert.deepStrictEqual(addedLines(null), []);
});

// Text sent off the machine: a notification may go to a public ntfy topic.
test('redactSecrets removes credentials and keeps the words around them', () => {
  const { redactSecrets } = require(path.join(HOOKS_DIR, 'hygiene.js'));
  const cases = [
    ['curl -H "Authorization: Bearer abc.def-ghi"', 'abc.def-ghi'],
    ['curl -u x -H "Authorization: Basic dXNlcjpwYXNz"', 'dXNlcjpwYXNz'],
    ['https://api.example.com/x?token=hunter2Horse&page=2', 'hunter2Horse'],
    ['mysql --password=p4ss! -h db', 'p4ss!'],
    ['gh auth login --with-token ghp_9fK2xQ7LmN4pR8sT1vW3yZ', 'ghp_9fK2xQ7LmN4pR8sT1vW3yZ'],
    ['export CLIENT_SECRET="two words"', 'two words'],
    ['git push https://me:s3cret@github.com/x/y.git', 's3cret'],
    ['upload with key AKIAx9Qz3Lm8Rt2Wv7Yb5Nc1', 'AKIAx9Qz3Lm8Rt2Wv7Yb5Nc1'],
  ];
  for (const [text, secret] of cases) {
    const out = redactSecrets(text);
    assert.ok(!out.includes(secret), `${secret} survived: ${out}`);
    assert.match(out, /<redacted>/);
  }
  const plain = 'Claude needs permission to run flutter test test/widgets/profile_screen_test.dart in .agents/ticket-runs/PROJ-128';
  assert.strictEqual(redactSecrets(plain), plain, 'paths and commands are not secrets');
  assert.strictEqual(redactSecrets('x'.repeat(50), 10).length, 10);
});

// Each language's leftovers are the ones its own linters reject, checked beside the legitimate
// form that must stay quiet: a rule that fires on shipped code gets switched off.
const whats = (file, lines) => scanDiff(diff(file, lines)).map((f) => `${f.kind}: ${f.what}`);

test('a Dart print is a leftover; debugPrint, a logger and a method named print are not', () => {
  assert.strictEqual(whats('lib/cart.dart', ["  print('total $total');"]).length, 1);
  assert.strictEqual(whats('lib/cart.dart', ['debugger();']).length, 1);
  for (const ok of ["debugPrint('total');", "log.print('x');", "printer.print(doc);", "final printed = 1;", "void reprint() {}"]) {
    assert.deepStrictEqual(whats('lib/cart.dart', [ok]), [], ok);
  }
});

test('a Python debugger is a leftover; print is not, since it is often the program output', () => {
  for (const bad of ['breakpoint()', 'import pdb; pdb.set_trace()', 'from ipdb import set_trace', '    pudb.set_trace()']) {
    assert.ok(whats('app/views.py', [bad]).length >= 1, bad);
  }
  assert.deepStrictEqual(whats('app/views.py', ['print(report)', 'self.breakpoint(x)']), []);
});

test('JVM, Ruby, PHP, C# and Go debuggers are leftovers in their own files only', () => {
  assert.strictEqual(whats('src/main/App.java', ['System.out.println("x");']).length, 1);
  assert.strictEqual(whats('src/main/App.kt', ['e.printStackTrace()']).length, 1);
  assert.strictEqual(whats('app/user.rb', ['binding.pry']).length, 1);
  assert.strictEqual(whats('src/Cart.php', ['var_dump($cart);', 'dd($cart);']).length, 2);
  assert.deepStrictEqual(whats('src/Cart.php', ['$this->dd($x);', 'Foo::dd($x);']), []);
  assert.strictEqual(whats('src/App.cs', ['Debugger.Break();']).length, 1);
  assert.strictEqual(whats('cmd/main.go', ['runtime.Breakpoint()']).length, 1);
  assert.deepStrictEqual(whats('cmd/main.go', ['fmt.Println("listening")']), [], 'a Go program prints its output');
  assert.deepStrictEqual(whats('lib/x.dart', ['System.out.println("x");', 'binding.pry']), [], 'rules belong to their language');
});

// A focused test makes the runner skip the rest and still exit 0: the suite looks green while
// most of it never ran.
test('a focused or unconditionally skipped test in a test file is reported', () => {
  const cases = {
    'src/cart.test.js': ['it.only("adds", () => {});', 'describe.skip("old", () => {});', 'fit("x", () => {});', 'xit("y", () => {});'],
    'test/cart_test.dart': ["test('adds', () {}, solo: true);", "test('old', () {}, skip: true);"],
    'tests/test_cart.py': ['@pytest.mark.skip'],
    'src/test/java/CartTest.java': ['@Disabled'],
  };
  for (const [file, lines] of Object.entries(cases)) {
    for (const line of lines) {
      const found = scanDiff(diff(file, [line]));
      assert.strictEqual(found.length, 1, `${file}: ${line} → ${JSON.stringify(found)}`);
      assert.strictEqual(found[0].kind, 'switch');
    }
  }
});

// Go, Python and JVM tests often sit beside the code rather than under a tests/ folder.
test('a test file is known by its own name, not only by a tests folder', () => {
  assert.strictEqual(whats('app/test_views.py', ['@pytest.mark.skip'])[0], 'switch: skipped test (@pytest.mark.skip)');
  assert.strictEqual(whats('src/main/CartTest.java', ['@Disabled']).length, 1);
  assert.deepStrictEqual(whats('pkg/auth/auth_test.go', ['const token = "abcdefgh12345678"']), [], 'a Go fixture may hold a credential-shaped string');
});

test('a skip that names its reason, a conditional skip, or the same words in source are not reported', () => {
  assert.deepStrictEqual(whats('test/cart_test.dart', ["test('x', () {}, skip: 'needs a device');"]), []);
  assert.deepStrictEqual(whats('tests/test_cart.py', ['@pytest.mark.skipif(sys.platform == "win32", reason="posix")']), []);
  assert.deepStrictEqual(whats('src/test/java/CartTest.java', ['profit(1);', 'exit(0);']), []);
  assert.deepStrictEqual(whats('src/router.js', ['router.only(route);', 'list.skip(2);']), [], 'not a test file');
});

test('a merge conflict marker is reported; a heading underline or a long arrow is not', () => {
  const found = scanDiff(diff('src/app.js', ['<<<<<<< HEAD', 'const a = 1;', '=======', 'const a = 2;', '>>>>>>> feature']));
  assert.deepStrictEqual(found.map((f) => f.kind), ['conflict', 'conflict']);
  assert.deepStrictEqual(whats('src/app.js', ['<<<<<<<<<< not one', '// >>>>>>> quoted']), []);
});

test('the gate message names each finding and what it is', () => {
  const { describe } = require(path.join(HOOKS_DIR, 'hygiene.js'));
  const text = describe(scanDiff(diff('test/cart_test.dart', ["print('x');", "test('a', () {}, solo: true);"])));
  assert.match(text, /1 debug artefact\(s\)[\s\S]*print\(\) \(Dart/);
  assert.match(text, /1 focused or skipped test\(s\)[\s\S]*solo: true/);
});
