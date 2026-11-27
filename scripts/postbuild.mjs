#!/usr/bin/env node
// Ensures the compiled CLI keeps its executable shebang and reports build output.
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const entry = new URL('../dist/cli/main.js', import.meta.url);
if (!existsSync(entry)) {
  console.error('Build failed: dist/cli/main.js is missing.');
  process.exit(1);
}
let source = await readFile(entry, 'utf8');
if (!source.startsWith('#!')) {
  source = `#!/usr/bin/env node\n${source}`;
  await writeFile(entry, source, 'utf8');
}
try {
  await chmod(entry, 0o755);
} catch {
  // Windows does not require the POSIX bit; npm generates a .cmd shim.
}
console.log('Build complete: dist/cli/main.js');
