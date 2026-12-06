import type { Rec, Req, Sample, Status } from '../types'
import { tr } from './i18n'

export const C = {
  night: '#2E1452',
  cyan: '#2BD6D9',
  yellow: '#FFC229',
  green: '#2FB574',
  red: '#E5484D',
  sep: '#DFF2F2',
  white: '#FFFFFF',
  muted: '#6E6585',
  surface: '#F6FBFB',
  softYellow: '#FFF6D9',
} as const

export const DAY = 86_400_000
export const WEEK = 7 * DAY
export const FIVE_H = 5 * 3_600_000
export const SAMPLE_EVERY = 15 * 60_000
export const KEEP_DONE = 7 * DAY

export const WARN_PCT = 70
export const CRIT_PCT = 90

export const familyOf = (model?: string): Rec['family'] => {
  const m = (model ?? '').toLowerCase()
  if (m.includes('opus')) return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return 'autre'
}

/** % de contexte utilisé : tokenCount / contextWindowSize, une décimale. */
export const ctxPercent = (tokenCount: number, windowSize?: number): number =>
  !windowSize || windowSize <= 0
    ? 0
    : Math.round((tokenCount / windowSize) * 1000) / 10

export const gaugeColor = (pct: number) =>
  pct > CRIT_PCT ? C.red : pct > WARN_PCT ? C.yellow : C.cyan

export const statusColor = (s: Status) =>
  s === 'running'
    ? C.cyan
    : s === 'waiting'
      ? C.yellow
      : s === 'done'
        ? C.green
        : C.red

export const statusLabel = (s: Status): string =>
  ({
    running: tr('en cours', 'running'),
    waiting: tr('en attente', 'waiting'),
    done: tr('terminé', 'done'),
    failed: tr('échec', 'failed'),
    killed: tr('annulé', 'cancelled'),
  })[s]

export const isFinished = (s: Status) =>
  s === 'done' || s === 'failed' || s === 'killed'

/** Statut du moteur -> statut affiché. */
export const mapStatus = (engine: string, hasPending: boolean): Status => {
  if (engine === 'completed') return 'done'
  if (engine === 'failed') return 'failed'
  if (engine === 'killed') return 'killed'
  if (hasPending || engine === 'waiting' || engine === 'pending') return 'waiting'
  // `idle` : l'agent a fini son tour et attend un message ; il ne travaille plus (ni animation, ni « en attente »).
  if (engine === 'idle') return 'done'
  return 'running'
}

export const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0
    ? `${h}h${String(m).padStart(2, '0')}`
    : m > 0
      ? `${m}m${String(s % 60).padStart(2, '0')}s`
      : `${s}s`
}

export const fmtTokens = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1000
      ? `${(n / 1000).toFixed(1)}k`
      : String(n)

export const fmtUsd = (n: number) => `~$${n.toFixed(2)}`

export const fmtDate = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export const clip = (s: string, n: number) =>
  s.length <= n ? s : `${s.slice(0, n - 1)}…`

// ---- arbre de délégation ---------------------------------------------------

export type Node = {
  rec?: Rec
  id: string
  children: Node[]
  tokens: number
  usd: number
}

/** Opus (session) -> Sonnet -> Haiku, d'après parentId. Un parent inconnu rattache à la racine. */
export const buildTree = (recs: readonly Rec[]): Node => {
  const ids = new Set(recs.map(r => r.id))
  const kids = new Map<string, Rec[]>()
  for (const r of recs) {
    const key = r.parentId && ids.has(r.parentId) ? r.parentId : 'root'
    kids.set(key, [...(kids.get(key) ?? []), r])
  }
  const make = (id: string, rec?: Rec, seen: ReadonlySet<string> = new Set()): Node => {
    const children = (kids.get(id) ?? [])
      .filter(r => !seen.has(r.id))
      .sort((a, b) => a.startTime - b.startTime)
      .map(r => make(r.id, r, new Set([...seen, id])))
    return {
      rec,
      id,
      children,
      tokens: (rec?.tokens ?? 0) + children.reduce((n, c) => n + c.tokens, 0),
      usd: (rec?.usd ?? 0) + children.reduce((n, c) => n + c.usd, 0),
    }
  }
  return make('root')
}

// ---- demandes sensibles ----------------------------------------------------

export const parsePatterns = (raw: string): RegExp[] =>
  raw
    .split(';')
    .map(s => s.trim())
    .filter(Boolean)
    .flatMap(s => {
      try {
        return [new RegExp(s, 'i')]
      } catch {
        return [] // motif invalide : ignoré plutôt que de bloquer le moteur
      }
    })

/** Texte testé par les motifs et résumé affiché. */
export const describeCall = (tool: string, input: Record<string, unknown>) => {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  if (tool === 'Bash') return str('command')
  if (tool === 'Write' || tool === 'Edit' || tool === 'NotebookEdit')
    return str('file_path') || str('notebook_path')
  return clip(JSON.stringify(input), 300)
}

/** Appel à retenir ? Seuls les motifs configurés décident. */
export const isSensitive = (
  tool: string,
  input: Record<string, unknown>,
  patterns: readonly RegExp[],
): boolean => {
  if (tool === 'AskUserQuestion') return false
  const text = `${tool}: ${describeCall(tool, input)}`
  return patterns.some(p => p.test(text))
}

export const oldestFirst = (q: readonly Req[]) =>
  [...q].sort((a, b) => a.at - b.at)

// ---- historique d'usage ----------------------------------------------------

export type Bar = { label: string; pct: number }

