import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

// --out=DIR builds elsewhere, so that a test does not disturb a running copy.
const dir = import.meta.dirname;
const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? `${dir}/dist`;
const common = { absWorkingDir: dir, bundle: true, logLevel: 'warning', legalComments: 'none', sourcemap: process.argv.includes('--dev') };
// Lets a few new computers join a server by themselves. Never its key, and nothing at all in updates: they lie on the web, and an
// installed copy has joined already.
const keys = await readFile(`${dir}/../../scripts/keys.json`, 'utf8').then((s) => path.join(os.homedir(), JSON.parse(s).folder), () => null);
const ticketFile = process.env.JRYDESK_JOIN_TICKET_FILE ?? (keys && path.join(keys, 'join-ticket'));
const ticket = !ticketFile || process.argv.includes('--no-ticket') ? '' : (await readFile(ticketFile, 'utf8').catch(() => '')).trim();
if (ticket) console.log('New computers can join with the ticket in this build.');
const pages = ['main', 'rtc', 'prompt', 'indicator', 'draw', 'cast'];

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await Promise.all([
  build({
    ...common, entryPoints: ['src/main/entry.ts'], outfile: `${out}/main.cjs`, platform: 'node', format: 'cjs', target: 'node22',
    // ws looks for these optional native helpers in a try block.
    external: ['electron', 'koffi', 'bufferutil', 'utf-8-validate'],
    define: { __JOIN_TICKET__: JSON.stringify(ticket) },
  }),
  build({
    ...common, entryPoints: [...pages, 'desk'].map((p) => `src/preload/${p}.ts`), outdir: `${out}/preload`, outExtension: { '.js': '.cjs' },
    platform: 'node', format: 'cjs', external: ['electron'],
  }),
  build({
    ...common, entryPoints: pages.map((p) => ({ in: `src/renderer/${p}/${p}.ts`, out: `${p}/${p}` })), outdir: out,
    platform: 'browser', format: 'iife', target: 'chrome140',
  }),
  cp(`${dir}/src/renderer/base.css`, `${out}/base.css`),
  cp(`${dir}/../../packages/paper/paper.css`, `${out}/paper.css`),
  ...pages.map((p) => cp(`${dir}/src/renderer/${p}`, `${out}/${p}`, { recursive: true, filter: (f) => !f.endsWith('.ts') })),
]);
