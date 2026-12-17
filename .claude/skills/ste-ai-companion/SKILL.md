---
name: ste-ai-companion
description: Use this skill before you write any English prose for a person. This includes chat replies, Markdown files, commit messages, pull request text and code comments. It gives the sentence, word, list and code shapes that the ste-ai linter accepts, so the first draft passes. Use it even when the user does not mention style, plain English, STE or the linter. Do not use it for code, quoted error output, text that you copy without change, prompts to subagents or reports that a subagent writes for its parent agent.
---

# Write prose that the ste-ai linter accepts

The ste-ai linter checks prose against a provisional controlled-English rule pack. The `PreToolUse` hook in `hooks/hooks.json` runs it when you write a lower-case `.md` file. Each `error` finding stops the write until you rewrite the text. A hook for chat replies is planned, but it is not installed yet. Write to these shapes and the linter has nothing to report.

This pack is not ASD-STE100. Do not tell the user that text conforms to ASD-STE100.

The examples in this file are in backticks because the linter does not check backticked text. The linter checks text in double quotes, so a bad example in quotes fails.

## Sentences

- Put one statement in each sentence. Split the sentence at "and", "which", "so" or "but" when both parts can stand alone.
- Write the subject first, then the verb, then the object.
- Use the active voice. Write `The hook blocks the write`, not `The write is blocked by the hook`.
- Keep each sentence short. A sentence at the word count below gets a grade score, and long words make it fail. Split it before it gets that long.
- Use no more commas than the limit below. Split the sentence before you add one more.
- Write no contractions. Write `it is`, `do not`, `I am` and `here is`.

## Instructions and descriptions

The linter reads a sentence that starts with a bare verb as an instruction. Instructions get stricter checks.

- Give one action in each instruction. Write `Open the file. Add the entry.` in place of `Open the file and add the entry`.
- Do not join two verbs with `and`, `then` or `or` in an instruction. Write `Push the change. The CI job then runs again.` in place of `Push the change and let the CI job run again`.
- A word after `and` can look like a second verb to the linter. Examples are `fix`, `network` and `prop`. Split the sentence, or move the word away from `and`.
- Repeat the article when two nouns follow one verb. Write `Replace the gasket and the seal.` The linter can read the shorter form as two actions.
- Put each numbered step in one sentence. Do not put a reason or a note in a step. Put it in a paragraph after the list.
- Do not put parentheses in an instruction. Write the extra text as its own sentence.
- Start a description with its subject. Write `I added a flag.` or `The CLI now reads standard input.` in place of `Added a flag`.

## Punctuation

- Do not use a semicolon. Write two sentences.
- Do not use an exclamation mark or an ellipsis.
- Do not put a slash between two words. Write "or" or "and". Put a tool name such as `Write` in backticks.

## Words

- Use the short common word. The replacement list below comes from the rule pack.
- Use the same term for the same thing in all of the text.
- Introduce an abbreviation at its first use in a new file or on a new subject in the chat. Write the full term and then the abbreviation in parentheses, as in `pull request (PR)`. Do this in a description, because an instruction must not contain parentheses.
- A term that the reader already uses needs no introduction. In a chat, this includes each term that the user wrote. Common computing terms such as API, CLI, JSON and URL also need none.
- The linter does not check abbreviations by default. If the reader asks what a term means, give the full term in the next reply.
- Put a space between a number and its unit, as in `25 Nm`. Use a full stop as the decimal mark.

## Lists

- Give every item in one list the same end punctuation. Use a full stop on all items, or on none.
- Start every item in one list with the same kind of text. Use a capital letter for all items, or a code span for all items.
- Do not start a list item with a digit or with a lower-case word such as `npm`. Put the name in a code span. You can also start the item with a different word.

## Code, paths, errors and quotes

The linter does not check text in a code span or a fenced code block. Use these for all literal text.

- Put every file path, command, flag, identifier and tool name in backticks.
- Copy an error message exactly into a code span or a fenced block. Do not rewrite it to pass the linter.
- Write your own sentence around the literal text. Your sentence must pass the linter.

## Chat reply shape

Use this shape for a reply:

```markdown
<One sentence that gives the answer or the result.>

- `<path or name>`: <one short statement>.
- `<path or name>`: <one short statement>.

<One question, if you need a decision from the user.>
```

## Limits and replacements

Read these values from the block below. Do not copy them into other files. A script writes this block from the rule pack.

<!-- BEGIN GENERATED: ste-ai rule pack summary. Do not edit by hand. -->

- The linter scores a sentence for grade level only when it has 20 words or more. Keep every sentence below this length. Split a sentence that reaches it.
- The grade limit is 7 for an instruction and 8 for a description.
- A sentence can have 3 commas at most.
- A numbered step can have 1 sentence at most.

Use the word on the right in place of the word on the left:

`utilise`, `utilize`, `utilisation`, `utilization`: `use`. `whilst`: `while`. `amongst`: `among`. `commence`, `initiate`: `start`. `endeavour`, `endeavor`, `attempt`: `try`. `ascertain`: `find out`. `facilitate`, `assist`: `help`. `necessitate`: `need`. `terminate`: `stop` or `end`. `obtain`: `get`. `purchase`: `buy`. `demonstrate`: `show`. `expedite`: `hurry`. `furnish`: `give`. `comprise`: `include` or `have`. `deem`: `think`. `approximately`, `with regard to`, `with respect to`: `about`. `sufficient`: `enough`. `additional`: `more`. `numerous`: `many`. `aforementioned`: `this` or `that`. `hereinafter`: `after this`. `thereof`: `of it`. `therein`: `in it`. `thereby`, `thus`, `hence`: `so`. `wherein`: `where`. `henceforth`: `from now on`. `notwithstanding`: `despite`. `moreover`, `furthermore`: `also`. `nevertheless`, `nonetheless`: `but`. `prior to`: `before`. `subsequent to`: `after`. `in order to`, `for the purpose of`: `to`. `in the event that`, `in the event of`: `if`. `at this point in time`: `now`. `a number of`: `some` or `many`. `the majority of`: `most`. `is able to`, `are able to`, `has the ability to`: `can`. `in the vicinity of`: `near`. `in conjunction with`: `with`. `in accordance with`: `as given in`. `due to the fact that`: `because`.

[The full word list](references/word-list.md) has every word and phrase in the pack. Read it when you are not sure about a formal word or a long phrase.

<!-- END GENERATED -->

## Check your work

1. Write the draft to these shapes.
2. For a file, run `npx textlint <path>` before you finish.
3. Rewrite each sentence that has an `error` finding with the fix in the message.
4. Run the linter again until it reports no `error` line.

The planned chat hook will give the same findings for a reply. When it is installed, rewrite only the sentences that it names. Then send the corrected reply once. Do not argue with a finding in the reply.

## Gotchas

- The linter does not find every contraction or every form of a word. Write `I am` and `used` anyway, so the text stays correct when the linter improves.
- An `info` finding marked `review-required` does not stop your work. Do not rewrite text only to remove one.
- A list item that ends with a quote mark or a backtick after the full stop fails the list punctuation check. Put the full stop last.
- The linter checks text in double quotes and in a blockquote. Put quoted output in a code span or a fenced block.