/** Maximum observé par semaine glissante (4 semaines). */
export const weeklyBars = (h: readonly Sample[], now: number): Bar[] =>
  [3, 2, 1, 0].map(i => {
    const to = now - i * WEEK
    const inWeek = h.filter(s => s.at > to - WEEK && s.at <= to)
    return {
      label: `S-${i}`,
      pct: inWeek.reduce((m, s) => Math.max(m, s.week), 0),
    }
  })

/** Maximum observé par tranche de 5 h. */
export const windowBars = (h: readonly Sample[], now: number, count = 12): Bar[] =>
  Array.from({ length: count }, (_, k) => {
    const to = now - (count - 1 - k) * FIVE_H
    const inWin = h.filter(s => s.at > to - FIVE_H && s.at <= to)
    return {
      label: fmtDate(to).slice(-5),
      pct: inWin.reduce((m, s) => Math.max(m, s.five), 0),
    }
  })

export const pruneHistory = (h: readonly Sample[], now: number) =>
  h.filter(s => s.at > now - 4 * WEEK)

export const MAX_DONE = 100

/** Terminés gardés : moins de 7 jours, au plus MAX_DONE (les plus récents) ; les agents en cours restent tous. */
export const pruneDone = <T extends { status: Status; endTime?: number }>(
  recs: readonly T[],
  now: number,
) => {
  const kept = recs.filter(r => !isFinished(r.status) || now - (r.endTime ?? now) < KEEP_DONE)
  const newestDone = kept
    .filter(r => isFinished(r.status))
    .sort((a, b) => (b.endTime ?? 0) - (a.endTime ?? 0))
    .slice(0, MAX_DONE)
  const doneKept = new Set<T>(newestDone)
  return kept.filter(r => !isFinished(r.status) || doneKept.has(r))
}

// ---- état du projet --------------------------------------------------------

export type Entry = { date: string; agent: string; status: string; lines: string[] }

/** `## [date] [agent] [statut]` puis des lignes de texte. */
export const parseEtat = (
  md: string,
): { title?: string; entries: Entry[]; intro: string[] } => {
  const entries: Entry[] = []
  const intro: string[] = []
  let title: string | undefined
  let cur: Entry | undefined
  for (const line of md.split('\n')) {
    const m = /^##\s*\[([^\]]*)\]\s*\[([^\]]*)\]\s*\[([^\]]*)\]\s*$/.exec(line)
    if (m) {
      cur = { date: m[1]!, agent: m[2]!, status: m[3]!, lines: [] }
      entries.push(cur)
    } else if (/^#\s+/.test(line) && !title) {
      title = line.replace(/^#\s+/, '')
    } else if (line.trim() !== '') {
      ;(cur ? cur.lines : intro).push(line)
    }
  }
  return { title, entries, intro }
}

// ---- formats du bandeau ---------------------------------------------------------

/** `claude-haiku-5-5` -> `haiku 5.5` ; un id inconnu reste tel quel. */
export const modelShort = (model?: string) => {
  const m = /(opus|sonnet|haiku)-(\d+)-(\d+)/i.exec(model ?? '')
  return m ? `${m[1]!.toLowerCase()} ${m[2]}.${m[3]}` : (model ?? '')
}

// ---- jauges en points, décisions rapides ------------------------------------

/** Jauge ●●●○○○○○○○ : n points, arrondi au plus proche. */
export const dots = (pct: number, n = 10): string => {
  const filled = Math.max(0, Math.min(n, Math.round(pct / (100 / n))))
  return '●'.repeat(filled) + '○'.repeat(n - filled)
}

/** Clé de la règle « approuver pour la session » : l'outil, et pour Bash les deux premiers mots. */
export const ruleKey = (tool: string, input: Record<string, unknown>): string => {
  if (tool !== 'Bash') return tool
  const words = (typeof input.command === 'string' ? input.command : '').trim().split(/\s+/)
  return `Bash:${words.slice(0, 2).join(' ')}`
}

export const refusalPresets = () => [
  {
    label: tr('Pas maintenant', 'Not now'),
    reason: tr("Pas maintenant : continue sans cette action et préviens-moi quand c'est prêt.", "Not now: carry on without this action and tell me when it's ready."),
  },
  {
    label: tr('Demande-moi avant', 'Ask me first'),
    reason: tr("Demande-moi d'abord en expliquant pourquoi cette action est nécessaire.", 'Ask me first, explaining why this action is needed.'),
  },
  {
    label: tr('Trop risqué', 'Too risky'),
    reason: tr('Trop risqué : propose une alternative plus sûre ou plus réversible.', 'Too risky: suggest a safer or more reversible alternative.'),
  },
]

export const PROJECT_FILE = 'docs/etat-projet.md'

export const promptRule = () =>
  tr(
    [
      `À la fin de ta tâche, mets à jour le fichier ${PROJECT_FILE} à la racine du dépôt (crée-le s'il manque).`,
      'Ajoute une entrée au format exact : `## [AAAA-MM-JJ] [ton nom ou ta description] [statut]` (statut : terminé, échec ou partiel),',
      "suivie de 3 lignes au maximum (fait, reste à faire, point d'attention). Ne modifie pas les entrées des autres agents.",
    ].join(' '),
    [
      `At the end of your task, update the file ${PROJECT_FILE} at the root of the repository (create it if it is missing).`,
      'Add an entry in this exact format: `## [YYYY-MM-DD] [your name or description] [status]` (status: done, failed or partial),',
      'followed by 3 lines at most (done, still to do, watch out). Do not edit other agents’ entries.',
    ].join(' '),
  )
