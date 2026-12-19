// screens-shared.js headingStyleOnce: a page's run of "two heading styles" is one item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { headingStyleOnce } from "../site/lib/screens-shared.js";

test("a run of MD003 on a page is one item at line 1, saying what to look for; other problems stay", () => {
  const p = (path, line, rule) => ({ path, line, rule, words: "w", context: "c", range: [1, 2] });
  const out = headingStyleOnce([p("a.md", 7, "MD003"), p("a.md", 9, "MD003"), p("a.md", 12, "MD022"), p("a.md", 21, "MD003"), p("b.md", 3, "MD003")]);
  assert.equal(out.length, 3);
  assert.deepEqual([out[0].path, out[0].line, out[0].rule], ["a.md", 1, "MD003"]);
  assert.match(out[0].words, /^A line near the top reads as a heading: .*all 3 of the page's # headings/);
  assert.equal(out[0].range, null);
  assert.equal(out[1].rule, "MD022");
  assert.deepEqual([out[2].path, out[2].line], ["b.md", 3], "one or two on a page: as they are");
});
