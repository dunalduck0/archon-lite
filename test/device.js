import { createServer } from 'node:http';

// Test-only GitHub device, token and user double. Not a product stand-in and not a live fake.
export function deviceDouble(script) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, body });
      let step;
      try { step = script({ method: req.method, url: req.url, body, headers: req.headers }); }
      catch (error) {
        res.writeHead(500, { 'Content-Type': 'text/plain' }).end('script refused');
        return;
      }
      if (!step) {
        res.writeHead(500, { 'Content-Type': 'text/plain' }).end('unscripted');
        return;
      }
      res.writeHead(step.status ?? 200, { 'Content-Type': step.type ?? 'application/json' });
      res.end(step.body ?? '');
    });
  });
  return {
    requests,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
    }),
    close: () => new Promise(resolve => server.close(resolve))
  };
}
