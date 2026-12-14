import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** A model-only question tool for tests. No user packages or settings are needed. */
export default function registerTestQuestions(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "ask_user",
    label: "Ask",
    description: "Ask a single question or a batch of independent questions.",
    exposure: "model-only",
    executionMode: "sequential",
    parameters: Type.Object({
      question: Type.Optional(Type.String()),
      options: Type.Optional(Type.Array(Type.Object({ title: Type.String() }))),
      allowMultiple: Type.Optional(Type.Boolean()),
      allowFreeform: Type.Optional(Type.Boolean()),
      questions: Type.Optional(Type.Array(Type.Object({ question: Type.String() }), { minItems: 2 })),
    }),
    async execute(_id, args, signal, _onUpdate, ctx) {
      if (!ctx.hasUI) throw new Error("Interactive session required");
      const questions = args.questions ?? (args.question ? [{ question: args.question }] : []);
      const answers: string[] = [];
      for (const { question } of questions) {
        const answer = args.options
          ? await ctx.ui.select(question, args.options.map(({ title }) => title), { signal })
          : await ctx.ui.input(question, undefined, { signal });
        if (answer === undefined) throw new Error("Cancelled");
        answers.push(answer);
      }
      return { content: answers.map((text) => ({ type: "text" as const, text })), details: {} };
    },
  });
}
