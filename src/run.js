'use strict';
const { execFile } = require('child_process');

/** Run a program without a shell. Never rejects. */
function run(cmd, args = [], { timeoutMs = 60000, maxBuffer = 64 * 1024 * 1024, windowsHide = true } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer, windowsHide }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        error: err ? String(err.message) : '',
      });
    });
  });
}

/** Quote a value for a POSIX shell command line that the user will review and run. */
function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

module.exports = { run, shQuote };
