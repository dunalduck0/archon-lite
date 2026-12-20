(function (globalScope) {
  "use strict";

  var ALLOWED_LINK_PROTOCOLS = {
    "http:": true,
    "https:": true,
    "mailto:": true,
  };

  function escapeHtml(input) {
    return String(input)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function unescapeHtmlEntitiesForUrl(escapedUrl) {
    return escapedUrl
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  function sanitizeLinkUrl(rawUrl) {
    var trimmed = String(rawUrl).trim();
    if (trimmed.length === 0) {
      return null;
    }
    for (var i = 0; i < trimmed.length; i += 1) {
      var code = trimmed.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        return null;
      }
    }
    try {
      var parsed = new URL(trimmed);
      if (!ALLOWED_LINK_PROTOCOLS[parsed.protocol.toLowerCase()]) {
        return null;
      }
      return parsed.href;
    } catch (_) {
      return null;
    }
  }

  function renderInlineMarkdown(rawLine) {
    var escaped = escapeHtml(rawLine);

    var codePlaceholders = [];
    var text = escaped.replace(/`([^`\n]+)`/g, function (_match, code) {
      var token = "\u0000CODE" + codePlaceholders.length + "\u0000";
      codePlaceholders.push("<code>" + code + "</code>");
      return token;
    });

    var linkPlaceholders = [];
    text = text.replace(
      /\[([^\]]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g,
      function (_match, label, rawHref) {
        var candidate = unescapeHtmlEntitiesForUrl(rawHref);
        var safeHref = sanitizeLinkUrl(candidate);
        var token = "\u0000LINK" + linkPlaceholders.length + "\u0000";
        if (safeHref !== null) {
          linkPlaceholders.push(
            '<a href="' + escapeHtml(safeHref) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>",
          );
        } else {
          linkPlaceholders.push(label);
        }
        return token;
      },
    );

    text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

    text = text.replace(/\u0000LINK(\d+)\u0000/g, function (_m, idx) {
      return linkPlaceholders[Number(idx)] || "";
    });
    text = text.replace(/\u0000CODE(\d+)\u0000/g, function (_m, idx) {
      return codePlaceholders[Number(idx)] || "";
    });

    return text;
  }

  function renderSafeMarkdown(source) {
    var normalized = String(source || "").replace(/\r\n?/g, "\n");
    if (normalized.trim().length === 0) {
      return "";
    }

    var lines = normalized.split("\n");
    var blocks = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i] || "";

      if (line.trim().length === 0) {
        i += 1;
        continue;
      }

      var fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(line);
      if (fenceMatch !== null) {
        var lang = fenceMatch[1] || "";
        var codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i] || "")) {
          codeLines.push(lines[i] || "");
          i += 1;
        }
        if (i < lines.length) {
          i += 1;
        }
        var classAttr = lang.length > 0 ? ' class="language-' + escapeHtml(lang) + '"' : "";
        blocks.push("<pre><code" + classAttr + ">" + escapeHtml(codeLines.join("\n")) + "</code></pre>");
        continue;
      }

      var headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
      if (headingMatch !== null) {
        var level = headingMatch[1].length;
        var content = headingMatch[2] || "";
        blocks.push("<h" + level + ">" + renderInlineMarkdown(content) + "</h" + level + ">");
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        var quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i] || "")) {
          quoteLines.push((lines[i] || "").replace(/^>\s?/, ""));
          i += 1;
        }
        blocks.push("<blockquote>" + quoteLines.map(renderInlineMarkdown).join("<br>") + "</blockquote>");
        continue;
      }

      if (/^[-*]\s+/.test(line)) {
        var ulItems = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i] || "")) {
          ulItems.push("<li>" + renderInlineMarkdown((lines[i] || "").replace(/^[-*]\s+/, "")) + "</li>");
          i += 1;
        }
        blocks.push("<ul>" + ulItems.join("") + "</ul>");
        continue;
      }

      if (/^\d+\.\s+/.test(line)) {
        var olItems = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i] || "")) {
          olItems.push("<li>" + renderInlineMarkdown((lines[i] || "").replace(/^\d+\.\s+/, "")) + "</li>");
          i += 1;
        }
        blocks.push("<ol>" + olItems.join("") + "</ol>");
        continue;
      }

      var paraLines = [];
      while (
        i < lines.length &&
        (lines[i] || "").trim().length > 0 &&
        !/^```/.test(lines[i] || "") &&
        !/^#{1,6}\s+/.test(lines[i] || "") &&
        !/^>\s?/.test(lines[i] || "") &&
        !/^[-*]\s+/.test(lines[i] || "") &&
        !/^\d+\.\s+/.test(lines[i] || "")
      ) {
        paraLines.push(lines[i] || "");
        i += 1;
      }
      blocks.push("<p>" + paraLines.map(renderInlineMarkdown).join("<br>") + "</p>");
    }

    return blocks.join("\n");
  }

  globalScope.renderSafeMarkdown = renderSafeMarkdown;
})(window);
