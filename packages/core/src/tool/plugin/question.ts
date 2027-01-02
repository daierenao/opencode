export * as QuestionTool from "./question.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { ToolFailure } from "@opencode/ai/effect"
import { Effect, Schema } from "effect"
import { CodeModeTool } from "../../codemode/tool.js"
import { Form } from "../../form.js"
import { Permission } from "../../permission.js"
import { Question } from "@opencode/schema/question"

export const name = "question"

export const description = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- A "Type your own answer" option is added automatically; don't include a separate option for free form answers
- Set \`multiple: true\` to allow selecting more than one option
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label
- To ask conditional follow-up questions in a single call, give earlier questions a unique \`key\` and add \`when\` conditions (\`[{ key, op: "eq" | "neq", value }]\`) on later questions
- Every condition in \`when\` must hold (AND) for a question to be shown; \`key\` must reference an earlier question, \`value\` matches the option's \`label\` (or inclusion when \`multiple: true\`), and an unanswered or skipped referenced question makes the condition false`

export const Input = Schema.Struct({
  questions: Schema.Array(Question.Prompt).check(Schema.isNonEmpty()).annotate({ description: "Questions to ask" }),
})

export const Output = Schema.Struct({
  answers: Schema.Array(Question.Answer),
  skipped: Schema.optionalKey(Schema.Array(Schema.Boolean)),
})
export type Output = typeof Output.Type

export class CancelledError extends Schema.TaggedError<CancelledError>()("QuestionTool.CancelledError", {}) {
  override get message() {
    return "The user dismissed this question"
  }
}

export const toModelContent = (
  questions: ReadonlyArray<Question.Prompt>,
  answers: ReadonlyArray<Question.Answer>,
  skipped?: ReadonlyArray<boolean>,
) => {
  const formatted = questions
    .map((question, index) => {
      if (skipped?.[index]) return `"${question.question}"="Skipped"`
      return `"${question.question}"="${answers[index]?.length ? answers[index].join(", ") : "Unanswered"}"`
    })
    .join(", ")
  return `User has answered your questions: ${formatted}. You can now continue with the user's answers in mind.`
}

export const Plugin = {
  id: "opencode.tool.question",
  effect: Effect.fn("QuestionTool.Plugin")(function* (ctx: Context) {
    const forms = yield* Form.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) => {
            const fields: [Form.Field, ...Form.Field[]] = [
              toField(input.questions[0], 0),
              ...input.questions.slice(1).map((question, index) => toField(question, index + 1)),
            ]
            return permission
              .assert({
                action: "question",
                resources: ["*"],
                ...Permission.invocation(context),
              })
              .pipe(
                Effect.mapError((error) => new ToolFailure({ message: "Permission denied: question", error })),
                Effect.andThen(CodeModeTool.Parent),
                Effect.andThen((parent) =>
                  forms
                    .ask({
                      sessionID: context.sessionID,
                      title: "Questions",
                      metadata: {
                        kind: "question",
                        tool: { messageID: context.messageID, id: parent ?? context.id },
                      },
                      fields,
                    })
                    .pipe(
                      Effect.catchTag("Form.InvalidFormError", (error) =>
                        Effect.fail(new ToolFailure({ message: error.message })),
                      ),
                      Effect.catchTag("Form.AlreadyExistsError", (error) => Effect.die(error)),
                    ),
                ),
                Effect.flatMap((state) => {
                  // Deliberate defect tunnel (see Permission.assert): a dismissal must dodge
                  // leaf `mapError` blankets so it never becomes model-facing tool output; it
                  // resurfaces as a typed failure at SessionModelRequest.executeTool.
                  // A dismissal with a message (e.g. from a non-interactive client) is ordinary
                  // model-facing feedback: the model continues instead of the step ending.
                  if (state.status === "cancelled" && state.message !== undefined)
                    return Effect.fail(new ToolFailure({ message: state.message }))
                  if (state.status === "cancelled") return Effect.die(new CancelledError())
                  const active = new Set(Form.activeFields(fields, state.answer).map((field) => field.key))
                  const skipped = fields.map((field) => !active.has(field.key))
                  const answers = fields.map((field): Question.Answer => {
                    if (!active.has(field.key)) return []
                    const value = state.answer[field.key]
                    if (value === undefined) return []
                    if (Array.isArray(value)) return Array.from(value)
                    return [String(value)]
                  })
                  const hasSkipped = skipped.some(Boolean)
                  const output: Output = hasSkipped ? { answers, skipped } : { answers }
                  return Effect.succeed({
                    output,
                    content: toModelContent(input.questions, output.answers, output.skipped),
                    metadata: hasSkipped ? { answers: output.answers, skipped } : { answers: output.answers },
                  })
                }),
              )
          },
        }),
      )
      .pipe(Effect.orDie)
  }),
}

function toField(question: Question.Prompt, index: number): Form.Field {
  return {
    key: question.key ?? `q${index}`,
    title: question.header,
    description: question.question,
    type: question.multiple === true ? "multiselect" : "string",
    options: question.options.map((option) => ({
      value: option.label,
      label: option.label,
      description: option.description,
    })),
    custom: true,
    ...(question.when !== undefined ? { when: question.when } : {}),
  }
}
