export * as Question from "./question.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

const Option = Schema.Struct({
  label: Schema.String.annotate({ description: "Display text (1-5 words, concise)" }),
  description: Schema.String.annotate({ description: "Explanation of choice" }),
})

export const When = Schema.Struct({
  key: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "Key of an earlier question to check" }),
  op: Schema.Literals(["eq", "neq"]).annotate({
    description:
      'Comparison operator: "eq" matches an equal answer (or inclusion for multiple-choice), "neq" matches any other answer',
  }),
  value: Schema.String.annotate({ description: "Option label (or answer text) to compare against" }),
}).annotate({ identifier: "Question.When" })
export interface When extends Schema.Schema.Type<typeof When> {}

const base = {
  key: Schema.String.check(Schema.isMinLength(1))
    .pipe(optional)
    .annotate({ description: "Optional unique identifier referenced by later questions' `when` conditions" }),
  question: Schema.String.annotate({ description: "Complete question" }),
  header: Schema.String.annotate({ description: "Very short label (max 30 chars)" }),
  options: Schema.Array(Option).annotate({ description: "Available choices" }),
  multiple: Schema.Boolean.pipe(optional).annotate({ description: "Allow selecting multiple choices" }),
  when: Schema.Array(When)
    .pipe(optional)
    .annotate({ description: "Only show this question when all conditions match earlier answers" }),
}

export const Prompt = Schema.Struct(base).annotate({ identifier: "Question.Prompt" })
export interface Prompt extends Schema.Schema.Type<typeof Prompt> {}

export const Answer = Schema.Array(Schema.String).annotate({ identifier: "Question.Answer" })
export type Answer = typeof Answer.Type
