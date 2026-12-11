// Builds the Claude Desktop helper: bundles mcp/server.ts into one file and packs it as
// public/webcut-claude.mcpb (served by the site, so users can download and double-click it).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.build');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'server'), { recursive: true });

await build({
  entryPoints: [join(here, 'server.ts')],
  outfile: join(out, 'server', 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});

// list the tools in the manifest so Claude Desktop can show them before installing
await build({ entryPoints: [join(here, '..', 'src', 'ai', 'toolDefs.ts')], outfile: join(out, 'tools.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'warning' });
const { TOOLS } = await import(pathToFileURL(join(out, 'tools.cjs')).href);
const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
manifest.tools = TOOLS.map((t) => ({ name: t.name, description: t.description.split('. ')[0].slice(0, 200) }));
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
rmSync(join(out, 'tools.cjs'), { force: true });

const target = join(here, '..', 'public', 'webcut-claude.mcpb');
mkdirSync(dirname(target), { recursive: true });
const cli = join(here, '..', 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');
execFileSync(process.execPath, [cli, 'pack', out, target], { stdio: 'inherit' });
console.log('Built', target);
