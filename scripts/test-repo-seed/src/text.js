// Small, dependency-free helpers the agent extends in Archon-Lite's live scenarios (CommonJS).

function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function wordCount(text) {
  return String(text).trim().split(/\s+/).filter(Boolean).length;
}

module.exports = { slugify, wordCount };
