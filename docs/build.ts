// Writes the browser files in docs/js from the TypeScript sources. Node only removes the types, so the page runs the
// same rules as the command line tool.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const SOURCES = { 'once.js': '../src/once.ts', 'simulation.js': 'simulation.ts', 'page.js': 'page.ts' };

/** File name and content of every browser file. */
export function build(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [name, source] of Object.entries(SOURCES)) {
    const code = readFileSync(new URL(source, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    const js = stripTypeScriptTypes(code)
      .replace(/from '(?:\.\.\/src|\.)\/(\w+)\.ts'/g, "from './$1.js'")
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n');
    files.set(name, `// Built from ${source.startsWith('..') ? source.slice(3) : `docs/${source}`} by docs/build.ts. Do not edit.\n${js}`);
  }
  return files;
}

if (import.meta.main) {
  mkdirSync(new URL('js/', import.meta.url), { recursive: true });
  for (const [name, content] of build()) writeFileSync(new URL(`js/${name}`, import.meta.url), content);
  console.log('Wrote docs/js.');
}
