# Skill setup: Claude Code

`.claude/settings.json` declares the `cursor-plugins` marketplace and the `mattpocock` marketplace. It also enables the `pstack` plugin and the `mattpocock-skills` plugin. Claude Code offers to install both plugins when you trust this folder.

If a plugin is missing, install it from the repository root:

```bash
claude plugin marketplace add cursor/plugins
claude plugin install pstack@cursor-plugins
claude plugin marketplace add mattpocock/skills
claude plugin install mattpocock-skills@mattpocock
```

The setup is complete when `claude plugin list` shows both plugins as enabled. A new session loads the skills.

`.claude/rules/pstack.md` sets the model for each pstack role. Claude Code loads that rule in each session.
