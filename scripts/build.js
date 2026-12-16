import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

const built = await build({ base: './', build: { write: false, minify: true } });
if (Array.isArray(built) || !('output' in built)) throw new Error('Expected one static application build.');

const asset = built.output.find(file => file.fileName === 'index.html');
const script = built.output.filter(file => file.type === 'chunk');
const style = built.output.filter(file => file.type === 'asset' && file.fileName.endsWith('.css'));
if (!asset || script.length !== 1 || style.length !== 1 || built.output.length !== 3 ||
    script[0].imports.length || script[0].dynamicImports.length) {
  throw new Error('The offline demo needs exactly one HTML, JS and CSS bundle and no JS imports.');
}

let html = String(asset.source);
const scriptTag = html.match(/<script\b[^>]+\bsrc="[^"]+"[^>]*><\/script>/);
const styleTag = html.match(/<link\b[^>]+\brel="stylesheet"[^>]*>/);
if (!scriptTag || !styleTag) throw new Error('Could not locate the bundled JS and CSS in index.html.');

const licenses = await Promise.all(['LICENSE', 'node_modules/yaml/LICENSE', 'node_modules/vite/LICENSE.md']
  .map(path => readFile(path, 'utf8')));
const licenseComment = '/*\n' + licenses.join('\n\n').replace(/\r\n/g, '\n')
  .replace(/[ \t]+$/gm, '').replaceAll('*/', '* /').replace(/<\/script/gi, '<\\/script') + '\n*/\n';
html = html.replace(scriptTag[0], () => '<script type="module">\n' + licenseComment +
  script[0].code.replace(/<\/script/gi, '<\\/script') + '\n</script>');
html = html.replace(styleTag[0], () => '<style>\n' + String(style[0].source).replace(/<\/style/gi, '<\\/style') + '\n</style>');

await mkdir('docs', { recursive: true });
await writeFile('docs/index.html', html.replace(/\r\n/g, '\n'));
await writeFile('docs/.nojekyll', '');
console.log('Portable demo and GitHub Pages site: docs/index.html');
