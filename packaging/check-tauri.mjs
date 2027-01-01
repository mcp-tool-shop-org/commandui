// Compare installed API and resolved crate versions, including their minor lines.
import { readFileSync } from 'node:fs';

const api = JSON.parse(readFileSync(new URL('../apps/desktop/node_modules/@tauri-apps/api/package.json', import.meta.url), 'utf8')).version;
const lock = readFileSync(new URL('../Cargo.lock', import.meta.url), 'utf8');
const rust = [...lock.matchAll(/^name = "tauri"\r?\nversion = "([^"]+)"/gm)].map(m => m[1]);
const line = version => /^(\d+\.\d+)\.\d+/.exec(version)?.[1];
if (rust.length !== 1 || !line(api) || line(rust[0]) !== line(api)) {
  throw new Error('Tauri API and crate must share a major.minor version. JS ' + api + ', Rust ' + rust.join(', '));
}
console.log('Tauri API ' + api + ', Rust ' + rust[0]);
