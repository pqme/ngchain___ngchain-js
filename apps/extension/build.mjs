// Bundles the extension with esbuild. Every entry is self-contained (IIFE):
// content/inpage run as classic scripts and the background is a classic SW.
import esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const outdir = 'dist';
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

const watch = process.argv.includes('--watch');
const opts = {
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'browser',
  sourcemap: true,
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
};

const ctx = await esbuild.context({
  ...opts,
  entryPoints: {
    background: 'src/background.ts',
    content: 'src/content.ts',
    inpage: 'src/inpage.ts',
    popup: 'src/popup.ts',
  },
  outdir,
});

async function copyStatic() {
  await cp('manifest.json', `${outdir}/manifest.json`);
  await cp('popup.html', `${outdir}/popup.html`);
}

if (watch) {
  await ctx.rebuild();
  await copyStatic();
  await ctx.watch();
  console.log('watching…');
} else {
  await ctx.rebuild();
  await copyStatic();
  await ctx.dispose();
  console.log(`built -> ${outdir}/ (load unpacked in chrome://extensions)`);
}
