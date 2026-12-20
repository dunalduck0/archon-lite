const element = (document, tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
export function artifactUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!/^(?:https?:\/\/|mailto:)/i.test(url) || /[\u0000-\u0020\u007f\\]/.test(url) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'mailto:') return parsed.pathname ? url : null;
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname ? url : null;
  } catch { return null; }
}
function inline(document, parent, text) {
  const pattern = /(`[^`\n]+`|!?\[[^\]\n]+\]\([^\)\n]*\)|<(?:(?:https?:\/\/|mailto:)[^<>\s]+)>|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/gi;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > start) parent.append(document.createTextNode(text.slice(start, match.index)));
    const value = match[0];
    if (value.startsWith('![')) parent.append(document.createTextNode(value));
    else if (value.startsWith('`')) parent.append(element(document, 'code', value.slice(1, -1)));
    else if (value.startsWith('**') || value.startsWith('__')) parent.append(element(document, 'strong', value.slice(2, -2)));
    else if (value.startsWith('*')) parent.append(element(document, 'em', value.slice(1, -1)));
    else if (value.startsWith('<')) {
      const destination = artifactUrl(value.slice(1, -1));
      if (destination) { const link = element(document, 'a', value.slice(1, -1)); link.setAttribute('href', destination); parent.append(link); }
      else parent.append(document.createTextNode(value));
    } else {
      const split = value.indexOf('](');
      const label = value.slice(1, split); const destination = artifactUrl(value.slice(split + 2, -1));
      if (destination) { const link = element(document, 'a', label); link.setAttribute('href', destination); parent.append(link); }
      else parent.append(document.createTextNode(value));
    }
    start = match.index + value.length;
  }
  if (start < text.length) parent.append(document.createTextNode(text.slice(start)));
}
export function renderArtifact(document, artifact) {
  if (artifact.type === 'json') return element(document, 'pre', artifact.content);
  const area = element(document, 'div');
  const lines = artifact.content.split(/\r?\n/);
  let paragraph = [];
  let fence;
  let list;
  const flush = () => {
    if (!paragraph.length) return;
    const node = element(document, 'p'); inline(document, node, paragraph.join(' ')); area.append(node); paragraph = [];
  };
  const closeList = () => { list = undefined; };
  for (const line of lines) {
    if (fence) {
      if (line.trim() === fence.marker) { area.append(fence.node); fence = undefined; }
      else fence.node.append(document.createTextNode(`${fence.node.textContent ? '\n' : ''}${line}`));
      continue;
    }
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
      flush(); closeList();
      fence = { marker: line.trim().match(/^(`{3,}|~{3,})/)[0], node: element(document, 'pre') };
      continue;
    }
    if (!line.trim()) { flush(); closeList(); continue; }
    if (/<(?:[A-Za-z][A-Za-z0-9-]*(?=[\s/>])|\/[A-Za-z][A-Za-z0-9-]*(?=[\s>])|!|\?)/.test(line)) {
      flush(); closeList(); area.append(element(document, 'p', line)); continue;
    }
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+)$/);
    const item = line.match(/^ {0,3}[-*+]\s+(.+)$/);
    const quote = line.match(/^ {0,3}>\s?(.*)$/);
    if (heading || item || quote) {
      flush();
      if (item) {
        if (!list) { list = element(document, 'ul'); area.append(list); }
        const node = element(document, 'li'); inline(document, node, item[1]); list.append(node);
      } else {
        closeList(); const node = element(document, heading ? `h${heading[1].length}` : 'blockquote');
        inline(document, node, heading ? heading[2] : quote[1]); area.append(node);
      }
    } else { closeList(); paragraph.push(line); }
  }
  flush();
  if (fence) area.append(fence.node);
  return area;
}
