// It's the user and the machine: no file may gain a person's name or a home-folder path.
// See tools/check-generic.mjs; heal a file, then `node tools/check-generic.mjs --update`.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain .mjs module
import { growth } from "../check-generic.mjs";

test("no file gains a person's name or a home-folder path", () => {
  const grown = growth() as { file: string; was: number; now: number; lines: string[] }[];
  assert.deepEqual(grown.map((g) => `${g.file}: ${g.was} → ${g.now}\n  ${g.lines.join("\n  ")}`), []);
});
