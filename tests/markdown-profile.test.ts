import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { applyFixes } from "markdownlint";
import type { Rule } from "markdownlint";
import { lint } from "markdownlint/sync";

import noRelativeSkillLinks from "../rules/no-relative-skill-links.ts";
import proseFormat from "../rules/prose-format.ts";
import tableSeparators from "../rules/table-separators.ts";

const violations = (rule: Rule, markdown: string, name = "input.md") =>
  lint({
    config: { default: false, [rule.names[0]]: true },
    customRules: [rule],
    strings: { [name]: markdown }
  })[name] ?? [];

await test("prose formatting reports joins without rewriting the source", () => {
  const valid = readFileSync(
    new URL("fixtures/prose-format/valid.md.txt", import.meta.url),
    "utf-8"
  );
  const invalid = readFileSync(
    new URL("fixtures/prose-format/invalid.md.txt", import.meta.url),
    "utf-8"
  );
  assert.deepEqual(violations(proseFormat, valid), []);
  const errors = violations(proseFormat, invalid);
  assert.deepEqual(
    errors.map(({ lineNumber, errorDetail }) => [lineNumber, errorDetail]),
    [1, 3, 5, 7, 9, 12, 14, 16].map((line) => [
      line,
      line === 7 || line === 16
        ? "Do not join prose with semicolons."
        : "Put each sentence on its own source line."
    ])
  );
  assert.equal(applyFixes(invalid, errors), invalid);
});

await test("table separators require three hyphens and preserve alignment", () => {
  const valid =
    "| A | B | C | D |\n| --- | --- | :---: | ---: |\n| 1 | 2 | 3 | 4 |\n";
  const invalid =
    "| A | B | C | D |\n| -- | ----- | :-: | ---: |\n| 1 | 2 | 3 | 4 |\n";
  const errors = violations(tableSeparators, invalid);
  assert.deepEqual(violations(tableSeparators, valid), []);
  assert.deepEqual(
    errors.map(({ lineNumber, errorRange }) => [lineNumber, errorRange]),
    [
      [2, [3, 2]],
      [2, [8, 5]],
      [2, [17, 1]]
    ]
  );
  assert.equal(applyFixes(invalid, errors), valid);
  assert.deepEqual(
    violations(tableSeparators, "| A | B |\n| --- | --- |\n| -- | ---- |\n"),
    []
  );
  assert.deepEqual(
    violations(tableSeparators, "```markdown\n| A |\n| - |\n```\n"),
    []
  );
});

await test("relative skill links report encoded paths and leave other links intact", () => {
  const invalid = "Use [skill](../other/%53KILL.md).\n";
  const errors = violations(noRelativeSkillLinks, invalid);
  assert.partialDeepStrictEqual(errors, [
    { lineNumber: 1, errorRange: [13, 19] }
  ]);
  assert.equal(applyFixes(invalid, errors), invalid);
  assert.partialDeepStrictEqual(
    violations(
      noRelativeSkillLinks,
      "Use [skill][s].\n\n[s]: ../other/%53KILL.md\n"
    ),
    [{ lineNumber: 3, errorRange: [6, 19] }]
  );
  assert.partialDeepStrictEqual(
    violations(
      noRelativeSkillLinks,
      '"[quoted](../quoted/SKILL.md)" and **[action](../local/SKILL.md)**.\n\n' +
        "> [skip](../skip/SKILL.md)\n\n> [!NOTE]\n> [check](../note/SKILL.md)\n"
    ),
    [
      { lineNumber: 1, errorRange: [47, 17] },
      { lineNumber: 6, errorRange: [11, 16] }
    ]
  );
  for (const valid of [
    "Use [skill](https://example.org/SKILL%2emd).\n",
    "Use [guide](../guide.md?next=../SKILL.md).\n",
    "Use [skill](../other%2fSKILL.md).\n",
    "```md\n[skill](../other/SKILL%2emd)\n```\n"
  ]) {
    assert.deepEqual(violations(noRelativeSkillLinks, valid), []);
  }
});
