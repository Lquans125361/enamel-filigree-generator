import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/css/style.css', ['css/style.css', 'text/css']],
  ...['js/app', 'js/artwork', 'js/archive', 'js/recipes', 'js/image-processing', 'js/batch-export', 'js/model-preview', 'js/viewport-controls', 'js/vector-mesh', 'vendor/earcut'].map(
    name => [`/${name}.js`, [`${name}.js`, 'text/javascript']],
  ),
]);
const host = '127.0.0.1';
const openOnLaunch = process.argv.includes('--open');
const instanceId = createHash('sha256').update(import.meta.url).digest('hex');
const customPort = process.env.PORT?.trim();
const port = customPort ? Number(customPort) : 4173;
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT 必须是 1 至 65535 之间的整数。');
  process.exit(1);
}

const server = createServer(async (request, response) => {
  const entry = files.get(request.url.split('?')[0]);
  if (!entry) {
    response.writeHead(404).end();
    return;
  }
  try {
    const body = await readFile(new URL(entry[0], import.meta.url));
    response.writeHead(200, {
      'Content-Type': `${entry[1]}; charset=utf-8`,
      'Cache-Control': 'no-cache',
      'X-Enamel-Instance': instanceId,
    }).end(body);
  } catch {
    response.writeHead(500).end();
  }
});

let nextPort = port;
const lastDefaultPort = 4183;
const address = servicePort => `http://${host}:${servicePort}/`;

function openBrowser(url) {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${url}'`],
    { windowsHide: true }, error => {
      if (error) console.error(`无法打开浏览器，请访问 ${url}`);
    });
}

server.on('error', async error => {
  if (error.code === 'EADDRINUSE' && openOnLaunch) {
    const url = address(nextPort);
    const running = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(750) }).catch(() => null);
    if (running?.headers.get('X-Enamel-Instance') === instanceId) {
      console.log(`掐丝工坊已运行 ${url}`);
      openBrowser(url);
      return;
    }
  }
  if (error.code === 'EADDRINUSE' && !customPort && nextPort < lastDefaultPort) {
    nextPort++;
    server.listen(nextPort, host);
    return;
  }
  if (error.code === 'EADDRINUSE') {
    console.error(customPort
      ? `端口 ${port} 已被占用。请更改或清除 PORT 环境变量后重试。`
      : `端口 ${port} 至 ${lastDefaultPort} 均被占用。请设置 PORT 为一个空闲端口后重试。`);
  } else {
    console.error(`无法启动掐丝工坊。 ${error.message}`);
  }
  process.exitCode = 1;
});
server.on('listening', () => {
  const url = address(server.address().port);
  console.log(`掐丝工坊 ${url}`);
  if (openOnLaunch) openBrowser(url);
});
server.listen(port, host);
