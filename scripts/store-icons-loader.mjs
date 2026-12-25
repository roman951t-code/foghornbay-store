import {build} from 'esbuild';

// Webpack development builds otherwise ship the full icon packs and their source maps on every route.
export default async function storeIcons(source) {
  const result = await build({
    stdin: {contents: source, resolveDir: this.context, loader: 'ts'},
    bundle: true, format: 'esm', external: ['react'], write: false
  });
  return result.outputFiles[0].text;
}
