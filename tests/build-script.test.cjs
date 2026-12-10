const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

for (const name of ['Build-Litora-Portable.bat', 'Run-Dev.bat']) {
  test(`${name} uses Windows CRLF line endings`, () => {
    const bytes = fs.readFileSync(path.join(root, name));
    const source = bytes.toString('utf8');
    assert.ok(source.includes('\r\n'), 'expected CRLF line endings');
    assert.equal(source.replace(/\r\n/g, '').includes('\n'), false, 'found LF-only line ending');
    assert.equal(source.charCodeAt(0), '@'.charCodeAt(0), 'unexpected BOM or leading bytes');
  });
}


test('builder invokes npm.cmd with CALL and keeps the batch flow alive', () => {
  const build = fs.readFileSync(path.join(root, 'Build-Litora-Portable.bat'), 'utf8');
  assert.match(build, /\bwhere npm\b/);
  assert.match(build, /\bcall npm -v\b/);
  assert.match(build, /\bcall npm ci\b/);
  assert.match(build, /\bcall npm run check\b/);
  assert.match(build, /\bcall npm run dist:win\b/);
  assert.doesNotMatch(build, /\bcall call npm\b/);
});

test('development runner uses the same safe npm.cmd invocation', () => {
  const dev = fs.readFileSync(path.join(root, 'Run-Dev.bat'), 'utf8');
  assert.match(dev, /\bwhere npm\b/);
  assert.match(dev, /\bcall npm ci\b/);
  assert.match(dev, /\bcall npm run dev\b/);
  assert.doesNotMatch(dev, /\bwhere call npm\b|\bcall call npm\b/);
});
