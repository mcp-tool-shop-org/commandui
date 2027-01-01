// Check the actual executable copied into the Store package. The separate
// local identity review also covers other identifying strings.
import { readFileSync } from 'node:fs';

const binary = readFileSync(process.argv[2]);
for (const key of ['USERPROFILE', 'CARGO_HOME', 'RUSTUP_HOME', 'GITHUB_WORKSPACE']) {
  const root = process.env[key];
  if (!root) continue;
  for (const path of [root, root.replaceAll('\\', '/')]) {
    for (const encoding of ['utf8', 'utf16le']) {
      const index = binary.indexOf(Buffer.from(path, encoding));
      if (index < 0) continue;
      const next = binary.subarray(index, index + 320).toString(encoding).replaceAll('\\', '/');
      const kind = next.includes('/registry/') ? 'registry' : next.includes('/toolchains/') ? 'toolchain' : 'other';
      throw new Error('Build path embedded in the Store executable (' + key + ', ' + kind + ', ' + encoding + ')');
    }
  }
}
console.log('No configured Windows build paths found in the executable.');
