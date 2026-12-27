import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedDir = path.resolve(__dirname, '../../shared');

const loaderSource = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@shared/')) {
    const sub = specifier.slice('@shared/'.length);
    return nextResolve(${JSON.stringify(pathToFileURL(sharedDir).href + '/')} + sub, context);
  }
  return nextResolve(specifier, context);
}
`;

register('data:text/javascript,' + encodeURIComponent(loaderSource), import.meta.url);
