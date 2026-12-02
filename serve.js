// Run with node serve.js and open the printed loopback URL.
// "The Valley.cmd" adds --open (launch the browser) and --exit-when-closed (quit
// once every tab has been closed for CLOSE_GRACE_MS).
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const root = import.meta.dirname;
const assets = new Map([['/', 'index.html'], ['/index.html', 'index.html']]);
for (const entry of await readdir(join(root, 'src'), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.js')) {
    assets.set('/src/' + entry.name, join('src', entry.name));
  }
}

const openOnStart = process.argv.includes('--open');
const exitWhenClosed = process.argv.includes('--exit-when-closed');
const CLOSE_GRACE_MS = 4000;

// Each open tab holds one /alive stream; the count drops when a tab closes.
let openTabs = 0;
let exitTimer;
function trackTab(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.write(': connected\n\n');
  openTabs++;
  clearTimeout(exitTimer);
  res.on('close', () => {
    openTabs--;
    // The grace period also covers reloads, which drop and reopen the stream.
    if (exitWhenClosed && openTabs === 0) {
      exitTimer = setTimeout(() => process.exit(0), CLOSE_GRACE_MS);
    }
  });
}

function openBrowser(url) {
  // `start` is a cmd built-in; the empty string is its window-title argument.
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

const server = createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('invalid URL');
    return;
  }

  if (pathname === '/alive') {
    trackTab(res);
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

const port = Number(process.env.PORT ?? 5173);

// A second launch while the valley is already running just opens another tab.
server.on('error', error => {
  if (openOnStart && error.code === 'EADDRINUSE') {
    openBrowser(`http://127.0.0.1:${port}`);
    process.exit(0);
  }
  throw error;
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}`;
  console.log(`The Valley — ${url}`);
  if (openOnStart) openBrowser(url);
  if (exitWhenClosed) {
    console.log('This window closes by itself a few seconds after the last valley tab closes.');
  }
});
