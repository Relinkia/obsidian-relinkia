import esbuild from 'esbuild';
import process from 'process';
import builtins from 'module';
import fs from 'fs';
import path from 'path';

// Chemins relatifs à CE fichier (et non au cwd) : la même config construit le plugin depuis le
// monorepo (`nx build obsidian-plugin`, cwd = racine) et depuis le dépôt public (TECH-811, cwd = racine du dépôt).
const pluginDir = import.meta.dirname;
const distDir = path.join(pluginDir, 'dist');
const outfile = path.join(distDir, 'main.js');

const prod = process.argv[2] === 'production';
// EPIC-OBS-006 TS-003 (décision PO Q1) : 880 → 950 KB, budget de l'internationalisation du plugin —
// dictionnaires en/fr du panneau et de Découvertes ≈ 25 KB (mesure TS-003 : 903,4 KB), reprise
// des libellés TS-006/TS-007 estimée à ≈ 35 KB. Historique : 870 → 880 KB (EPIC-076 US-076-005).
const MAX_BUNDLE_SIZE_KB = 950;

// Backend dependencies that must NEVER be bundled
const backendExternals = [
  'mongoose',
  'mongodb',
  '@nestjs/*',
  'ioredis',
  'bullmq',
  '@qdrant/js-client-rest',
  '@anthropic-ai/sdk',
  '@langchain/*',
  'passport',
  'passport-*',
  'class-validator',
  'class-transformer',
  'argon2',
];

// Native C++ addons (optional deps of ws, unused in Electron)
const nativeExternals = [
  'bufferutil',
  'utf-8-validate',
];

// Obsidian/Electron externals (provided at runtime)
const obsidianExternals = [
  'obsidian',
  'electron',
  '@codemirror/autocomplete',
  '@codemirror/collab',
  '@codemirror/commands',
  '@codemirror/language',
  '@codemirror/lint',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/view',
  '@lezer/common',
  '@lezer/highlight',
  '@lezer/lr',
];

const result = await esbuild.build({
  entryPoints: [path.join(pluginDir, 'src/main.ts')],
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  platform: 'browser', // SPIKE-073 EPIC-046 — changé de 'node' à 'browser' pour tree-shaking PIXI.js v8
  outfile,
  tsconfig: path.join(pluginDir, 'tsconfig.json'),
  external: [
    ...obsidianExternals,
    ...backendExternals,
    ...nativeExternals,
    ...builtins.builtinModules,
  ],
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  minify: prod,
  metafile: true,
  logLevel: 'info',
});

// Write metafile for analysis
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(
  path.join(distDir, 'metafile.json'),
  JSON.stringify(result.metafile, null, 2)
);

// Check bundle size
const stats = fs.statSync(outfile);
const sizeKB = stats.size / 1024;

if (sizeKB > MAX_BUNDLE_SIZE_KB) {
  console.error(
    `\n❌ Bundle size ${sizeKB.toFixed(1)} KB exceeds limit of ${MAX_BUNDLE_SIZE_KB} KB\n`
  );
  const analysis = await esbuild.analyzeMetafile(result.metafile, {
    verbose: false,
  });
  // Show top 10 modules
  const lines = analysis.split('\n').filter((l) => l.trim());
  console.error('Top 10 modules by size:');
  for (const line of lines.slice(0, 10)) {
    console.error(`  ${line}`);
  }
  process.exit(1);
} else {
  console.log(
    `\n✅ Bundle size: ${sizeKB.toFixed(1)} KB (limit: ${MAX_BUNDLE_SIZE_KB} KB)\n`
  );
}
