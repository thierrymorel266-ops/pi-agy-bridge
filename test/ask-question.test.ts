import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { promptQuestionViaPiUi } from "../src/features/ask-question.ts";

function form(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { mode: "form", message: "Choose settings", requestedSchema: { type: "object", properties, required } };
}

function dialogs(...replies: Array<string | undefined>) {
  return {
    async select(title: string, options: string[]) {
      assert.match(title, /Antigravity/);
      const reply = replies.shift();
      if (reply === undefined) return undefined;
      const found = options.find((o) => o.includes(reply));
      assert.ok(found, `Expected ${reply} in ${options.join(", ")}`);
      return found;
    },
    async input() { return replies.shift(); },
  };
}

describe("Antigravity ACP form questions", () => {
  it("keeps the original ids, collects all fields and reviews the typed answers", async () => {
    const params = form({
      color: { type: "string", oneOf: [{ title: "Red", const: "r" }, { title: "Blue", const: "b" }] },
      tags: { type: "array", minItems: 1, items: { anyOf: [{ title: "Docs", const: "doc" }, { title: "Tests", const: "test" }] } },
      enabled: { type: "boolean" },
      count: { type: "integer", minimum: 1, maximum: 10 },
      note: { type: "string", minLength: 2 },
    });
    const ui = dialogs("Blue", "Docs", "Tests", "完成", "否", "0", "2", "x", "hello", "提交");
    assert.deepEqual(await promptQuestionViaPiUi(ui, params), {
      action: "accept", content: { color: "b", tags: ["doc", "test"], enabled: false, count: 2, note: "hello" },
    });
  });

  it("supports review, optional fields, explicit decline and dismissal without partial answers", async () => {
    const params = form({ target: { type: "string", enum: ["A", "B"] }, optional: { type: "string" } }, ["target"]);
    assert.deepEqual(await promptQuestionViaPiUi(dialogs("A", "", "修改", "B", "", "提交"), params), {
      action: "accept", content: { target: "B" },
    });
    assert.deepEqual(await promptQuestionViaPiUi(dialogs("A", "", "拒绝"), params), { action: "decline" });
    assert.deepEqual(await promptQuestionViaPiUi(dialogs("A", undefined), params), { action: "cancel" });
    assert.deepEqual(await promptQuestionViaPiUi(undefined, params), { action: "cancel" });
  });

  it("never submits if the turn was cancelled while the review dialog was open", async () => {
    const controller = new AbortController();
    const ui = dialogs("value");
    ui.select = async () => { controller.abort(); return "提交"; };
    const params = form({ value: { type: "string" } });
    assert.deepEqual(await promptQuestionViaPiUi(ui, params, controller.signal), { action: "cancel" });
  });

  it("preserves typed enum values for numbers", async () => {
    const params = form({ port: { type: "integer", oneOf: [{ const: 8000, title: "Dev" }, { const: 8001, title: "Test" }] } });
    assert.deepEqual(await promptQuestionViaPiUi(dialogs("Test", "提交"), params), { action: "accept", content: { port: 8001 } });
  });

  it("does not guess answers for unsupported forms or empty required choices", async () => {
    const ui = dialogs("提交");
    assert.deepEqual(await promptQuestionViaPiUi(ui, form({ id: { type: "object" } })), undefined);
    assert.deepEqual(await promptQuestionViaPiUi(ui, form({ id: { type: "string", enum: [] } })), undefined);
    assert.deepEqual(await promptQuestionViaPiUi(ui, form({}, ["id"])), undefined);
    assert.deepEqual(await promptQuestionViaPiUi(ui, form({ id: { type: "string", minLength: 6, maxLength: 2 } })), undefined);
    assert.deepEqual(await promptQuestionViaPiUi(ui, form({ first: { type: "string" }, other: { type: "object" } })), undefined);
  });
});
