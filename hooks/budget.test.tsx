/**
 * Tests de l'alerte de coût et du budget optionnel (budget.ts) : somme avec sous-agents, seuils 80/100 %,
 * désactivé à 0, une seule alerte entre deux rafraîchissements, pause du pilote à 100 %.
 */
import { expect } from 'claude-code/testing'
import { test } from './test-kit'

import type { Pilote, Rec } from '../types'
import { BUDGET_WARN_RATIO, EMPTY_MEMO, budgetState, checkBudget, evaluateBudget, parseBudget, resetBudgetMemo, spentUsd } from './budget'
import { PILOTE_OFF } from './pilote-lib'

const rec = (id: string, session: string, usd: number, parentId?: string): Rec => ({
  id, session, parentId, name: id, type: 't', family: 'autre', task: '', status: 'running', startTime: 1, tokens: 0, usd, ctxPct: 0,
})

const autonomous: Pilote = { ...PILOTE_OFF, isOn: true, step: 'tests' }

/** Dépendances simulées : le pilote et les toasts sont relevés dans des listes. */
const fakeDeps = (budget: number, recs: readonly Rec[], pilote: Pilote = autonomous) => {
  const toasts: string[] = []
  const state = { pilote }
  return {
    toasts,
    state,
    deps: {
      budget,
      session: 'main',
      recs,
      sessionUsd: 0,
      toast: (t: string) => void toasts.push(t),
      getPilote: async () => state.pilote,
      setPilote: async (next: Pilote) => {
        state.pilote = next
      },
    },
  }
}

test('spentUsd additionne la session, ses sous-agents et ses sous-sessions, sans compter les autres', () => {
  const recs = [
    rec('a', 'main', 1),
    rec('b', 'main', 2, 'a'),
    rec('c', 'autre', 4, 'b'), // sous-session rattachée par la chaîne parentId
    rec('d', 'autre', 100), // session étrangère : exclue
  ]
  expect(spentUsd(recs, 'main')).toBe(7)
  expect(spentUsd([], 'main')).toBe(0)
})

test('spentUsd retient le plus grand du coût moteur et de la somme des agents, jamais leur somme', () => {
  expect(spentUsd([rec('a', 'main', 1)], 'main', 5)).toBe(5)
  expect(spentUsd([rec('a', 'main', 6)], 'main', 5)).toBe(6)
})

test('budgetState : off à 0, ok sous 80 %, warn à 80 %, over à 100 %', () => {
  expect(BUDGET_WARN_RATIO).toBe(0.8)
  expect(budgetState(50, 0)).toBe('off')
  expect(budgetState(7.9, 10)).toBe('ok')
  expect(budgetState(8, 10)).toBe('warn')
  expect(budgetState(9.99, 10)).toBe('warn')
  expect(budgetState(10, 10)).toBe('over')
})

test('parseBudget : nombre positif, sinon 0 (désactivé)', () => {
  expect(parseBudget(12.5)).toBe(12.5)
  expect(parseBudget('3,5')).toBe(3.5)
  expect(parseBudget(undefined)).toBe(0)
  expect(parseBudget('abc')).toBe(0)
  expect(parseBudget(-4)).toBe(0)
})

test('evaluateBudget : un seul toast par palier, et rien si le budget est désactivé', () => {
  const warn = evaluateBudget(EMPTY_MEMO, 8, 10, PILOTE_OFF)
  expect(warn.toast).toContain('80')
  expect(warn.pilote).toBeUndefined()
  expect(evaluateBudget(warn.memo, 8.5, 10, PILOTE_OFF).toast).toBeUndefined()
  expect(evaluateBudget(EMPTY_MEMO, 999, 0, autonomous)).toEqual({ memo: EMPTY_MEMO })
})

test('checkBudget : 80 % puis 100 %, deux toasts au total malgré des rafraîchissements répétés', async () => {
  resetBudgetMemo()
  const f = fakeDeps(10, [rec('a', 'main', 8.5)], PILOTE_OFF)
  for (let i = 0; i < 5; i++) await checkBudget(f.deps)
  expect(f.toasts).toHaveLength(1)
  const over = fakeDeps(10, [rec('a', 'main', 11)], PILOTE_OFF)
  for (let i = 0; i < 5; i++) await checkBudget(over.deps)
  expect(over.toasts).toHaveLength(1) // palier 100 % signalé une fois ; le pilote éteint n'est pas touché
  resetBudgetMemo()
})

test('checkBudget : à 100 % le pilote autonome passe en pause avec la raison, une seule fois', async () => {
  resetBudgetMemo()
  const f = fakeDeps(10, [rec('a', 'main', 6), rec('b', 'main', 5, 'a')])
  await checkBudget(f.deps)
  expect(f.state.pilote.isPaused).toBe(true)
  expect(f.state.pilote.isOn).toBe(true) // le pilote reste actif, seulement en pause
  expect(f.state.pilote.note).toContain('11')
  expect(f.state.pilote.reasons?.[0]).toContain('Budget')
  expect(f.toasts).toHaveLength(2) // alerte de budget + pause
  await checkBudget(f.deps)
  expect(f.toasts).toHaveLength(2)
  const resumed = { ...f.state.pilote, isPaused: false } // la personne reprend : pas de nouvelle pause forcée
  f.state.pilote = resumed
  await checkBudget(f.deps)
  expect(f.state.pilote.isPaused).toBe(false)
  resetBudgetMemo()
})

test('checkBudget : aucune action si le budget vaut 0', async () => {
  resetBudgetMemo()
  const f = fakeDeps(0, [rec('a', 'main', 1000)])
  await checkBudget(f.deps)
  expect(f.toasts).toHaveLength(0)
  expect(f.state.pilote).toBe(autonomous)
})
