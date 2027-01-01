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
      // Classify only known source types. Never print bytes from the executable.
      const extension = next.split('\0', 1)[0].match(/\.(rs|c|cc|cpp|h|hpp|pdb)\b/i)?.[1] ?? 'unknown';
      const dependency = next.match(/\/(aws-lc-sys|libsqlite3-sys|ring|tauri|tokio|windows)-\d/)?.[1] ?? 'other';
      throw new Error('Build path embedded in the Store executable (' +
        [key, kind, encoding, extension, dependency].join(', ') + ')');
    }
  }
}
console.log('No configured Windows build paths found in the executable.');
