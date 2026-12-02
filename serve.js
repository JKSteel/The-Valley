// Run with node serve.js and open the printed loopback URL.
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const root = import.meta.dirname;
const assets = new Map([['/', 'index.html'], ['/index.html', 'index.html']]);
for (const entry of await readdir(join(root, 'src'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.js')) {
    assets.set('/src/' + entry.name, join('src', entry.name));
  }
}

const server = createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('invalid URL');
    return;
  }

  const asset = assets.get(pathname);
  if (!asset) {
    res.writeHead(404).end('not found');
    return;
  }

  try {
    const body = await readFile(join(root, asset));
    res.writeHead(200, {
      'Content-Type': asset.endsWith('.js') ? 'text/javascript' : 'text/html',
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});
server.listen(Number(process.env.PORT ?? 5173), '127.0.0.1', () => {
  console.log(`The Valley — http://127.0.0.1:${server.address().port}`);
});
