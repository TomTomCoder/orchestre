/**
 * Écriture fusionnée dans `$.store`, partagé entre sessions : plusieurs sessions écrivent les mêmes clés,
 * et « le dernier écrit gagne » perdrait les lignes des autres. `mergeStore` relit la clé juste avant
 * d'écrire et laisse l'appelant fusionner (par id) ; il sert à toutes les clés du mod.
 */
import type { EngineInterface } from 'claude-code'

type Dollar = EngineInterface

// Une file par clé : deux écritures de ce processus sur la même clé ne se chevauchent jamais.
const queues = new Map<string, Promise<unknown>>()

const isShapeOf = (raw: unknown, empty: unknown): boolean => {
  if (raw === undefined || raw === null) return false
  if (Array.isArray(empty)) return Array.isArray(raw)
  return typeof raw === typeof empty && !Array.isArray(raw)
}

/** Valeur stockée sous `key`, ou `empty` si elle manque ou n'a pas la forme attendue (tableau, objet…). */
export async function readStored<T>($: Dollar, key: string, empty: T): Promise<T> {
  const raw = await $.store.get(key)
  return isShapeOf(raw, empty) ? (raw as T) : empty
}

/**
 * Relit `key` dans `$.store`, applique `fn` à la valeur relue (jamais à une copie ancienne), écrit le
 * résultat et le rend. `fn` ne doit pas muter son argument. Une erreur d'écriture est relancée.
 *
 * @example
 *   await mergeStore($, 'turns', rows => upsertById(rows, [row]), [] as TurnRow[])
 */
export async function mergeStore<T>($: Dollar, key: string, fn: (current: T) => T, empty: T): Promise<T> {
  const run = async (): Promise<T> => {
    const next = fn(await readStored($, key, empty))
    await $.store.set(key, next)
    return next
  }
  const job = (queues.get(key) ?? Promise.resolve()).then(run, run)
  queues.set(key, job.catch(() => undefined))
  return job
}

/** Remplace (ou ajoute) par id : les lignes que `items` ne mentionne pas sont gardées telles quelles. */
export const upsertById = <T extends { id: string }>(current: readonly T[], items: readonly T[]): T[] => {
  const ids = new Set(items.map(i => i.id))
  return [...current.filter(c => !ids.has(c.id)), ...items]
}

/** Retire les lignes dont l'id figure dans `ids`. */
export const removeById = <T extends { id: string }>(current: readonly T[], ids: ReadonlySet<string>): T[] =>
  current.filter(c => !ids.has(c.id))
