/**
 * Logique pure du bandeau (ex-mod cockpit, fusionné dans orchestre) : couleurs, formats, grain animé, pistes de relance, réécriture de prompt,
 * texte de passation. Aucune dépendance au moteur : tout est testable et modifiable ici.
 */
import type { Features, Rec, TurnRow, TurnStatus } from '../types'
import { modelShort } from './lib'
import { num, tr } from './i18n'

// ---- constantes ----------------------------------------------------------------

export const COL = {
  green: '#2FB574',
  greenLight: '#4ADE80',
  orange: '#FF9F1C',
  red: '#E5484D',
  violet: '#8B5CF6',
  violetLight: '#A78BFA',
  yellow: '#FFC229',
  ink: '#1A1A1A',
  white: '#FFFFFF',
} as const

/** JAUGE : orange au-delà de ORANGE_PCT, rouge au-delà de RED_PCT. */
export const ORANGE_PCT = 40
export const RED_PCT = 60

/** RELAIS : plage et pas du seuil automatique (réglé par la roue dentée). */
export const RELAY_MIN = 10
export const RELAY_MAX = 90
export const RELAY_STEP = 5

export const MAX_ROWS = 30
export const KEEP_MS = 7 * 86_400_000
export const VISIBLE_ROWS = 5
export const FLASH_MS = 2000

export const DEFAULT_FEATURES: Features = {
  validations: true,
  jauge: true,
  fil: true,
  cap: true,
  relais: true,
  stylo: true,
  autoRelay: false,
  relayPct: 40,
}

// ---- formats -------------------------------------------------------------------

export const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

export const gaugeColor = (pct: number) => (pct > RED_PCT ? COL.red : pct > ORANGE_PCT ? COL.orange : COL.green)

/** Jauge ●●●○○○○○○○ : n points, arrondi au plus proche. */
export const dots = (pct: number, n = 10): string => {
  const filled = Math.max(0, Math.min(n, Math.round(pct / (100 / n))))
  return '●'.repeat(filled) + '○'.repeat(n - filled)
}

export const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

/** Temps restant d'une fenêtre, comme l'app : `1 h 03 restantes`, ou `35 min restantes` sous une heure. */
export const fmtRemaining = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(m / 60)
  return h > 0 ? `${h} h ${String(m % 60).padStart(2, '0')} ${tr('restantes', 'left')}` : `${m} min ${tr('restantes', 'left')}`
}

/** `109 k`, `1,0 M` : virgule décimale. */
export const fmtTokFr = (n: number) =>
  n >= 1_000_000 ? `${num(n / 1_000_000)} M` : `${Math.round(n / 1000)} k`

/** Part (0-100) de l'entrée d'un tour servie par le cache ; undefined sans entrée comptée. */
export const cacheReadPct = (
  u?: { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number },
): number | undefined => {
  const total = u ? u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0
  return u && total > 0 ? Math.round((u.cache_read_input_tokens / total) * 100) : undefined
}

