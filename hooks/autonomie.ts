/**
 * Hiérarchie des agents, chantiers et estimation d'autonomie : logique pure, sans `$` (testable seule).
 *
 *  - Niveau 0 : la session principale, qui planifie et délègue.
 *  - Niveau 1 : un sous-agent d'orchestration par chantier.
 *  - Niveau 2 : des sous-sous-agents d'exécution, un par tâche unitaire.
 * Le mod impose le modèle de chaque niveau au lancement (`agent.spawn`), selon le réglage de l'interface.
 */
import type { Chantier, ChantierStatus, LevelModel, Levels, Limit, Sample } from '../types'
import { num, tr } from './i18n'

export const LEVELS_DEFAULT: Levels = { isOn: true, n1: 'sonnet', n2: 'auto' }

/** Ordre des choix quand on clique sur le modèle d'un niveau. */
const CYCLE: Record<1 | 2, LevelModel[]> = { 1: ['sonnet', 'opus', 'haiku'], 2: ['auto', 'haiku', 'sonnet', 'opus'] }

export const nextModel = (level: 1 | 2, current: LevelModel): LevelModel => {
  const list = CYCLE[level]
  return list[(list.indexOf(current) + 1) % list.length] ?? list[0]!
}

export const modelLabel = (m: LevelModel): string =>
  m === 'auto' ? tr('Auto (Haiku, Sonnet si complexe)', 'Auto (Haiku, Sonnet if complex)') : m[0]!.toUpperCase() + m.slice(1)

// ponytail: heuristique de mots-clés et de longueur ; un classement par modèle si elle se trompe trop souvent.
const COMPLEX_RE =
  /\b(architect|refactor|migrat|concurren|sécurit|securit|performan|algorithm|débog|debug|conception|design|intégration|race|deadlock|crypto)/i
const COMPLEX_LENGTH = 1200

export const isComplex = (prompt: string) => prompt.length > COMPLEX_LENGTH || COMPLEX_RE.test(prompt)

/** Niveau d'un agent lancé : 1 depuis la session principale, 2 depuis un sous-agent. */
export const levelOf = (parentAgentId?: string): 1 | 2 => (parentAgentId ? 2 : 1)

/**
 * Modèle à imposer au lancement. `auto` garde le modèle demandé par l'appelant s'il y en a un, sinon
 * haiku (sonnet pour une tâche complexe).
 */
export const modelFor = (levels: Levels, level: 1 | 2, prompt: string, given?: string): string => {
  const choice = level === 1 ? levels.n1 : levels.n2
  if (choice !== 'auto') return choice
  return given ?? (isComplex(prompt) ? 'sonnet' : 'haiku')
}

/** Outil de l'app qui lance une sous-session. */
export const START_SESSION_TOOL = 'mcp__ccd_session__start_session'
// Alias, pas des ids : le moteur les résout vers la dernière version (rien à mettre à jour à chaque génération).
const SESSION_MODEL = { sonnet: 'sonnet', haiku: 'haiku' } as const

/**
 * Modèle d'une sous-session : jamais Opus (réservé à la session qui orchestre). Un Sonnet ou un Haiku
 * demandé est gardé ; sinon Sonnet pour une tâche complexe, Haiku pour le reste. `undefined` : rien à
 * changer (niveaux coupés, ou lancement sans brief, comme une simple proposition).
 */
export const sessionModel = (levels: Levels, input: { model?: unknown; prompt?: unknown; title?: unknown }): string | undefined => {
  if (!levels.isOn || typeof input.prompt !== 'string') return undefined
  const given = typeof input.model === 'string' ? input.model : ''
  if (/sonnet|haiku/i.test(given)) return given
  return isComplex(`${String(input.title ?? '')}\n${input.prompt}`) ? SESSION_MODEL.sonnet : SESSION_MODEL.haiku
}

