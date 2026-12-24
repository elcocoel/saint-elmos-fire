// For the real Pi of a test run (real_acp_apps.py): a tool that asks the user, as an extension of the user's own would, and
// a "/" command with both of Pi's text dialogs. Pi has no question tool of its own, and its dialogs ask one thing at a time.
export default function (pi) {
  pi.registerTool({
    name: "question", label: "question", description: "Ask the user",
    parameters: { type: "object", required: ["questions"], properties: { questions: { type: "array", items: { type: "object" } } } },
    async execute(_id, params, _signal, _update, ctx) {
      const answers = [];
      for (const { question } of params.questions) answers.push(await ctx.ui.input(question));
      return { content: [{ type: "text", text: JSON.stringify(answers) }], details: {} };
    },
  });
  pi.registerCommand("ask", {
    description: "Ask two things",
    handler: async (_args, ctx) => {
      const name = await ctx.ui.input("What should the branch be called?", "fix/login");
      const note = await ctx.ui.editor("Edit the note", "First line\nSecond line");
      ctx.ui.notify(`Branch: ${name}\n\nNote: ${note}`);
    },
  });
}