/** `il y a 1 s`, `il y a 4 min`, `il y a 2 h`. */
export const fmtAgo = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const v = s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`
  return tr(`il y a ${v}`, `${v} ago`)
}

// ---- FIL : lignes et grain animé ------------------------------------------------

export const isFinished = (s: TurnStatus) => s !== 'running'

/** Nom d'outil -> action affichée dans la pastille [français, anglais] (« Lecture » / « Reading »…). */
const ACTIONS: Record<string, [string, string]> = {
  Read: ['Lecture', 'Reading'],
  Bash: ['Commande', 'Command'],
  Edit: ['Édition', 'Editing'],
  MultiEdit: ['Édition', 'Editing'],
  NotebookEdit: ['Édition', 'Editing'],
  Write: ['Écriture', 'Writing'],
  Grep: ['Recherche', 'Searching'],
  Glob: ['Recherche', 'Searching'],
  WebFetch: ['Web', 'Web'],
  WebSearch: ['Recherche web', 'Web search'],
  Agent: ['Sous-agent', 'Sub-agent'],
  Task: ['Sous-agent', 'Sub-agent'],
  TodoWrite: ['Plan', 'Plan'],
  AskUserQuestion: ['Question', 'Question'],
  Skill: ['Compétence', 'Skill'],
}

/** Libellé court d'une action : outil connu traduit, outil MCP -> « Outil », sinon tel quel. */
export const actionLabel = (action: string): string => {
  const known = ACTIONS[action]
  if (known) return tr(...known)
  return action.startsWith('mcp__') ? tr('Outil', 'Tool') : action
}

/** Texte de la pastille : l'action en cours, ou `✓ 1m52s` / `✕ 8s` une fois fini. */
export const pillLabel = (r: TurnRow, now: number): string =>
  r.status === 'running'
    ? actionLabel(r.action || tr('En cours', 'Running'))
    : `${r.status === 'done' ? '✓' : '✕'} ${fmtDur((r.end ?? now) - r.start)}`

/** Titres des tours lancés par un message système (rapport d'agent, notification) au lieu du texte brut. */
const SYSTEM_TURNS: [RegExp, string, string][] = [
  [/^\s*<agent-message/, "Rapport d'un sous-agent", 'Sub-agent report'],
  [/^\s*<task-notification/, 'Notification de tâche', 'Task notification'],
  [/^\s*<system-reminder/, 'Rappel système', 'System reminder'],
  [/^\s*<ci-monitor-event/, 'Événement CI', 'CI event'],
  [/^\s*<side-sessions-event/, 'Session parallèle', 'Parallel session'],
]

/** Le tour vient d'un message système balisé (notification, rappel...), pas de la personne. */
export const isSystemTurn = (text: string) => /^\s*</.test(text)

/** Titres donnés aux tours système : un chantier qui en porte un attend encore son vrai titre. */
export const SYSTEM_TITLES: readonly string[] = SYSTEM_TURNS.flatMap(([, fr, en]) => [fr, en])

/** Titre lisible d'un tour : le texte de l'utilisateur, ou un nom pour les messages système balisés. */
export const turnTitle = (text: string): string => {
  const known = SYSTEM_TURNS.find(([re]) => re.test(text))
  if (known) return tr(known[1], known[2])
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Mélange de bits : un grain stable pour un (cellule, phase) donné. */
const hash = (n: number): number => {
  let x = (n ^ 61) ^ (n >>> 16)
  x = x + (x << 3)
  x = x ^ (x >>> 4)
  x = Math.imul(x, 0x27d4eb2d)
  return (x ^ (x >>> 15)) >>> 0
}

/** Grain de la piste, de la cellule `from` à `to` : change à chaque `phase`, d'où le scintillement. */
export const grain = (from: number, to: number, phase: number): string => {
  let out = ''
  for (let i = from; i < to; i += 1) {
    const h = hash(i * 31 + phase * 7) % 12
    out += h === 0 ? '▒' : h < 3 ? '░' : h < 6 ? '·' : ' '
  }
  return out
}

/** Va-et-vient 0..span..0 : la pastille balaie la barre tant que la tâche tourne. */
export const pingPong = (t: number, span: number): number => {
  if (span <= 0) return 0
  const p = t % (2 * span)
  return p <= span ? p : 2 * span - p
}

export type Track = { before: string; after: string }

/**
 * Piste de largeur `width` autour d'une pastille de `pillWidth` cellules.
 * En cours : la pastille se déplace (animation). Fini : elle se range à droite, le grain se fige.
 */
export const track = (width: number, pillWidth: number, status: TurnStatus, phase: number): Track => {
  const room = Math.max(0, width - pillWidth)
  if (status !== 'running') return { before: grain(0, room, 0), after: '' }
  const pos = pingPong(phase, room)
  return { before: grain(0, pos, phase), after: grain(pos + pillWidth, width, phase) }
}

/**
 * Couleur de la pastille : violet stable en cours, vert (flash clair puis stable) une fois fini.
 * `_phase` est gardé pour la signature : le clignotement toutes les 500 ms paraissait saccadé.
 */
export const pillColor = (r: TurnRow, _phase: number, now: number): string =>
  r.status === 'running'
    ? COL.violet
    : r.status === 'failed'
      ? COL.red
      : now - (r.end ?? 0) < FLASH_MS
        ? COL.greenLight
        : COL.green

/** Un tour « en cours » plus vieux que cela n'a plus de session derrière lui (orphelin). */
export const STALE_RUNNING_MS = 6 * 3_600_000

/** Lignes à garder : en cours (et pas orphelines), ou finies depuis moins de 7 jours ; au plus MAX_ROWS. */
export const pruneRows = (rows: readonly TurnRow[], now: number): TurnRow[] =>
  rows
    .filter(r => (r.status === 'running' ? now - r.start < STALE_RUNNING_MS : now - (r.end ?? now) < KEEP_MS))
    .slice(-MAX_ROWS)

// ---- CAP : pistes de relance (fixes, choisies par l'utilisateur) -------------------

export const capTracks = (): string[] => [
  tr(
    'Analyse toutes les sessions et CI et fais-moi un récap et donne-moi un % d’avancement par évolution',
    'Analyse all sessions and CI runs, give me a recap and a progress % for each change',
  ),
  tr(
    'Montre-moi le plan complet des évolutions prévues et passées dans la semaine avec % d’avancement',
    'Show me the full plan of the changes planned and done this week, with progress %',
  ),
  tr(
    'Analyse toutes les sessions et CI et pose-moi des questions progressivement (avec une réponse en reco) pour décider des prochaines actions afin que tu sois autonome',
    'Analyse all sessions and CI runs and ask me questions one at a time (each with a recommended answer) so I can decide the next actions and you can work on your own',
  ),
]

// ---- STYLO : réécriture structurée du prompt ----------------------------------------

/** Première ligne d'un prompt déjà amélioré (dans l'une ou l'autre langue) : il est rendu tel quel. */
const IMPROVE_MARKS = ['## Objectif', '## Goal']

const CONSTRAINT =
  /\b(sans|ne pas|jamais|toujours|doit|doivent|il faut|obligatoire|maximum|minimum|au moins|au plus|uniquement|seulement|évite|n'oublie|without|never|always|must|should|required|at least|at most|only|avoid|don't|do not)\b/i

const sentences = (text: string): string[] =>
  text
    .replace(/\r/g, '')
    .split(/\n+/)
    .flatMap(line => line.match(/[^.!?]+[.!?]*/g) ?? [])
    .map(s => s.trim())
    .filter(Boolean)

const bullets = (title: string, items: readonly string[]) =>
  items.length > 0 ? [`## ${title}`, ...items.map(i => `- ${i}`), ''] : []

