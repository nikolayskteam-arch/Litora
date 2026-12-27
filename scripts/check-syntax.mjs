import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

for (const dir of ['.', 'scripts', 'src']) {
  const files = readdirSync(dir, { recursive: dir !== '.', withFileTypes: true });
  for (const file of files) {
    if (!file.isFile() || !/\.[cm]?js$/.test(file.name)) continue;
    execFileSync(process.execPath, ['--check', join(file.parentPath, file.name)], { stdio: 'inherit' });
  }
}
