/**
 * Règles de fiabilité multi-sessions, sans accès au moteur (testables seules) : tours orphelins,
 * clé d'alerte stable, modèle de la session principale, valeurs vides d'un atome survivant.
 */
import type { TurnRow } from '../types'
import { STALE_RUNNING_MS } from './deck-lib'
import { tr } from './i18n'

/**
 * Un tour « en cours » est orphelin : ligne `turn:` de la session courante autre que le tour courant,
 * ou ligne d'une autre session muette depuis plus de STALE_RUNNING_MS (elle peut encore tourner avant).
 */
export const isOrphanTurn = (r: TurnRow, session: string, currentTurnId: string, at: number): boolean => {
  if (r.status !== 'running') return false
  if (r.session !== session) return at - r.start > STALE_RUNNING_MS
  // Rechargement du mod : le tour courant n'est pas encore connu (currentTurnId vide), il peut tourner : seul un vieux tour est orphelin.
  if (currentTurnId === '') return r.id.startsWith('turn:') && at - r.start > STALE_RUNNING_MS
  return r.id.startsWith('turn:') && r.id !== `turn:${currentTurnId}`
}

/** Tour fermé à tort comme « interrompu » (par un démarrage qui ne connaissait pas encore le tour courant). */
export const isMarkedInterrupted = (r: TurnRow): boolean => r.status === 'failed' && (r.action === 'interrompu' || r.action === 'interrupted')

/** Ferme les tours orphelins (copie) ; les tours d'une autre session récente restent en cours. */
export const closeOrphanTurns = (rows: readonly TurnRow[], session: string, currentTurnId: string, at: number): TurnRow[] =>
  rows.map(r =>
    isOrphanTurn(r, session, currentTurnId, at) ? { ...r, status: 'failed' as const, action: tr('interrompu', 'interrupted'), end: at } : r,
  )

const MINUTE_MS = 60_000

/** Clé d'une alerte de quota : `resetsAt` arrondi à la minute (l'API le fait varier de quelques ms). */
export const alertKey = (kind: string, threshold: number, resetsAt?: number): string =>
  `${kind}:${threshold}:${resetsAt === undefined ? '' : Math.floor(resetsAt / MINUTE_MS)}`

/** Même modèle (id complet ou alias : « opus » correspond à « claude-opus-5-5 »). */
export const sameModel = (a: string, b: string): boolean => {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  if (x === '' || y === '') return false // un modèle inconnu ne ressemble à aucun autre (`includes('')` serait toujours vrai)
  return x === y || x.includes(y) || y.includes(x)
}

/** Atome survivant à un rechargement : vide (tableau ou objet sans clé) ou égal à sa valeur par défaut. */
export const isBlank = (value: unknown, defaults?: unknown): boolean =>
  Array.isArray(value)
    ? value.length === 0
    : value !== null && typeof value === 'object'
      ? Object.keys(value).length === 0 || (defaults !== undefined && JSON.stringify(value) === JSON.stringify(defaults))
      : value === undefined