/** Consigne de la session principale (niveau 0), ajoutée au prompt système quand la hiérarchie est active. */
export const mainRule = () =>
  tr(
    [
      'Organisation en niveaux (mod orchestre) :',
      '- Niveau 0 (toi) : tu planifies et tu délègues. Pour un travail en plusieurs chantiers, lance un sous-agent (outil Agent) par chantier, avec un brief complet ; tu vérifies et assembles leurs résultats.',
      '- Niveau 1 : chaque sous-agent orchestre son chantier et confie les tâches unitaires à des sous-sous-agents (niveau 2).',
      'Le mod choisit le modèle de chaque niveau : ne fixe pas toi-même le paramètre model de l’outil Agent.',
      'Sous-sessions (start_session) : jamais Opus, qui est réservé à la session qui orchestre ; Sonnet pour une tâche complexe, Haiku pour le reste. Le mod corrige le modèle au lancement.',
      'Une question simple ou une petite modification se traite directement, sans délégation.',
      'Chaque agent consomme des tokens : ne délègue que si le travail a des morceaux indépendants.',
      'Effort : bas pour les tâches simples, et constant dans une session (le changer en cours de route invalide le cache du prompt).',
    ].join('\n'),
    [
      'Levels of agents (orchestre mod):',
      '- Level 0 (you): you plan and delegate. For work spanning several workstreams, start one sub-agent (Agent tool) per workstream with a complete brief; you check and assemble their results.',
      '- Level 1: each sub-agent orchestrates its workstream and hands individual tasks to sub-sub-agents (level 2).',
      'The mod chooses each level’s model: do not set the Agent tool’s model parameter yourself.',
      'Sub-sessions (start_session): never Opus, which is reserved for the orchestrating session; Sonnet for a complex task, Haiku for the rest. The mod corrects the model at launch.',
      'A simple question or a small change is handled directly, without delegation.',
      'Each agent consumes tokens: only delegate when the work has independent pieces.',
      'Effort: low for simple tasks, and constant within a session (changing it midway invalidates the prompt cache).',
    ].join('\n'),
  )

/** Consigne ajoutée au brief d'un sous-agent de niveau 1, quand la profondeur permet le niveau 2. */
export const level1Rule = () =>
  tr(
    [
      '',
      'Rôle (mod orchestre) : sous-agent d’orchestration de niveau 1, pour ce seul chantier.',
      'Découpe-le en tâches unitaires et confie chacune à un sous-agent d’exécution (outil Agent, niveau 2) avec un brief précis ; vérifie et assemble leurs résultats. Le mod choisit leur modèle.',
    ].join('\n'),
    [
      '',
      'Role (orchestre mod): level 1 orchestration sub-agent, for this workstream only.',
      'Break it down into individual tasks and hand each one to an execution sub-agent (Agent tool, level 2) with a precise brief; check and assemble their results. The mod chooses their model.',
    ].join('\n'),
  )

// ---- chantiers ---------------------------------------------------------------------------

/** Un chantier « en cours » sans activité depuis ce délai est montré comme inactif. */
export const STALE_MS = 30 * 60_000
const KEEP_FINISHED_MS = 7 * 24 * 3_600_000
const MAX_CHANTIERS = 60

/** Remplace (même id) ou ajoute, puis élague : terminés de plus de 7 jours, 60 au plus. */
export const upsertChantier = (list: readonly Chantier[], c: Chantier, now: number): Chantier[] => {
  const merged = [...list.filter(x => x.id !== c.id), c]
  return merged
    .filter(x => x.status !== 'fini' || now - (x.end ?? x.at) < KEEP_FINISHED_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_CHANTIERS)
}

export const byStatus = (list: readonly Chantier[], status: ChantierStatus) => list.filter(c => c.status === status)

// ---- estimation d'autonomie -----------------------------------------------------------------

const HOUR = 3_600_000
const FIVE_H = 5 * HOUR
/** Rythme de consommation supposé (points de quota par heure) tant que l'historique ne dit rien. */
const DEFAULT_FIVE_RATE = 20
const MIN_SPAN_H = 0.25
const DEFAULT_CHANTIER_H = 1
const MAX_SHOWN_H = 24

