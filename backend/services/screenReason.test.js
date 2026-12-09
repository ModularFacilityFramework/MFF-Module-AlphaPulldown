const test = require('node:test');
const assert = require('node:assert');
const { reasonFrom, firstReason } = require('./screenReason');

test('a Python failure is reported by its last exception line', () => {
  const log = [
    'I1209 starting',
    'Traceback (most recent call last):',
    '  File "x.py", line 3, in <module>',
    '    open(p)',
    'FileNotFoundError: [Errno 2] No such file or directory: \'/weights/af3.bin\'',
    ''
  ].join('\n');
  assert.strictEqual(reasonFrom(log), "FileNotFoundError: [Errno 2] No such file or directory: '/weights/af3.bin'");
});

test('a start-up refusal and plain output are reported as they are', () => {
  assert.strictEqual(reasonFrom('Could not make the folder of this fold: bob cannot write in /x/work.\n'), 'Could not make the folder of this fold: bob cannot write in /x/work.');
  assert.strictEqual(reasonFrom('Folding 1 folds\nall quiet\n'), 'all quiet');
  assert.strictEqual(reasonFrom(''), '');
  assert.strictEqual(reasonFrom('x'.repeat(1000)).length, 300);
});

test('the first text with something to say wins', () => {
  assert.strictEqual(firstReason(['', '  \n', 'srun: error: out of memory', 'later']), 'srun: error: out of memory');
  assert.strictEqual(firstReason(['', '']), '');
});

test('the error of the program that failed is preferred to the wrapper that reports it', () => {
  const log = [
    'alphapulldown_input_parser.parser.FormatError: Your format: A:B is wrong.',
    'Traceback (most recent call last):',
    "subprocess.CalledProcessError: Command '[python, x.py]' returned non-zero exit status 1."
  ].join('\n');
  assert.strictEqual(reasonFrom(log), 'alphapulldown_input_parser.parser.FormatError: Your format: A:B is wrong.');
});
