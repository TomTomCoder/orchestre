/**
 * Contrôle du contrat du plan par git (pas par les outils du modèle) : fichiers changés depuis le commit du
 * feu vert, commités ou non. Un `sed -i` ou un `tee` modifie le fichier : git le voit quand même.
 */
import type { EngineInterface } from 'claude-code'

import type { Contract, Pilote, PiloteStep } from '../types'
import { protectedChanges, parseNameOnly, parsePorcelain, violationNote } from './contract'
import { tr } from './i18n'
import { addReason } from './pilote-lib'
import { git } from './pilote-checks'

type Dollar = EngineInterface

/** Étapes dont la validation est soumise au contrat. */
const CHECKED_STEPS: readonly PiloteStep[] = ['tests', 'ci', 'prod']

/** Tous les chemins modifiés depuis `baseSha` : commits (`base..HEAD`) puis arbre de travail (suivis ou non). Lance une erreur si git échoue. */
export async function changedSince($: Dollar, baseSha: string): Promise<string[]> {
  const committed = parseNameOnly(await git($, ['diff', '--name-only', '--no-renames', `${baseSha}..HEAD`]))
  const working = parsePorcelain(await git($, ['status', '--porcelain', '--untracked-files=all']))
  return [...new Set([...committed, ...working])]
}

export type Violation = { files: string[]; note: string }

/**
 * Violation du contrat pour la validation de `step`, ou `undefined` si tout va bien (pas de contrat, accord donné,
 * étape non contrôlée, aucun fichier protégé touché). Si git ne répond pas alors qu'un contrat existe, le contrôle
 * échoue fermé : mieux vaut une pause qu'une protection muette.
 */
export async function contractViolation($: Dollar, p: Pilote, step: PiloteStep): Promise<Violation | undefined> {
  const contract: Contract | undefined = p.contract
  if (!contract || contract.isProtectedAllowed || !contract.baseSha || !CHECKED_STEPS.includes(step)) return undefined
  try {
    const files = protectedChanges(await changedSince($, contract.baseSha), contract)
    return files.length > 0 ? { files, note: violationNote(files) } : undefined
  } catch (err) {
    const note = tr(`Contrat du plan : contrôle git impossible (${String(err).slice(0, 120)}). Pilote en pause.`, `Plan contract: git check impossible (${String(err).slice(0, 120)}). Pilot paused.`)
    return { files: [], note }
  }
}

/** Pilote mis en pause par le contrat : sans question, motif conservé pour le registre des pauses. */
export const pauseForContract = (p: Pilote, violation: Violation): Pilote => ({
  ...p,
  isPaused: true,
  note: violation.note,
  reasons: addReason(p.reasons, violation.note),
})
