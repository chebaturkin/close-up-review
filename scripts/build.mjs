import { copyFile, mkdir, rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const names = ['index.html', 'styles.css', 'app.js', 'domain.js', 'demo.js', 'api.js'];
await rm(dist, { recursive: true, force: true });
await mkdir(new URL('assets/', dist), { recursive: true });
await Promise.all([
  ...names.map((name) => copyFile(new URL(`web/${name}`, root), new URL(name, dist))),
  copyFile(new URL('demo-fixtures/public-examples/bookshop/first-screen.png', root), new URL('assets/bookshop.png', dist)),
  copyFile(new URL('demo-fixtures/public-examples/bookshop/bookshop-clip.mp4', root), new URL('assets/bookshop-clip.mp4', dist)),
]);