/**
 * Structure le texte : objectif (1re idée), contexte, contraintes, puis ajoute les consignes utiles
 * manquantes. Règles locales : pas d'appel au modèle. Un texte déjà structuré est rendu tel quel.
 */
export const improvePrompt = (text: string): string => {
  const raw = text.trim()
  if (!raw || IMPROVE_MARKS.some(m => raw.includes(m))) return raw
  const parts = sentences(raw)
  const goal = parts.find(s => !CONSTRAINT.test(s)) ?? parts[0] ?? raw
  const rest = parts.filter(s => s !== goal)
  const rules = rest.filter(s => CONSTRAINT.test(s))
  const context = rest.filter(s => !CONSTRAINT.test(s))

  return [
    tr(...(IMPROVE_MARKS as [string, string])),
    goal,
    '',
    ...bullets(tr('Contexte', 'Context'), context),
    ...bullets(tr('Contraintes', 'Constraints'), rules),
    ...bullets(tr('Méthode', 'Method'), [
      tr("S'appuyer sur mes données, mes fichiers et mes notes avant de répondre ; ne rien inventer.", 'Rely on my data, files and notes before answering; make nothing up.'),
      tr('Expliquer le raisonnement derrière chaque conclusion.', 'Explain the reasoning behind each conclusion.'),
      tr("Signaler ce qui manque ou reste ambigu, et me poser la question plutôt que de supposer.", 'Point out anything missing or ambiguous, and ask me rather than assume.'),
    ]),
    ...bullets(tr('Résultat attendu', 'Expected result'), [tr('Une réponse structurée et priorisée, avec les prochaines étapes.', 'A structured, prioritised answer, with next steps.')]),
  ]
    .join('\n')
    .trimEnd()
}

// ---- RELAIS : fichier de passation ------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0')

export const relayFileName = (ms: number) => {
  const d = new Date(ms)
  return `RELAIS-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.md`
}

/** Demande envoyée au modèle : écrire le fichier de passation (le seul moment où le relais coûte des tokens). */
export const handoffPrompt = (file: string) =>
  tr(
    [
      `Passe le relais : écris le fichier \`${file}\` à la racine du dossier de travail avec l'outil Write, en français, concis, avec exactement ces sections :`,
      '## Objectif',
      '## Contraintes permanentes',
      '## Ce qui est fait',
      '## État actuel',
      '## Décisions prises',
      '## Prochaines étapes',
      '## Blocages',
      "Base-toi uniquement sur cette conversation et sur les fichiers déjà lus. N'exécute aucune autre action et réponds seulement « Relais écrit ».",
    ].join('\n'),
    [
      `Hand over: write the file \`${file}\` at the root of the working folder with the Write tool, in English, concisely, with exactly these sections:`,
      '## Goal',
      '## Standing constraints',
      '## What is done',
      '## Current state',
      '## Decisions taken',
      '## Next steps',
      '## Blockers',
      'Base it only on this conversation and on files already read. Take no other action and reply only “Handover written”.',
    ].join('\n'),
  )

/** Message de reprise pré-rempli dans le champ une fois la conversation vidée. */
export const resumeMessage = (file: string) =>
  tr(
    `Reprends le travail à partir de \`${file}\` : lis-le d'abord, résume en 3 lignes où nous en sommes, puis continue avec la première des prochaines étapes.`,
    `Pick the work up from \`${file}\`: read it first, sum up where we are in 3 lines, then carry on with the first of the next steps.`,
  )

// ---- FIL : un sous-agent d'orchestre vu comme une ligne -------------------------------

/** Un nom d'outil (« Read », « mcp__x__y ») et non une phrase de progression. */
const isToolName = (s?: string) => !!s && /^[A-Za-z_][\w-]*$/.test(s)

/**
 * Convertit un agent suivi par orchestre (`Rec`) en ligne du FIL : le sous-titre est le modèle
 * (« haiku 5.5 »), l'action est l'outil en cours s'il est connu, sinon « Agent » (« Sous-agent »).
 */
export const rowFromRec = (r: Rec): TurnRow => ({
  id: r.id,
  title: r.name,
  sub: modelShort(r.model) || r.type,
  status: r.status === 'done' ? 'done' : r.status === 'failed' || r.status === 'killed' ? 'failed' : 'running',
  start: r.startTime,
  end: r.endTime,
  action: isToolName(r.activity) ? r.activity : 'Agent',
  session: r.session,
})
