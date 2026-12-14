import { readFileSync } from 'node:fs';
import { build, context } from 'esbuild';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const define = { __PLUGIN_VERSION__: JSON.stringify(version) };
const watch = process.argv.includes('--watch');

const targets = [
    {
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20',
        sourcemap: true,
        logLevel: 'info',
        define,
        entryPoints: ['src/host/index.ts'],
        outfile: 'lib/host.js',
    },
    {
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'es2020',
        sourcemap: true,
        logLevel: 'info',
        define,
        entryPoints: ['src/client/index.ts'],
        outfile: 'lib/client.js',
    },
];

if (watch) {
    for (const target of targets) {
        const ctx = await context(target);
        await ctx.watch();
    }
    console.log('dsh-add-to-terminal build is watching...');
} else {
    for (const target of targets) await build(target);
}
