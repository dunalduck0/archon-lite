const assert = require("node:assert/strict");
const test = require("node:test");
const { slugify, wordCount } = require("../src/text.js");

test("slugify lowercases and joins words with single dashes", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  assert.equal(slugify("Archon--Lite v1.0"), "archon-lite-v1-0");
});

test("wordCount counts words separated by any whitespace", () => {
  assert.equal(wordCount("one two\tthree\nfour"), 4);
  assert.equal(wordCount("   "), 0);
});
