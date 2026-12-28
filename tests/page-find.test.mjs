import { test } from "node:test";
import assert from "node:assert/strict";
import { collectHits, literalPattern, indexFrom } from "../src/lib/pageFind.ts";
function find(text, query, exact = false, offset = 0) {
  const hits = [];
  const re = literalPattern(query, exact);
  if (re) collectHits(re, text, offset, hits);
  return hits;
}
test("page search handles regex symbols literally, including Markdown links", () => {
  assert.deepEqual(find("⏳ [[项目]] x", "[[项目]]"), [{ from: 2, to: 8 }]);
  assert.deepEqual(find("ab.*?cd .*?", ".*?"), [{from:2,to:5}, {from:8,to:11}]);
  assert.deepEqual(find("大纲", ""), []);
});
test("mixed language search retains original UTF-16 offsets", () => {
  assert.deepEqual(find("İ😀A a", "a", false, 2), [{from:5,to:6}, {from:7,to:8}]);
  assert.deepEqual(find("İ😀A a", "a", true), [{from:5,to:6}]);
});
test("find is non-overlapping and wraps after final result", () => {
  const hits = find("aaaaa", "aa");
  assert.equal(hits.length, 2);
  assert.equal(indexFrom(hits, 1), 1);
  assert.equal(indexFrom(hits, 4), 0);
  assert.equal(indexFrom([], 0), -1);
});
