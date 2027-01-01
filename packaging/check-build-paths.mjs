// Check the actual executable copied into the Store package. The separate
// local identity review also covers other identifying strings.
import { readFileSync } from 'node:fs';

const binary = readFileSync(process.argv[2]);
for (const key of ['USERPROFILE', 'CARGO_HOME', 'RUSTUP_HOME', 'GITHUB_WORKSPACE']) {
  const root = process.env[key];
  if (!root) continue;
  for (const path of [root, root.replaceAll('\\', '/')]) {
    if (binary.includes(Buffer.from(path)) || binary.includes(Buffer.from(path, 'utf16le'))) {
      throw new Error('Build path embedded in the Store executable (' + key + ')');
    }
  }
}
console.log('No configured Windows build paths found in the executable.');
