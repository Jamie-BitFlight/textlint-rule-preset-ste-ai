# Skill setup: oh-my-pi

The oh-my-pi harness (`omp`) does not read `.claude/settings.json`. It installs plugins in its own registry, `~/.omp/plugins/`. It accepts the Claude Code marketplace format. Install both plugins with these commands:

```bash
omp plugin marketplace add cursor/plugins
omp plugin install pstack@cursor-plugins
omp plugin marketplace add mattpocock/skills
omp plugin install mattpocock-skills@mattpocock
```

The setup is complete when a new `omp` session lists the pstack skills and the Matt Pocock skills.

The `omp` harness does not load `.claude/rules/pstack.md`. That file names Claude models for each pstack role. When a pstack skill asks for the model of a role, read that file. Then choose the `omp` model of the same size.
