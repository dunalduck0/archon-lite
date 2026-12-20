export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function layout(title: string, body: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)} — Archon-Lite</title>`,
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
  ].join('\n');
}

export function renderSignInPage(): string {
  return layout(
    'Sign in',
    [
      '<main>',
      '<h1>Archon-Lite</h1>',
      '<p>Sign in with an admitted GitHub account to open Sessions.</p>',
      '<p><a href="/auth/github/start">Sign in with GitHub</a></p>',
      '</main>',
    ].join('\n'),
  );
}

export function renderSessionsEntryPage(user: {
  readonly githubAccountId: string;
  readonly githubLogin: string;
}): string {
  const safeLogin = escapeHtml(user.githubLogin);
  return layout(
    'Sessions',
    [
      '<header>',
      '<h1>Sessions</h1>',
      `<p>Signed in as <strong>${safeLogin}</strong></p>`,
      '<form method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form>',
      '</header>',
      '<main id="sessions-root">',
      '<p>Sessions workspace ready.</p>',
      '</main>',
    ].join('\n'),
  );
}

export function renderErrorPage(title: string, detail: string): string {
  return layout(
    title,
    [
      '<main>',
      `<h1>${escapeHtml(title)}</h1>`,
      `<p>${escapeHtml(detail)}</p>`,
      '<p><a href="/">Return to sign in</a></p>',
      '</main>',
    ].join('\n'),
  );
}
