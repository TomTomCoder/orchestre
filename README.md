# Orchestre

**English** · [Français](README.fr.md)

**The control room for your agents in Claude Code.** Orchestre is a mod for Claude Code. It shows, live, what the session and its sub-agents are doing. It organises the work into levels of agents, with the right model at each level. It can also take a task from start to finish on its own: scoping, tests, CI, then the production release, behind guardrails the model cannot get round.

![The feed: one bar per turn and per sub-agent, above the input box](docs/images/feed.svg)

The display, counters, approvals and guardrails are computed by the mod's code, without going through the model, so they cost no tokens. The mod works in the Claude Code desktop app, in VS Code, on mobile and in the terminal, where the display is plain text.

> **Language:** the interface is available in English and French. It follows Claude Code's `language` setting and falls back to English; the mod's **Language** option forces `en` or `fr`. This guide shows the English labels.

## Contents

- [What Orchestre does](#what-orchestre-does)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Tutorial: up and running in 10 minutes](#tutorial-up-and-running-in-10-minutes)
- [Reference](#reference)
- [Observability with OpenTelemetry](#observability-with-opentelemetry)
- [What costs tokens](#what-costs-tokens)
- [Security and limitations](#security-and-limitations)
- [Development](#development)

## What Orchestre does

| Feature | In short |
|---|---|
| **Feed** | One animated bar per conversation turn and per sub-agent, with the current tool, the duration and the percentage. |
| **Gauge** | A line under the input box: context used, 5-hour limit, 7-day usage, estimated cost. |
| **Next step** | After each reply, a “What now?” card offering 4 follow-ups in one click. |
| **Pilot** | Scoping through questions, a green light asked by the mod, then local tests, CI and production on its own. |
| **Autonomous** | A button that turns off approval requests for the session, while keeping the safety refusals. |
| **Levels** | Main session (Opus), one orchestrator per workstream (Sonnet), executors (Haiku, or Sonnet for a complex task). |
| **Workstreams** | A board shared across your sessions: workstreams in progress, upcoming workstreams with a plan, workstreams still to scope. It also estimates how long Claude can keep going on its own. |
| **Handover** | Hands the work over to a fresh conversation without losing the thread, before the context fills up. |
| **Pen** | Rewrites your prompt into clear sections (goal, context, constraints…). |
| **Approvals** | Holds back sensitive commands (`git push`, `rm -rf`, migrations, deployments…) and asks for your approval. |

## How it works

Orchestre is a **mod**: a code module that Claude Code loads and that hooks into its events. It is called at the start and end of each turn, on every tool call, when a sub-agent starts, when part of the interface is drawn…

```
 You ──► Claude Code ──► events ──► Orchestre (hooks/register.tsx)
                                        │
           ┌────────────────────────────┼────────────────────────────┐
           ▼                            ▼                            ▼
   Drawing the interface        Local decisions               Stored state
   band, side panel, gauge,     command guard,                turns, agents, usage,
   animated SVG bars            model per level,              workstreams shared
                                pilot steps, CI (gh)          across sessions
```

- **Nothing goes through the model for the display.** The bars, gauge and side panel are drawn from what Claude Code gives the mod: usage, the list of agents, the tools called.
- **The mod decides, not the model.** The choice of model for each sub-agent, the refusal of a destructive command and the pilot's green-light question are code. The model cannot get round them by asking.
- **CI is checked by the mod itself**, with `gh run list`, never on the model's word.

## Installation

### Requirements

- **Claude Code 2.1.331 or later.** An older version refuses the mod.
- **For the pilot:** `git` and the [GitHub CLI](https://cli.github.com/) (`gh`), signed in with `gh auth login`. They are used to check CI.

### Option 1: from the GitHub marketplace (recommended)

In a Claude Code session open in a terminal:

```
/plugin install orchestre --marketplace TomTomCoder/orchestre
```

Answer `y` to add the marketplace, then press Enter to choose the "user" scope.

Or from a shell:

```bash
claude plugin install orchestre --marketplace TomTomCoder/orchestre
```

**In the desktop app**, where `/plugin` isn't available:
1. Click **+** next to the input box, then **Plugins**.
2. Choose **Add marketplace** and enter `TomTomCoder/orchestre`.
3. Choose **Add plugin**, then **orchestre**.

To update: `/plugin update`.

### Option 2: from a folder (zip or clone)

1. Put the code in `~/.claude/mods/orchestre`:
   ```bash
   git clone https://github.com/TomTomCoder/orchestre ~/.claude/mods/orchestre
   ```
2. Declare the folder in `~/.claude/settings.json`, in the `env` block. If `CLAUDE_CODE_PLUGIN_DIRS` already exists, add this folder to its value rather than replacing it:
   ```json
   {
     "env": {
       "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/orchestre"
     }
   }
   ```
3. Restart Claude Code.

### Recommended setting: allow level 2 agents

By default, a sub-agent cannot start sub-agents of its own. To use all three levels, add this line to the `env` block of `~/.claude/settings.json`, then restart Claude Code:

```json
"CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "2"
```

The side panel's **Delegation** tab reminds you if the setting is missing.

### Choose the language

The interface follows Claude Code's `language` setting and falls back to English. To force a language, set the mod's **Language** option (shown as « Langue / Language » in the plugin settings) to `en` or `fr`.

### Check the installation

Open a session and send a message. The **feed** appears above the input box, with a bar for your turn, and the **gauge** shows underneath. Type `/orchestre`: the side panel opens on the **Workstreams** tab.

## Tutorial: up and running in 10 minutes

### 1. Follow the work with the feed

Send Claude a request. A bar appears for your turn:

![Bar states: running, done, failed](docs/images/bar-states.svg)

- **Running:** the purple badge shows the tool in use (“Command”, “Reading”…) and moves forward with time. The dot matrix lights up behind it.
- **Done:** the badge turns green, with a tick and the duration. 100% appears next to it.
- **Failed or interrupted:** the badge turns red.
- **Sub-agents:** each sub-agent has its own band under the turn's bar, with its model, its action and its time.
- **Hover and close:** on the desktop, hovering over a line shows the elapsed time. The ✕ removes a line.

Finished turns are tucked into **Finished sessions**, collapsed by default.

### 2. Keep an eye on usage with the gauge

Under the input box, a line shows:
- the context used and its percentage;
- the time and usage left in the 5-hour window;
- usage over 7 days;
- the estimated cost at API prices;
- the share of the cache that was reused, and the time of the last exchange.

It is green up to 40%, amber above that, and red above 60%.

### 3. Carry on with the next-step card

After each reply, the **What now?** card offers four follow-ups:

1. Summarise what has just been done in a few lines
2. What is the next logical step?
3. Analyse all sessions and sub-sessions
4. Analyse all sessions and sub-sessions, and ask me questions one session at a time so I can decide and you can move forward on your own

A click, or keys **1** to **4**, sends the follow-up. **Other** (key **5**) lets you type your own, then **Send**; **Skip** closes the card. The ✕ closes it too and the arrow folds it away.

### 4. Hand a task to the pilot

Type `/pilote` followed by the task, for example:

```
/pilote Add a CSV export of invoices, with its tests
```

![The pilot: scoping, green light, then tests, CI and production on its own](docs/images/pilot.svg)

1. **Scoping.** Claude analyses the project and asks all its questions at once: scope, test command, branch, deployment. The recommended option comes first.
2. **Green light.** When the plan is ready, it's **the mod**, not the model, that asks you how to continue:
   - “Yes, all the way to production if CI is green”;
   - “Yes, but without production”;
   - “No, keep scoping”;
   - “Plan for later”, which files the plan in the **Workstreams** tab.
3. **Autonomous run.** Claude implements, runs the tests, pushes, waits for CI, then deploys if you allowed it. It asks no more questions and reports each step. The mod restarts it automatically at the end of each turn.

**Expected pain.** During scoping Claude weighs each decision (probability of having to change it × cost of changing it). It asks you only about the ones that are costly to undo (data schema, public API, migrations, file formats, infrastructure, security) and settles the rest itself. Those decisions appear in their own section of the green-light question.

**Linter.** If the project has a linter (a `lint` script in `package.json`, an eslint, biome, ruff or golangci config, or `Cargo.toml` for clippy), “tests ok” is accepted only after a successful lint command as well as a test command. Each command must run alone or after `cd … &&` (the `cd` must stay inside the project). Only harmless variables may precede a command (`CI`, `NODE_ENV`, `FORCE_COLOR`, `TZ`, `LANG`, `RUST_BACKTRACE`…; never `PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`), and options that run nothing (`--passWithNoTests`, `--version`, `--help`, `--collect-only`, `--no-run`, `--listTests`, `--exit-zero`…) do not count. clippy is required only if `cargo clippy --version` works. Monorepo forms (`pnpm -r lint`, `turbo run lint`, `nx lint`…) are recognised. Any file edit during the tests step cancels the test and lint evidence already collected.

**Release register.** At the green light, and again when “production ok” is accepted, the mod appends a line to `.orchestre/releases.jsonl` in the project (append-only, each line chained to the previous one by SHA-256). The `released` entry holds the full CI evidence, the deployment command actually run, the target environment (`production`, `staging`… deduced from the command, otherwise `unknown`) and the artefact digest if the command printed a `sha256:…`. A `failed_pause` entry records why the pilot stopped after 3 failures. `/registre` checks the chain, then shows the number of entries, the last release and the breakdown of ratings, or the first corrupted line. If the file cannot be written, a toast says so and the pilot carries on. Only `.orchestre/releases.jsonl` is ignored when the mod checks that the working tree is clean. The last successful deployment command is the one recorded (a `--dry-run`, `--help`, `--version` or a migration is never recorded as the release). Secrets are masked before writing (`--token=…`, `--password …`, `VAR=value`, `Bearer …`, `Authorization: …`, `user:password@` in URLs). If the chain is already broken, nothing is appended and a toast names the faulty line. If a `released` write fails, the entry is kept and retried every few seconds, and the rating is only asked once it is written.

While the pilot is on or autonomous mode is running, the model cannot write to `.orchestre/` (Write, Edit, NotebookEdit) nor modify `.orchestre/releases*` from Bash (redirections, `tee`, `sed -i`, `rm`, `mv`, `cp`, `truncate`, `node -e`, `python -c`); reading stays allowed. The chain catches accidental alteration; it is not a signature.

**Your rating.** After a release (and when you press “Done” on the session’s workstream), the mod asks for a rating: Compliant, Needs rework, Rejected or Don’t know (close the dialog to skip). It is stored as an `evaluation` entry. There is no AI judge.

A **Pilot** row at the top of the band shows the current step. The pilot pauses after 3 failures on one step, after an interrupted turn (Esc) or after 3 turns without a report. **▶ Resume** restarts the current step, and ✕ turns the pilot off.

### 5. Work without interruptions in autonomous mode

Outside the pilot, some commands ask for your approval, `git push` for instance. Click the **Autonomous** chip at the bottom, next to the model picker: you won't be asked for approval again in this session.

- **Still refused:** destructive commands (`rm -rf`, `git reset --hard`, `DROP TABLE`, `push --force`…) and deployments, which only go through the pilot's production step.
- **Who can turn it on:** only you. No tool available to the model can touch this button.
- **Estimate:** the chip shows how long Claude can keep going on its own, for example “Autonomous ≈ 2.5 h”.

**Full autonomy.** For long unattended runs, the pilot relies on a decision made by a human before departure (the green light and the plan’s contract), on a sandbox that you enable in Claude Code’s settings, and on an optional spending cap (`budgetUsd`). See [Full autonomy](docs/autonomie-pleine.md) (in French).

### 6. Organise agents into levels

![Agent levels: Opus plans, one Sonnet per workstream, Haiku or Sonnet executors](docs/images/levels.svg)

- **Level 0:** the main session plans and delegates one sub-agent per workstream. Its model is chosen in the app's model picker (Opus recommended).
- **Level 1:** one orchestrator per workstream, Sonnet by default. It breaks its workstream down into individual tasks.
- **Level 2:** executors. In Auto mode, Haiku handles a simple task and Sonnet a complex one (refactoring, migration, security, long instructions…).

The mod **enforces** the model each time an agent starts. In the side panel's **Delegation** tab, click a level's model to change it; the choice is remembered. The tree shows N0, N1 and N2 in front of each agent. To stop an agent, use the **Cancel** button on its card, in the **Agents** tab.

### 7. Plan ahead with workstreams

Type `/orchestre` to open the side panel. The **Workstreams** tab is shared across all your sessions where the mod is running:

- **In progress:** each session appears from its first message. It is marked inactive after 30 minutes without activity. **✓ Done** files it away.
- **Upcoming · plan ready:** plans set aside at the pilot's green light. **▶ Start here** picks them up in the current session.
- **Upcoming · plan to scope:** add an idea in the **New workstream…** field. **Scope here** starts its scoping with the pilot.

**The estimated autonomy** appears at the top of the tab. It takes the shorter of two durations: the time before you reach your quota (5 hours or 7 days, at your recent rate of use) and the estimated end of the current workstream (based on the average length of your finished workstreams). It shows 0 h as long as the guard may still ask you for approval.

### 8. Switch conversations with the handover

When the context is filling up, click **⇄ Hand over**, or type `/relais`.

1. Claude writes a handover file, `RELAIS-YYYYMMDD-HHMM.md`: goal, what's done, current state, next steps.
2. The conversation is cleared.
3. A message to pick things up again is prepared in the input box: you just have to send it.

The **Auto handover** option (⚙) triggers the handover on its own above a context threshold, 40% by default.

### 9. Phrase things better with the pen

Write your request, then click **✎ Improve the prompt**: the text is rewritten into sections (goal, context, constraints, method, expected result). **↩ Undo** restores your text.

## Reference

### Commands

| Command | Effect |
|---|---|
| `/orchestre` | Opens or closes the side panel. |
| `/pilote` | Turns the pilot on or off for the session. |
| `/pilote <task>` | Turns the pilot on and sends the task for scoping. |
| `/registre` | Checks the release register (`.orchestre/releases.jsonl`): chain, last release, ratings. |
| `/relais` | Hands over to a new conversation. |

### Footer chips

**Autonomous** and **Pilot** apply to the current session. **Gauge**, **Feed**, **Next**, **Handover** and **Pen** each turn a feature on or off, and the choice is remembered. **⚙** opens the advanced settings: **Auto handover** and its **Threshold** (from 10% to 90%).

### Side panel tabs

| Tab | Contents |
|---|---|
| **Workstreams** | Sessions in progress, upcoming workstreams, estimated autonomy. |
| **Agents** | One card per agent: status, duration, context, tokens, cost, cancel button. |
| **Delegation** | Level settings and the agent tree (N0, N1, N2). |
| **Approvals** | Pending requests and the history of decisions. |
| **Usage** | 5-hour and 7-day windows, 4-week history, breakdown by model. |
| **Project** | The `docs/etat-projet.md` file, which every agent updates at the end of a task (template in `docs/etat-projet.modele.md`). |

### Mod options

**Language** (`language`): `auto` (default: Claude Code's `language` setting, otherwise English), `en` or `fr`.

**Sensitive patterns** (`sensitivePatterns`) lists the commands the guard holds back. They are regular expressions separated by `;`, matched against `Tool: command`. By default it covers:
- `git push`, `rm -r` and `rm -f`, `git reset --hard`, `DROP TABLE` and `DROP DATABASE`;
- migrations;
- deployments (`deploy`, `kubectl apply`, `terraform apply`, `vercel --prod`…);
- write redirections, `sed -i` and `tee`.

Emptying the option turns the guard off for every session.

**Project state rule** (`projectStateRule`, on by default): asks the main session, never the sub-agents, to update `docs/etat-projet.md` at the end of its task. Switch it off to stop the reminder.

**Confirm before production** (`confirmBeforeProd`, off by default): just before the pilot runs a deployment command, asks you to confirm. The question shows the exact command, HEAD, the green CI and `git diff --stat` since the last recorded release (or the last 20 commits). A refusal blocks the command. It also applies in autonomous mode.

## Observability with OpenTelemetry

Claude Code exports its own metrics through OpenTelemetry. To switch it on, add the variables to the `env` block of `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4317"
  }
}
```

- **Protocol:** set `OTEL_EXPORTER_OTLP_PROTOCOL` to match your collector (`grpc`, `http/json` or `http/protobuf`). A gRPC endpoint such as port 4317 needs `grpc`.
- **Where to set it:** Claude Code ignores these variables in a repository's `.claude/settings.json`. Use your user settings or your shell.
- **Useful metrics:** `claude_code.cost.usage` (USD) and `claude_code.token.usage` (tokens) both carry a `model` attribute. `claude_code.session.count` counts sessions started; it has no `model` attribute.
- **A collector is required** (Grafana, Datadog, Honeycomb…). Without one, Orchestre keeps showing its local estimate.

Source: [Claude Code monitoring](https://code.claude.com/docs/en/monitoring-usage).

## What costs tokens

- **The handover:** Claude writes the handover file.
- **The pilot:** Claude scopes and works, and every automatic restart is a message.
- **A next-step follow-up:** it's an ordinary message, as if you had typed it.
- **Everything else is free,** because it's computed locally: feed, gauge, side panel, workstreams, estimate, approvals, pen.

## Security and limitations

- **The guard is not a security boundary.** It relies on text patterns: a command hidden in a script gets through. It prevents common mistakes, not malicious intent.
- **Autonomous mode and pilot:** destructive commands are refused, and a deployment is only accepted at the production step, with CI seen to be green by the mod.
- **Usage and costs:** these are estimates, not the bill. The 5-hour and 7-day windows are only provided on a subscription. The history only covers periods when the mod was running.
- **Autonomy estimate:** it is rough. With no history, the mod assumes 20 quota points per hour and 1 hour per workstream.
- **Workstream board:** it is shared across sessions without a lock. Two writes in the same second can lose an update, which comes back on the next turn.
- **Release register:** it detects an edited or removed line in the middle of the file, not a rewrite of the whole chain with recomputed hashes, nor the removal of the last lines. It is not a signature: the project’s git history is the anchor. The file is read in full at each write (4 MiB limit). **Concurrent sessions:** `$.fs` offers no exclusive creation, so there is no lock. Two sessions of the same project writing at the very same moment can lose a line: the mod rereads after writing and retries up to 3 times, which reduces the risk without removing it. The Bash guard looks at text, so a command that merely mentions the register next to a `>` is refused too.
- **Animated bars:** they exist on the desktop, VS Code and mobile. The terminal shows text bars.
- **Sounds:** they are switched off.

## Development

```bash
git clone https://github.com/TomTomCoder/orchestre
claude plugin validate orchestre
claude plugin test orchestre
```

| File | Role |
|---|---|
| `hooks/register.tsx` | The engine: events, guard, pilot, handover, state. |
| `hooks/orga.ts`, `hooks/autonomie.ts` | Autonomous mode, agent levels, workstreams, autonomy estimate. |
| `hooks/pilote-lib.ts` | Pilot steps, command classification, CI check. |
| `hooks/registre.ts`, `hooks/pilote-registre.ts` | Release register: hash chain, verification, entries written by the pilot. |
| `hooks/qualite.ts` | Linter detection, human rating, confirmation before production. |
| `hooks/deck-views.tsx`, `hooks/deck-svg.ts` | Band, feed and animated SVG bars. |
| `hooks/views.tsx`, `hooks/tabs-*.tsx` | The `/orchestre` side panel and its tabs. |
| `hooks/*.test.tsx` | Tests (186), run by `claude plugin test`. |

Contributions are welcome: open an issue or a pull request.

Design notes: [Per-agent identity](docs/agent-identity.md) (not implemented).

## Licence

MIT, see [LICENSE](LICENSE).
