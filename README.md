# Orchestre

**English** · [Français](README.fr.md)

**The control room for your agents in Claude Code.** Orchestre is a mod for Claude Code. It shows, live, what the session and its sub-agents are doing. It organises the work into levels of agents, with the right model at each level. It can also take a task from start to finish on its own: scoping, tests, CI, then the production release, behind guardrails the model cannot get round.

![The feed: one bar per turn and per sub-agent, above the input box](docs/images/feed.svg)

The display, counters, approvals and guardrails are computed by the mod's code, without going through the model, so they cost no tokens. The mod works in the Claude Code desktop app, in VS Code, on mobile and in the terminal, where the display is plain text.

> **Note:** the mod's interface is in French. This guide shows each label as it appears on screen, followed by its meaning in English.

## Contents

- [What Orchestre does](#what-orchestre-does)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Tutorial: up and running in 10 minutes](#tutorial-up-and-running-in-10-minutes)
- [Reference](#reference)
- [What costs tokens](#what-costs-tokens)
- [Security and limitations](#security-and-limitations)
- [Development](#development)

## What Orchestre does

| Feature | In short |
|---|---|
| **FIL** (feed) | One animated bar per conversation turn and per sub-agent, with the current tool, the duration and the percentage. |
| **JAUGE** (gauge) | A line under the input box: context used, 5-hour limit, 7-day usage, estimated cost. |
| **CAP** (next step) | After each reply, a « Et maintenant, on fait quoi ? » (What now?) card offering 4 follow-ups in one click. |
| **PILOTE** (pilot) | Scoping through questions, a green light asked by the mod, then local tests, CI and production on its own. |
| **AUTONOME** (autonomous) | A button that turns off approval requests for the session, while keeping the safety refusals. |
| **NIVEAUX** (levels) | Main session (Opus), one orchestrator per workstream (Sonnet), executors (Haiku, or Sonnet for a complex task). |
| **CHANTIERS** (workstreams) | A board shared across your sessions: workstreams in progress, upcoming workstreams with a plan, workstreams still to scope. It also estimates how long Claude can keep going on its own. |
| **RELAIS** (handover) | Hands the work over to a fresh conversation without losing the thread, before the context fills up. |
| **STYLO** (pen) | Rewrites your prompt into clear sections (goal, context, constraints…). |
| **VALIDATIONS** (approvals) | Holds back sensitive commands (`git push`, `rm -rf`, migrations, deployments…) and asks for your approval. |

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

The side panel's « Délégation » (delegation) tab reminds you if the setting is missing.

### Check the installation

Open a session and send a message. The **feed** appears above the input box, with a bar for your turn, and the **gauge** shows underneath. Type `/orchestre`: the side panel opens on the « Chantiers » (workstreams) tab.

## Tutorial: up and running in 10 minutes

### 1. Follow the work with the feed

Send Claude a request. A bar appears for your turn:

![Bar states: running, done, failed](docs/images/bar-states.svg)

- **Running:** the purple badge shows the tool in use (« Commande » for a command, « Lecture » for a read…) and moves forward with time. The dot matrix lights up behind it.
- **Done:** the badge turns green, with a tick and the duration. 100% appears next to it.
- **Failed or interrupted:** the badge turns red.
- **Sub-agents:** each sub-agent has its own band under the turn's bar, with its model, its action and its time.
- **Hover and close:** on the desktop, hovering over a line shows the elapsed time. The ✕ removes a line.

Finished turns are tucked into « Sessions terminées » (finished sessions), collapsed by default.

### 2. Keep an eye on usage with the gauge

Under the input box, a line shows:
- the context used and its percentage;
- the time and usage left in the 5-hour window;
- usage over 7 days;
- the estimated cost at API prices;
- the share of the cache that was reused, and the time of the last exchange.

It is green up to 40%, amber above that, and red above 60%.

### 3. Carry on with the next-step card

After each reply, the « Et maintenant, on fait quoi ? » (What now?) card offers four follow-ups:

1. Summarise what has just been done in a few lines
2. What is the next logical step?
3. Analyse all sessions and sub-sessions
4. Analyse all sessions and sub-sessions, and ask me questions one session at a time so I can decide and you can move forward on your own

A click, or keys **1** to **4**, sends the follow-up. « Autre » (other, key **5**) lets you type your own. The ✕ closes the card and the arrow folds it away.

### 4. Hand a task to the pilot

Type `/pilote` followed by the task, for example:

```
/pilote Add a CSV export of invoices, with its tests
```

![The pilot: scoping, green light, then tests, CI and production on its own](docs/images/pilot.svg)

1. **Scoping.** Claude analyses the project and asks all its questions at once: scope, test command, branch, deployment. The recommended option comes first.
2. **Green light.** When the plan is ready, it's **the mod**, not the model, that asks you how to continue:
   - « jusqu'en prod si la CI est verte » (all the way to production if CI is green);
   - « sans la prod » (without production);
   - « continuer le cadrage » (keep scoping);
   - « planifier pour plus tard » (plan for later), which files the plan in the workstreams tab.
3. **Autonomous run.** Claude implements, runs the tests, pushes, waits for CI, then deploys if you allowed it. It asks no more questions and reports each step. The mod restarts it automatically at the end of each turn.

A « Pilote » row at the top of the band shows the current step. The pilot pauses after 3 failures on one step, after an interrupted turn (Esc) or after 3 turns without a report. « ▶ Reprendre » (resume) restarts the current step, and ✕ turns the pilot off.

### 5. Work without interruptions in autonomous mode

Outside the pilot, some commands ask for your approval, `git push` for instance. Click the **Autonome** chip at the bottom, next to the model picker: you won't be asked for approval again in this session.

- **Still refused:** destructive commands (`rm -rf`, `git reset --hard`, `DROP TABLE`, `push --force`…) and deployments, which only go through the pilot's production step.
- **Who can turn it on:** only you. No tool available to the model can touch this button.
- **Estimate:** the chip shows how long Claude can keep going on its own, for example « Autonome ≈ 2,5 h ».

### 6. Organise agents into levels

![Agent levels: Opus plans, one Sonnet per workstream, Haiku or Sonnet executors](docs/images/levels.svg)

- **Level 0:** the main session plans and delegates one sub-agent per workstream. Its model is chosen in the app's model picker (Opus recommended).
- **Level 1:** one orchestrator per workstream, Sonnet by default. It breaks its workstream down into individual tasks.
- **Level 2:** executors. In Auto mode, Haiku handles a simple task and Sonnet a complex one (refactoring, migration, security, long instructions…).

The mod **enforces** the model each time an agent starts. In the side panel's **Délégation** tab, click a level's model to change it; the choice is remembered. The tree shows N0, N1 and N2 in front of each agent. To stop an agent, use the **Annuler** (cancel) button on its card, in the **Agents** tab.

### 7. Plan ahead with workstreams

Type `/orchestre` to open the side panel. The **Chantiers** (workstreams) tab is shared across all your sessions where the mod is running:

- **En cours d'implémentation** (in progress): each session appears from its first message. It is marked inactive after 30 minutes without activity. « ✓ Terminé » (done) files it away.
- **Prochaines, plan défini** (upcoming, plan ready): plans set aside at the pilot's green light. « ▶ Lancer ici » (start here) picks them up in the current session.
- **Prochaines, plan à définir** (upcoming, plan to scope): add an idea in the « Nouveau chantier… » (new workstream) field. « Cadrer ici » (scope here) starts its scoping with the pilot.

**The estimated autonomy** appears at the top of the tab. It takes the shorter of two durations: the time before you reach your quota (5 hours or 7 days, at your recent rate of use) and the estimated end of the current workstream (based on the average length of your finished workstreams). It shows 0 h as long as the guard may still ask you for approval.

### 8. Switch conversations with the handover

When the context is filling up, click **⇄ Passer le relais** (hand over), or type `/relais`.

1. Claude writes a handover file, `RELAIS-YYYYMMDD-HHMM.md`: goal, what's done, current state, next steps.
2. The conversation is cleared.
3. A message to pick things up again is prepared in the input box: you just have to send it.

The **Relais auto** option (⚙) triggers the handover on its own above a context threshold, 40% by default.

### 9. Phrase things better with the pen

Write your request, then click **✎ Améliorer le prompt** (improve the prompt): the text is rewritten into sections (goal, context, constraints, method, expected result). **↩ Annuler** (undo) restores your text.

## Reference

### Commands

| Command | Effect |
|---|---|
| `/orchestre` | Opens or closes the side panel. |
| `/pilote` | Turns the pilot on or off for the session. |
| `/pilote <task>` | Turns the pilot on and sends the task for scoping. |
| `/relais` | Hands over to a new conversation. |

### Footer chips

**Autonome** and **Pilote** apply to the current session. **Jauge** (gauge), **Fil** (feed), **Cap** (next step), **Relais** (handover) and **Stylo** (pen) each turn a feature on or off, and the choice is remembered. **⚙** opens the advanced settings: automatic handover and its threshold (from 10% to 90%).

### Side panel tabs

| Tab | Contents |
|---|---|
| **Chantiers** (workstreams) | Sessions in progress, upcoming workstreams, estimated autonomy. |
| **Agents** | One card per agent: status, duration, context, tokens, cost, cancel button. |
| **Délégation** (delegation) | Level settings and the agent tree (N0, N1, N2). |
| **Validations** (approvals) | Pending requests and the history of decisions. |
| **Usage** | 5-hour and 7-day windows, 4-week history, breakdown by model. |
| **Projet** (project) | The `docs/etat-projet.md` file, which every agent updates at the end of a task (template in `docs/etat-projet.modele.md`). |

### Mod option: sensitive patterns

The **Motifs sensibles** (sensitive patterns) option, `sensitivePatterns`, lists the commands the guard holds back. They are regular expressions separated by `;`, matched against `Tool: command`. By default it covers:
- `git push`, `rm -r` and `rm -f`, `git reset --hard`, `DROP TABLE` and `DROP DATABASE`;
- migrations;
- deployments (`deploy`, `kubectl apply`, `terraform apply`, `vercel --prod`…);
- write redirections, `sed -i` and `tee`.

Emptying the option turns the guard off for every session.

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
| `hooks/deck-views.tsx`, `hooks/deck-svg.ts` | Band, feed and animated SVG bars. |
| `hooks/views.tsx`, `hooks/tabs-*.tsx` | The `/orchestre` side panel and its tabs. |
| `hooks/*.test.tsx` | Tests (90), run by `claude plugin test`. |

Contributions are welcome: open an issue or a pull request.

## Licence

MIT, see [LICENSE](LICENSE).
