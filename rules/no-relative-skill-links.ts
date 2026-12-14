import type { MicromarkToken, Rule, RuleOnError } from "markdownlint";

import {
  alertPattern,
  protectText,
  protectedDocument,
  selectedDocument,
  skippedContainerTypes,
  tokensInOrder
} from "./markdown-prose.ts";

const isDestination = (token: MicromarkToken) =>
  token.type === "resourceDestination" ||
  token.type === "definitionDestination";

const descend = (token: MicromarkToken) =>
  !skippedContainerTypes.has(token.type) &&
  token.type !== "codeText" &&
  !isDestination(token) &&
  (token.type !== "blockQuote" || alertPattern.test(token.text));

const checkDestination = (
  token: MicromarkToken,
  onError: RuleOnError,
  protectedLines?: ReadonlyMap<number, string>
): void => {
  if (!isDestination(token)) {
    return;
  }
  const destination = token.text.replaceAll(/^<|>$/gu, "");
  const comparable = destination
    .replace(/[?#][\s\S]*$/u, "")
    .replaceAll(/%[\da-fA-F]{2}/gu, (escape) => {
      const decoded = String.fromCodePoint(
        Number.parseInt(escape.slice(1), 16)
      );
      return /^[\w.~-]$/u.test(decoded) ? decoded : escape;
    });
  const visible = protectedLines
    ?.get(token.startLine)
    ?.slice(token.startColumn - 1, token.endColumn - 1);
  if (
    (visible === undefined || visible.trim() !== "") &&
    !/^(?:[a-z][a-z\d+.-]*:|\/|#)/iu.test(destination) &&
    /(?:^|\/)SKILL\.md$/u.test(comparable)
  ) {
    onError({
      lineNumber: token.startLine,
      range: [
        token.startColumn,
        Math.max(1, token.endColumn - token.startColumn)
      ]
    });
  }
};

/**
 * Diagnose relative skill-file destinations without resolving or rewriting links.
 */
export default {
  description: "Use skill names instead of relative skill-file links",
  function: (params, onError) => {
    if (protectedDocument(params) || !selectedDocument(params)) {
      return;
    }
    for (const token of tokensInOrder(
      params.parsers.micromark?.tokens ?? [],
      (parent) => parent.type !== "paragraph" && descend(parent)
    )) {
      if (token.type === "paragraph") {
        const lines = new Map(
          protectText(token.text)
            .split(/\r\n|\r|\n/u)
            .map((line, index) => [
              token.startLine + index,
              `${" ".repeat(index === 0 ? token.startColumn - 1 : 0)}${line}`
            ])
        );
        for (const inline of tokensInOrder(token.children, descend)) {
          checkDestination(inline, onError, lines);
        }
      } else {
        checkDestination(token, onError);
      }
    }
  },
  names: ["docs/no-relative-skill-links"],
  parser: "micromark",
  tags: ["docs", "links"]
} satisfies Rule;
