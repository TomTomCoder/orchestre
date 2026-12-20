/**
 * Alerte de coût et budget optionnel (option `budgetUsd`, 0 = désactivé par défaut).
 *
 *  - à 80 % du budget : un toast d'avertissement, une seule fois ;
 *  - à 100 % : un toast, et le pilote en exécution autonome passe en PAUSE avec la raison (sans question).
 *    Le bouton Auto n'est pas coupé.
 *
 * La logique est pure (`evaluateBudget`) ; `checkBudget` ne fait que mémoriser l'état déjà signalé entre
 * deux rafraîchissements (toutes les 2 s) pour ne jamais doubler une alerte.
 */
import type { Pilote, Rec } from '../types'
import { num, tr } from './i18n'
import { addReason, isAutonomous } from './pilote-lib'

export type BudgetState = 'off' | 'ok' | 'warn' | 'over'

/** Part du budget à partir de laquelle l'avertissement part. */
export const BUDGET_WARN_RATIO = 0.8
/** Durée d'affichage des toasts de budget (ms). */
const TOAST_MS = 8000
const RANK: Record<BudgetState, number> = { off: 0, ok: 0, warn: 1, over: 2 }

/** Ce qui a déjà été signalé pour cette session. */
export type BudgetMemo = { reported: BudgetState; isPilotePaused: boolean }
export const EMPTY_MEMO: BudgetMemo = { reported: 'off', isPilotePaused: false }

/** Valeur de l'option : nombre positif, sinon 0 (désactivé). */
export const parseBudget = (raw: unknown): number => {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * Dépense de la session : ses agents, leurs sous-agents (chaîne `parentId`, même sous une autre session
 * du store partagé) ; chaque agent compte une fois. `sessionUsd` (coût total relevé par le moteur) sert de
 * plancher : le plus grand des deux est retenu, jamais leur somme, pour ne pas compter deux fois.
 */
export const spentUsd = (recs: readonly Rec[], sessionLabel: string, sessionUsd = 0): number => {
  const counted = new Set(recs.filter(r => r.session === sessionLabel).map(r => r.id))
  let size = -1
  while (size !== counted.size) {
    size = counted.size
    for (const r of recs) if (r.parentId !== undefined && counted.has(r.parentId)) counted.add(r.id)
  }
  const fromRecs = recs.filter(r => counted.has(r.id)).reduce((sum, r) => sum + (r.usd || 0), 0)
  return Math.max(fromRecs, sessionUsd)
}

export const budgetState = (spent: number, budget: number): BudgetState => {
  if (!(budget > 0)) return 'off'
  if (spent >= budget) return 'over'
  return spent >= budget * BUDGET_WARN_RATIO ? 'warn' : 'ok'
}

const usd = (n: number) => `${num(n, 2)} $`

/** Texte du toast ; vide si l'état n'appelle aucune alerte. */
export const budgetToast = (state: BudgetState, spent: number, budget: number): string => {
  if (state === 'warn')
    return tr(`Budget : ${usd(spent)} dépensés sur ${usd(budget)} (80 % atteints).`, `Budget: ${usd(spent)} spent of ${usd(budget)} (80% reached).`)
  if (state === 'over')
    return tr(
      `Budget atteint : ${usd(spent)} dépensés sur ${usd(budget)}. Le mode Auto reste actif.`,
      `Budget reached: ${usd(spent)} spent of ${usd(budget)}. Auto mode stays on.`,
    )
  return ''
}

/** Pilote mis en pause pour budget atteint (raison explicite, aucune question). */
export const pausedForBudget = (p: Pilote, spent: number, budget: number): Pilote => {
  const why = tr(`Budget atteint : ${usd(spent)} dépensés sur ${usd(budget)}.`, `Budget reached: ${usd(spent)} spent of ${usd(budget)}.`)
  return { ...p, isPaused: true, note: why, reasons: addReason(p.reasons, why) }
}

export type BudgetOutcome = { memo: BudgetMemo; toast?: string; pilote?: Pilote }

/** Décide des alertes à émettre ; ne mute rien. Un état déjà signalé ne se répète pas. */
export const evaluateBudget = (memo: BudgetMemo, spent: number, budget: number, pilote: Pilote): BudgetOutcome => {
  const state = budgetState(spent, budget)
  if (state === 'off') return { memo: EMPTY_MEMO }
  // L'état retenu suit la dépense réelle : si le budget est relevé, une nouvelle alerte redevient possible.
  const shouldToast = RANK[state] > RANK[memo.reported]
  const shouldPause = state === 'over' && !memo.isPilotePaused && isAutonomous(pilote)
  const next: BudgetMemo = { reported: state, isPilotePaused: memo.isPilotePaused || shouldPause }
  return {
    memo: next,
    toast: shouldToast ? budgetToast(state, spent, budget) : undefined,
    pilote: shouldPause ? pausedForBudget(pilote, spent, budget) : undefined,
  }
}

export type BudgetDeps = {
  budget: number
  session: string
  recs: readonly Rec[]
  sessionUsd: number
  toast: (text: string, opts: { timeoutMs: number }) => unknown
  getPilote: () => Promise<Pilote>
  setPilote: (next: Pilote) => Promise<unknown>
}

let memo: BudgetMemo = EMPTY_MEMO

/** Remet la mémoire à zéro (nouvelle session, tests). */
export const resetBudgetMemo = () => {
  memo = EMPTY_MEMO
}

/** Appelée à chaque rafraîchissement : aucune action si le budget est à 0. */
export async function checkBudget(d: BudgetDeps): Promise<void> {
  if (!(d.budget > 0)) return
  const out = evaluateBudget(memo, spentUsd(d.recs, d.session, d.sessionUsd), d.budget, await d.getPilote())
  memo = out.memo
  if (out.pilote) await d.setPilote(out.pilote)
  if (out.toast) d.toast(out.toast, { timeoutMs: TOAST_MS })
  if (out.pilote) d.toast(`${tr('Pilote en pause : ', 'Pilot paused: ')}${out.pilote.note ?? ''}`, { timeoutMs: TOAST_MS })
}
