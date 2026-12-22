import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

const headers = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store'
};

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Archon-Lite</title>
<link rel="stylesheet" href="/assets/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="shell">
<details class="sidebar" open>
<summary aria-label="Toggle sidebar"><span class="toggle" aria-hidden="true">☰</span><span class="brand">Archon<span>Lite</span></span></summary>
<div class="rail"><div class="rail-title">Workspace</div><p>Sessions</p><div class="rail-bottom">Self-hosted coding agent</div></div>
</details>
<main id="main">
<div class="breadcrumb">Workspace <span aria-hidden="true">/</span> Sessions</div>
<section class="welcome" aria-labelledby="title">
<div class="mark" aria-hidden="true">A<span>.</span></div>
<p class="eyebrow">YOUR SHARED CODING WORKSPACE</p>
<h1 id="title">Sessions</h1>
<p class="description">A shared place to work with coding agents and return to what happened.</p>
<a class="sign-in" href="/auth/github"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.64-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02A9.6 9.6 0 0 1 12 6.99c.85 0 1.7.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.86v2.59c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>Sign in with GitHub</a>
<p class="hint">Sign in to access this workspace.</p>
</section>
<footer>Archon-Lite <span aria-hidden="true">·</span> Private workspace</footer>
</main>
</div>
</body>
</html>`;

const css = `:root{color-scheme:light dark;--bg:#f8f9fb;--panel:#fff;--rail:#f0f2f5;--text:#1d2430;--muted:#515e71;--border:#dce1e8;--accent:#2563eb;--button:#202a3a;--button-text:#fff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}a{color:inherit}.shell{display:flex;min-height:100vh}.sidebar{width:240px;flex:0 0 240px;background:var(--rail);border-right:1px solid var(--border)}.sidebar:not([open]){width:62px;flex-basis:62px}.sidebar summary{list-style:none;display:flex;gap:12px;align-items:center;height:64px;padding:0 20px;cursor:pointer;white-space:nowrap}.sidebar summary::-webkit-details-marker{display:none}.sidebar summary:focus-visible,.sign-in:focus-visible,.skip:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.toggle{font-size:20px}.brand{font-weight:700;letter-spacing:-.025em}.brand span{color:var(--muted);font-weight:500}.sidebar:not([open]) .brand{display:none}.rail{padding:20px 18px;display:flex;flex-direction:column;min-height:calc(100vh - 64px)}.rail-title{font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.08em}.rail p{margin:8px 0;padding:8px 10px;border-radius:6px;background:var(--panel);font-weight:600}.rail-bottom{margin-top:auto;color:var(--muted);font-size:12px}main{min-width:0;flex:1;display:flex;flex-direction:column;padding:0 34px}.breadcrumb{height:64px;display:flex;gap:10px;align-items:center;border-bottom:1px solid var(--border);color:var(--muted);font-size:13px}.welcome{margin:auto;max-width:520px;text-align:center;padding:48px 0}.mark{display:grid;place-items:center;width:60px;height:60px;margin:0 auto 28px;border:1px solid var(--border);border-radius:16px;background:var(--panel);font:700 30px/1 ui-monospace,monospace;letter-spacing:-.15em}.mark span{display:inline;color:var(--accent)}.eyebrow{color:var(--muted);font-size:11px;font-weight:700;letter-spacing:.13em}h1{font-size:38px;line-height:1.15;margin:12px 0 18px;letter-spacing:-.035em}.description{margin:0 auto 30px;color:var(--muted);max-width:350px}.sign-in{display:inline-flex;align-items:center;justify-content:center;gap:10px;padding:11px 18px;background:var(--button);color:var(--button-text);border-radius:8px;font-weight:650;text-decoration:none}.sign-in:hover{filter:brightness(1.18)}.sign-in svg{width:20px;height:20px;fill:currentColor}.hint{margin-top:14px;color:var(--muted);font-size:13px}footer{text-align:center;color:var(--muted);font-size:12px;padding:18px 0}.skip{position:absolute;left:12px;top:-60px;z-index:1;padding:8px;background:var(--panel)}.skip:focus{top:8px}
@media (max-width:650px){.sidebar{width:62px;flex-basis:62px}.sidebar[open]{width:62px;flex-basis:62px}.sidebar .brand{display:none}.rail{display:none}.sidebar[open] .rail{display:flex;position:absolute;left:0;top:64px;bottom:0;width:220px;background:var(--rail);border-right:1px solid var(--border);z-index:1}.sidebar summary{padding:0 20px}main{padding:0 18px}h1{font-size:32px}.welcome{padding:36px 0}}
@media (prefers-color-scheme: dark){:root{--bg:#161a20;--panel:#202630;--rail:#11151b;--text:#eef2f8;--muted:#a6b2c3;--border:#303a49;--accent:#80aaff;--button:#e5ebf5;--button-text:#172031}}`;

function send(response: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { ...headers, 'Content-Type': type });
  response.end(body);
}

function handle(request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    send(response, 405, 'Method not allowed');
    return;
  }
  const path = (request.url ?? '').split('?')[0];
  if (path === '/') {
    if (request.method === 'HEAD') {
      response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      response.end();
    } else {
      send(response, 200, page, 'text/html; charset=utf-8');
    }
  } else if (path === '/assets/site.css') {
    if (request.method === 'HEAD') {
      response.writeHead(200, { ...headers, 'Content-Type': 'text/css; charset=utf-8' });
      response.end();
    } else {
      send(response, 200, css, 'text/css; charset=utf-8');
    }
  } else if (path === '/health') {
    send(response, 200, '{"status":"ok"}', 'application/json');
  } else {
    send(response, 404, 'Not found');
  }
}

export function createWebServer() {
  return createServer(handle);
}

export { handle as handleWebRequest };