export type Autonomy = { hours: number; why: string }

/** Pente (points par heure) d'une série de relevés sur ses `spanH` dernières heures. */
const slope = (history: readonly Sample[], pick: (s: Sample) => number, now: number, from: number): number | undefined => {
  const pts = history.filter(s => s.at >= from && s.at <= now)
  const first = pts[0]
  const last = pts.at(-1)
  if (!first || !last) return undefined
  const span = (last.at - first.at) / HOUR
  if (span < MIN_SPAN_H) return undefined
  const rate = (pick(last) - pick(first)) / span
  return rate > 0 ? rate : undefined
}

/** Heures avant d'atteindre une limite de quota, au rythme récent. */
const quotaHours = (limits: readonly Limit[], history: readonly Sample[], now: number): Autonomy => {
  const five = limits.find(l => l.kind === 'five_hour')
  const week = limits.find(l => l.kind === 'seven_day')
  if (!five) return { hours: MAX_SHOWN_H, why: tr('quota inconnu', 'quota unknown') }
  const windowStart = five.resetsAt ? five.resetsAt - FIVE_H : now - FIVE_H
  const fiveRate =
    slope(history, s => s.five, now, windowStart) ??
    (now - windowStart > MIN_SPAN_H * HOUR && five.pct > 0 ? five.pct / ((now - windowStart) / HOUR) : DEFAULT_FIVE_RATE)
  const toFive = (100 - five.pct) / fiveRate
  const toReset = five.resetsAt ? Math.max(0, (five.resetsAt - now) / HOUR) : Infinity
  if (toFive <= toReset) return { hours: toFive, why: tr('quota 5 h', '5-hour quota') }
  if (!week) return { hours: MAX_SHOWN_H, why: tr('quota 7 j inconnu', '7-day quota unknown') }
  const weekRate = slope(history, s => s.week, now, now - FIVE_H) ?? fiveRate / 10
  return { hours: (100 - week.pct) / weekRate, why: tr('quota 7 j', '7-day quota') }
}

/** Durée moyenne des chantiers terminés (heures), 1 h par défaut. */
const meanChantierHours = (list: readonly Chantier[]) => {
  const done = list.filter(c => c.status === 'fini' && c.start && c.end && c.end > c.start)
  if (done.length === 0) return DEFAULT_CHANTIER_H
  return done.reduce((sum, c) => sum + (c.end! - c.start!), 0) / done.length / HOUR
}

/**
 * Heures pendant lesquelles Claude peut avancer sans rien demander : 0 si la garde pose encore ses
 * questions ; sinon la plus courte de deux limites, le quota (au rythme récent) et le travail restant
 * du chantier en cours (durée moyenne des chantiers terminés, moins le temps déjà passé).
 */
export const autonomyHours = (args: {
  isAuto: boolean
  limits: readonly Limit[]
  history: readonly Sample[]
  chantiers: readonly Chantier[]
  current?: Chantier
  now: number
}): Autonomy => {
  if (!args.isAuto) return { hours: 0, why: tr('garde active : elle demandera une approbation', 'guard on: it will ask for approval') }
  const quota = quotaHours(args.limits, args.history, args.now)
  const c = args.current
  const work = c?.status === 'en-cours' && c.start
    ? { hours: Math.max(MIN_SPAN_H, meanChantierHours(args.chantiers) - (args.now - c.start) / HOUR), why: tr('fin estimée du chantier', 'estimated end of the workstream') }
    : undefined
  const best = work && work.hours < quota.hours ? work : quota
  return { hours: Math.min(Math.max(0, best.hours), MAX_SHOWN_H), why: best.why }
}

/** « ≈ 2,5 h », « ≈ 40 min », « > 24 h ». */
export const fmtHours = (h: number) =>
  h >= MAX_SHOWN_H ? '> 24 h' : h < 1 ? `≈ ${Math.max(1, Math.round(h * 60))} min` : `≈ ${num(h)} h`
