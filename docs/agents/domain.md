# Domain docs

This file tells the engineering skills how to use the domain documents of this repository. This repository has one bounded context.

## Read these documents before you explore

An architecture decision record (ADR) records one design decision.

- Read `GLOSSARY.md` at the root of the repository.
- Read each ADR in `docs/adr/` that is about the area of your work.

If one of these files does not exist, continue and say nothing about it. Do not suggest that someone writes it now. The `/domain-modeling` skill writes these files when a term or a decision is settled. The `/grill-with-docs` skill and the `/improve-codebase-architecture` skill start the `/domain-modeling` skill.

## File structure

```text
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-example-decision.md
│   └── 0002-another-decision.md
└── src/
```

## Use the terms in the glossary

Your output can name a domain concept, for example in an issue title, a test name or a proposal. Then use the term that `GLOSSARY.md` gives for that concept. Do not use a synonym that the glossary tells you to avoid.

The glossary can lack the concept that you need. Then one of these two conditions is true:

- You invent a term that the project does not use. Think again about the term.
- The glossary has a gap. Record the gap for the `/domain-modeling` skill.

## Report a conflict with an ADR

Your output can contradict an ADR. Then say so in your output. Do not override the ADR without a word. Use this shape:

> _This contradicts ADR-0007 (event-sourced orders). It is worth a new discussion because of this reason._
