import { rmSync } from 'node:fs';
import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');
rmSync('out', { recursive: true, force: true });
rmSync('out-test', { recursive: true, force: true });

const common = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
    sourcemap: true,
    logLevel: 'info',
};

const targets = [
    { ...common, entryPoints: ['src/extension.ts'], outfile: 'out/extension.js' },
    { ...common, entryPoints: ['test/entry.ts'], outfile: 'out-test/test-api.js' },
];

if (watch) {
    for (const target of targets) {
        const ctx = await context(target);
        await ctx.watch();
    }
    console.log('Add to Terminal extension build is watching...');
} else {
    for (const target of targets) await build(target);
}
