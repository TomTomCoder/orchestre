/**
 * CALIBRAGE du choix de modèle : croise la note humaine d'une mise en production avec les familles de modèles
 * (Opus, Sonnet, Haiku) réellement utilisées entre le feu vert et la livraison. Fonctions pures, sans écriture.
 * Le champ `models` de l'entrée `evaluation` du registre est optionnel : les anciennes entrées restent valides.
 */
import type { Rec } from '../types'
import { num, tr } from './i18n'
import type { Entry, Rating } from './registre'

export type Family = Rec['family']
export type ModelUsage = { family: Family; agents: number; usd: number }

/** Familles dans l'ordre d'affichage. */
export const FAMILIES: readonly Family[] = ['opus', 'sonnet', 'haiku', 'autre']
/** En deçà de ce nombre de notes par famille, on ne conclut rien. */
export const MIN_RATINGS_PER_FAMILY = 5
const USD_DECIMALS = 10_000 // coût arrondi au dix-millième : valeur stable dans le hachage

const familyName = (f: Family): string => (f === 'autre' ? tr('Autre', 'Other') : `${f[0]!.toUpperCase()}${f.slice(1)}`)
const RATING_ORDER: readonly Rating[] = ['conforme', 'a_retravailler', 'rejete']

/** Note → score : Conforme 1, À retravailler 0,5, Rejeté 0 ; « Je ne sais pas » n'a pas de score. */
export const ratingScore = (rating: Rating): number | undefined => {
  if (rating === 'conforme') return 1
  if (rating === 'a_retravailler') return 0.5
  if (rating === 'rejete') return 0
  return undefined
}

const round = (usd: number): number => Math.round(usd * USD_DECIMALS) / USD_DECIMALS
const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0)

/**
 * Agents de la session (et de ses sous-agents, qui portent le même libellé de session) lancés dans la fenêtre
 * [sinceMs, untilMs], regroupés par famille ; les familles sans agent n'apparaissent pas.
 */
export const modelUsage = (recs: readonly Rec[], sinceMs: number, untilMs: number, sessionLabel: string): ModelUsage[] =>
  FAMILIES.flatMap(family => {
    const mine = recs.filter(r => r.session === sessionLabel && r.family === family && r.startTime >= sinceMs && r.startTime <= untilMs)
    return mine.length === 0 ? [] : [{ family, agents: mine.length, usd: round(mine.reduce((sum, r) => sum + finite(r.usd), 0)) }]
  })

/** Lit un champ `models` d'une entrée en le validant (donnée du fichier : rien n'est présumé). */
export const readModels = (raw: unknown): ModelUsage[] =>
  Array.isArray(raw)
    ? raw.flatMap((m): ModelUsage[] => {
        const item = m as Partial<ModelUsage> | null
        return item && FAMILIES.includes(item.family as Family) ? [{ family: item.family as Family, agents: finite(item.agents), usd: finite(item.usd) }] : []
      })
    : []

/** Famille dominante d'une livraison : la plus chère, à égalité celle qui a le plus d'agents. */
export const dominantFamily = (models: readonly ModelUsage[]): Family | undefined =>
  [...models].sort((a, b) => b.usd - a.usd || b.agents - a.agents)[0]?.family

type Stat = { family: Family; counts: Record<Rating, number>; total: number; usd: number }

/** Statistiques par famille dominante : une évaluation sans `models` ou sans note exploitable est ignorée. */
const statsByFamily = (entries: readonly Entry[]): Stat[] =>
  FAMILIES.flatMap(family => {
    const mine = entries.filter(e => e.type === 'evaluation' && dominantFamily(readModels(e.models)) === family)
    const counts = { conforme: 0, a_retravailler: 0, rejete: 0, inconnu: 0 }
    for (const e of mine) if (typeof e.rating === 'string' && e.rating in counts) counts[e.rating as Rating] += 1
    const usd = mine.reduce((sum, e) => sum + readModels(e.models).reduce((s, m) => s + m.usd, 0), 0)
    return mine.length === 0 ? [] : [{ family, counts, total: mine.length, usd }]
  })

const lineFor = (s: Stat, label: (r: Rating) => string): string => {
  const split = RATING_ORDER.map(r => `${label(r)} ${s.counts[r]}`).join(' · ')
  const cost = tr(`coût moyen ${num(s.usd / s.total, 2)} $`, `average cost $${num(s.usd / s.total, 2)}`)
  return `${familyName(s.family)} : ${tr(`${s.total} note(s)`, `${s.total} rating(s)`)} · ${split} · ${cost}`
}

/** Section « Par famille de modèle » de `/registre` : une ligne par famille, puis une phrase prudente. "" sans donnée. */
export const familySection = (entries: readonly Entry[], label: (r: Rating) => string): string => {
  const stats = statsByFamily(entries)
  if (stats.length === 0) return ''
  const isThin = stats.some(s => s.total < MIN_RATINGS_PER_FAMILY)
  const verdict = isThin
    ? tr(`Trop peu de notes pour conclure (moins de ${MIN_RATINGS_PER_FAMILY} par famille).`, `Too few ratings to conclude (fewer than ${MIN_RATINGS_PER_FAMILY} per family).`)
    : tr('Ces chiffres sont indicatifs : la note dépend aussi de la difficulté du chantier.', 'These figures are indicative: the rating also depends on how hard the workstream was.')
  return [tr('Par famille de modèle (livraisons notées) :', 'By model family (rated releases):'), ...stats.map(s => `  ${lineFor(s, label)}`), verdict].join('\n')
}
