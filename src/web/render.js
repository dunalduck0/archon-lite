import MarkdownIt from 'markdown-it';
import sanitize from 'sanitize-html';
import highlight from 'highlight.js';

const publicLink = href => /^(?:https?:\/\/|mailto:)/i.test(href);
const artifact = /^\/sessions\/[\w-]{1,100}\/files\/[^?#\\]+$/;
const md = new MarkdownIt({ html: false });
md.renderer.rules.image = (tokens, index) => md.utils.escapeHtml(tokens[index].content);
md.validateLink = publicLink;

function clean(source, base) {
  return sanitize(source, {
    allowedTags: sanitize.defaults.allowedTags.filter(tag => tag !== 'img'),
    allowedAttributes: { a: ['href', 'target', 'rel'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: {
      a(tagName, { href = '' }) {
        if (!publicLink(href)) {
          const local = base && href && !/[:?#\\]|^\/\//.test(href) &&
            URL.parse(href, 'https://local.invalid' + base);
          if (!local || local.origin !== 'https://local.invalid' || !artifact.test(local.pathname)) {
            return { tagName: 'span', attribs: {} };
          }
          href = local.pathname;
        }
        return { tagName, attribs: { href, target: '_blank', rel: 'noopener noreferrer' } };
      }
    }
  });
}

export const markdown = text => clean(md.render(text).trim());
export const staticHtml = (text, base) => clean(text, base);
const escape = md.utils.escapeHtml;
function code(text, extension) {
  return highlight.getLanguage(extension) ? highlight.highlight(text, { language: extension }).value : escape(text);
}

export function view(path, url, { image, data, text, extension }, author) {
  const heading = escape(path);
  let preview;
  if (['md', 'markdown'].includes(extension)) preview = markdown(text);
  if (['html', 'htm'].includes(extension)) {
    const doc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">${staticHtml(text, url)}`;
    preview = `<iframe title="Static HTML" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${escape(doc)}"></iframe>`;
  }
  const content = image ? `<img alt="${heading}" src="data:image/${image};base64,${data.toString('base64')}">` :
    `${preview === undefined ? '' : `<button>Preview</button><button>Code</button><section>${preview}</section>`}
    <pre ${preview === undefined ? '' : 'hidden'}><code>${code(text, extension)}</code></pre>`;
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${heading}</title><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><script type="module" src="/file.js"></script>
    <body class="file" data-author="${escape(author)}">
    <aside>
      <button id="toggle" aria-controls="home" aria-expanded="true" aria-label="Toggle sidebar">☰</button>
      <h1><a href="/">Sessions</a></h1>
      <div id="home">
        <a class="new" href="/#${escape(url.split('/')[2])}">Back to session</a>
        <details id="profile">
          <summary><span class="avatar"></span> <span id="identity"></span></summary>
          <label id="appearance">Theme
            <select id="theme">
              <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </label>
          <button id="logout" hidden>Sign out</button>
        </details>
      </div>
    </aside><main><h1>${heading}</h1>${content}</main>`;
}
