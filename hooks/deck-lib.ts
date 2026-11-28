/**
 * Logique pure du bandeau (ex-mod cockpit, fusionné dans orchestre) : couleurs, formats, grain animé, pistes de relance, réécriture de prompt,
 * texte de passation. Aucune dépendance au moteur : tout est testable et modifiable ici.
 */
import type { Features, Rec, TurnRow, TurnStatus } from '../types'
import { modelShort } from './lib'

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
  return h > 0 ? `${h} h ${String(m % 60).padStart(2, '0')} restantes` : `${m} min restantes`
}

/** `109 k`, `1,0 M` : virgule décimale. */
export const fmtTokFr = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} M` : `${Math.round(n / 1000)} k`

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
  return s < 60 ? `il y a ${s} s` : s < 3600 ? `il y a ${Math.floor(s / 60)} min` : `il y a ${Math.floor(s / 3600)} h`
}

// ---- FIL : lignes et grain animé ------------------------------------------------

export const isFinished = (s: TurnStatus) => s !== 'running'

/** Nom d'outil -> action affichée dans la pastille, en français (comme « Lecture », « Commande »). */
const ACTION_FR: Record<string, string> = {
  Read: 'Lecture',
  Bash: 'Commande',
  Edit: 'Édition',
  MultiEdit: 'Édition',
  NotebookEdit: 'Édition',
  Write: 'Écriture',
  Grep: 'Recherche',
  Glob: 'Recherche',
  WebFetch: 'Web',
  WebSearch: 'Recherche web',
  Agent: 'Sous-agent',
  Task: 'Sous-agent',
  TodoWrite: 'Plan',
  AskUserQuestion: 'Question',
  Skill: 'Compétence',
}

/** Libellé court d'une action : outil connu traduit, outil MCP -> « Outil », sinon tel quel. */
export const actionLabel = (action: string): string =>
  ACTION_FR[action] ?? (action.startsWith('mcp__') ? 'Outil' : action)

/** Texte de la pastille : l'action en cours, ou `✓ 1m52s` / `✕ 8s` une fois fini. */
export const pillLabel = (r: TurnRow, now: number): string =>
  r.status === 'running'
    ? actionLabel(r.action || 'En cours')
    : `${r.status === 'done' ? '✓' : '✕'} ${fmtDur((r.end ?? now) - r.start)}`

/** Titres des tours lancés par un message système (rapport d'agent, notification) au lieu du texte brut. */
const SYSTEM_TURNS: [RegExp, string][] = [
  [/^\s*<agent-message/, "Rapport d'un sous-agent"],
  [/^\s*<task-notification/, 'Notification de tâche'],
  [/^\s*<system-reminder/, 'Rappel système'],
  [/^\s*<ci-monitor-event/, 'Événement CI'],
  [/^\s*<side-sessions-event/, 'Session parallèle'],
]

/** Titre lisible d'un tour : le texte de l'utilisateur, ou un nom pour les messages système balisés. */
export const turnTitle = (text: string): string => {
  const known = SYSTEM_TURNS.find(([re]) => re.test(text))
  if (known) return known[1]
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

/** Lignes à garder : en cours, ou finies depuis moins de 7 jours ; au plus MAX_ROWS. */
export const pruneRows = (rows: readonly TurnRow[], now: number): TurnRow[] =>
  rows.filter(r => r.status === 'running' || now - (r.end ?? now) < KEEP_MS).slice(-MAX_ROWS)

// ---- CAP : pistes de relance (règles locales, sans modèle) ------------------------

const OFFER =
  /(?:si tu veux|si vous voulez|je peux|veux-tu que je|souhaites-tu que je|dis-moi si|let me know if|i can|want me to)[,:]?\s+([^.?!\n]{8,90})/gi

/**
 * Trois pistes à partir de la dernière réponse et des outils utilisés pendant le tour :
 * 1. les offres de la réponse (« si tu veux, je peux… »), 2. oui/non si elle finit par une question,
 * 3. des suites adaptées aux outils (édition -> tests et revue), 4. des suites génériques.
 */
export const suggestFrom = (text: string, tools: readonly string[]): string[] => {
  const out: string[] = []
  const add = (s: string) => {
    const t = s.trim()
    if (t && !out.some(o => o.toLowerCase() === t.toLowerCase())) out.push(t)
  }
  const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]/g, '')
  let offers = 0
  for (const m of clean.matchAll(OFFER)) {
    if (offers >= 2) break
    add(`Oui, vas-y : ${(m[1] ?? '').trim().replace(/^(je|i)\s+/i, '')}`)
    offers += 1
  }
  const lastLine = clean.trim().split('\n').filter(Boolean).at(-1) ?? ''
  if (/\?\s*$/.test(lastLine)) {
    add('Oui, vas-y')
    add('Non, propose une autre option')
  }
  if (tools.some(t => t === 'Edit' || t === 'Write' || t === 'NotebookEdit')) {
    add('Lance les tests et corrige ce qui casse')
    add('Fais une revue du code modifié')
  }
  if (tools.includes('Bash')) add('Vérifie le résultat et résume ce qui reste à faire')
  add("Résume ce qui vient d'être fait en 5 lignes")
  add('Quelle est la prochaine étape logique ?')
  add("Qu'est-ce qui pourrait casser ou être oublié ?")
  return out.slice(0, 3)
}

// ---- STYLO : réécriture structurée du prompt ----------------------------------------

export const IMPROVE_MARK = '## Objectif'

const CONSTRAINT =
  /\b(sans|ne pas|jamais|toujours|doit|doivent|il faut|obligatoire|maximum|minimum|au moins|au plus|uniquement|seulement|évite|n'oublie)\b/i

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
  if (!raw || raw.includes(IMPROVE_MARK)) return raw
  const parts = sentences(raw)
  const goal = parts.find(s => !CONSTRAINT.test(s)) ?? parts[0] ?? raw
  const rest = parts.filter(s => s !== goal)
  const rules = rest.filter(s => CONSTRAINT.test(s))
  const context = rest.filter(s => !CONSTRAINT.test(s))

  return [
    IMPROVE_MARK,
    goal,
    '',
    ...bullets('Contexte', context),
    ...bullets('Contraintes', rules),
    ...bullets('Méthode', [
      "S'appuyer sur mes données, mes fichiers et mes notes avant de répondre ; ne rien inventer.",
      'Expliquer le raisonnement derrière chaque conclusion.',
      "Signaler ce qui manque ou reste ambigu, et me poser la question plutôt que de supposer.",
    ]),
    ...bullets('Résultat attendu', ['Une réponse structurée et priorisée, avec les prochaines étapes.']),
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
  ].join('\n')

/** Message de reprise pré-rempli dans le champ une fois la conversation vidée. */
export const resumeMessage = (file: string) =>
  `Reprends le travail à partir de \`${file}\` : lis-le d'abord, résume en 3 lignes où nous en sommes, puis continue avec la première des prochaines étapes.`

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
