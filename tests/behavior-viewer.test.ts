import { readFile } from "node:fs/promises";

import { expect, test } from "playwright/test";

test.use({ offline: true });

const viewer = new URL(
  "../src/main/resources/viewer/behavior.html",
  import.meta.url
);
const sequence = `<< ${Array.from({ length: 50 }, (_, index) => index + 1).join(",\n   ")} >>`;

const initialViolation = {
  exitCode: 12,
  failed: true,
  stdout: `@!@!@STARTMSG 2107:1 @!@!@
Invariant Safety is violated by the initial state:
x = ${sequence}

@!@!@ENDMSG 2107 @!@!@
`
};

const sampledBehavior = {
  exitCode: 0,
  failed: false,
  behavior: String.raw`---- MODULE behavior_0_0 ----
STATE_1 ==
/\ x = ${sequence}
/\ z = 0

STATE_2 ==
/\ x = ${sequence}
/\ z = 1

====
`
};

const numberedCounterexample = {
  exitCode: 12,
  failed: true,
  stdout: String.raw`@!@!@STARTMSG 2217:4 @!@!@
1: <Initial predicate>
/\ x = ${sequence}
/\ z = 0

@!@!@ENDMSG 2217 @!@!@
@!@!@STARTMSG 2217:4 @!@!@
2: <Next>
/\ x = ${sequence}
/\ z = 1

@!@!@ENDMSG 2217 @!@!@
`
};

const cases = [
  {
    name: "an initial invariant violation",
    result: initialViolation,
    heading: "Counterexample",
    states: 1
  },
  {
    name: "a sampled behavior",
    result: sampledBehavior,
    heading: "Sampled behavior",
    states: 2
  },
  {
    name: "a numbered counterexample",
    result: numberedCounterexample,
    heading: "Counterexample",
    states: 2
  }
];

const resultFile = (result: Record<string, unknown>) => ({
  buffer: Buffer.from(
    JSON.stringify({
      signal: null,
      stdout: "",
      stderr: "",
      truncated: false,
      ...result
    })
  ),
  mimeType: "application/json",
  name: "result.json"
});

for (const { name, result, heading, states } of cases) {
  test(`imports the complete multiline value in ${name}`, async ({ page }) => {
    await page.goto(viewer.href);
    await page
      .getByLabel("TLC result (.json)")
      .setInputFiles(resultFile(result));

    await expect(page.getByRole("heading", { level: 2 })).toHaveJSProperty(
      "textContent",
      heading
    );
    const rows = page
      .getByRole("table", { name: "Variable values" })
      .getByRole("row");
    const x = rows.filter({
      has: page.getByRole("rowheader", { name: "x", exact: true })
    });
    await expect(x.getByRole("cell").last()).toHaveJSProperty(
      "textContent",
      sequence
    );
    if (states === 2) {
      await page.getByRole("button", { name: "Next", exact: true }).click();
      expect(await x.getByRole("cell").allTextContents()).toEqual([
        sequence,
        sequence
      ]);
      const z = rows.filter({
        has: page.getByRole("rowheader", { name: /^z/u })
      });
      expect(await z.getByRole("cell").allTextContents()).toEqual(["0", "1"]);
    }
  });
}

const shareCases = [
  {
    action: "navigate",
    error: false,
    status: "State 1 shared with this thread."
  },
  {
    action: "navigate",
    error: true,
    status: "The host could not share state 1."
  },
  {
    action: "stay",
    error: false,
    status: "State 2 shared with this thread."
  },
  { action: "clear", error: false, status: "" },
  { action: "replace", error: true, status: "TLC result loaded." }
] as const;

for (const { action, error, status } of shareCases) {
  test(`shares a state and handles the ${error ? "error" : "success"} reply after ${action}`, async ({
    page
  }) => {
    const html = await readFile(viewer, "utf-8");
    await page.evaluate(
      (source) => {
        const request = document.createElement("pre");
        const iframe = document.createElement("iframe");
        iframe.sandbox.add("allow-scripts");
        window.addEventListener(
          "message",
          (
            event: MessageEvent<{
              id: number;
              method: string;
              params?: { content: { type: string; text: string }[] };
            }>
          ) => {
            if (event.source === iframe.contentWindow) {
              if (event.data.method === "ui/initialize") {
                iframe.contentWindow?.postMessage(
                  {
                    jsonrpc: "2.0",
                    id: event.data.id,
                    result: {
                      hostCapabilities: { updateModelContext: { text: {} } }
                    }
                  },
                  "*"
                );
              } else if (event.data.method === "ui/update-model-context") {
                request.dataset.id = String(event.data.id);
                request.textContent = JSON.stringify(
                  event.data.params?.content.map(({ type, text }) => ({
                    type,
                    data: JSON.parse(text) as unknown
                  }))
                );
              }
            }
          }
        );
        iframe.srcdoc = source;
        document.body.append(request, iframe);
      },
      html.replace("</body>", "<script>connectViewer();</script></body>")
    );

    const app = page.frameLocator("iframe");
    const input = app.getByLabel("TLC result (.json)");
    const next = app.getByRole("button", { name: "Next", exact: true });
    const share = app.getByRole("button", { name: "Share selected state" });
    const feedback = app.locator("#status");
    await input.setInputFiles(resultFile(sampledBehavior));
    if (action === "stay") {
      await next.click();
    }
    await share.click();

    const hostRequest = page.locator("pre[data-id]");
    await hostRequest.waitFor();
    const id = Number(await hostRequest.getAttribute("data-id"));
    const content: unknown = JSON.parse(
      (await hostRequest.textContent()) ?? ""
    );
    expect(content).toEqual([
      {
        type: "text",
        data: {
          kind: "Sampled behavior",
          state: action === "stay" ? 2 : 1,
          variables: { x: sequence, z: action === "stay" ? "1" : "0" }
        }
      }
    ]);

    if (action === "navigate") {
      await next.click();
      await expect(app.locator("#position")).toHaveValue("2");
    } else if (action === "clear") {
      await app.getByRole("button", { name: "Clear", exact: true }).click();
    } else if (action === "replace") {
      await input.setInputFiles(resultFile(numberedCounterexample));
      await app.getByRole("heading", { name: "Counterexample" }).waitFor();
    }

    await page.locator("iframe").evaluate(
      (iframe: HTMLIFrameElement, reply) => {
        iframe.contentWindow?.postMessage(reply, "*");
      },
      {
        jsonrpc: "2.0",
        id,
        ...(error
          ? { error: { code: -32_000, message: "Rejected" } }
          : { result: {} })
      }
    );
    await expect(app.locator("#share")).toBeEnabled();
    await expect(feedback).toHaveJSProperty("textContent", status);
  });
}
