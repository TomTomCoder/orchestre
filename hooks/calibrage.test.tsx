/**
 * Tests du calibrage du choix de modèle : calcul par famille, fenêtre de temps, score des notes,
 * chaîne de hachage mixte (anciennes entrées sans `models`, puis une neuve) et résumé par famille.
 */
import { expect } from 'claude-code/testing'

import type { Rec } from '../types'
import { MIN_RATINGS_PER_FAMILY, modelUsage, ratingScore } from './calibrage'
import { chain, summarize, verifyChain } from './registre'
import { test } from './test-kit'

const SESSION = 'session-A'
const rec = (over: Partial<Rec>): Rec => ({
  id: 'r',
  session: SESSION,
  name: 'agent',
  type: 'general-purpose',
  family: 'sonnet',
  task: '',
  status: 'done',
  startTime: 1000,
  tokens: 0,
  usd: 1,
  ctxPct: 0,
  ...over,
})

type Body = { type: 'approved' | 'released' | 'evaluation'; extra?: Record<string, unknown> }
const build = async (bodies: Body[]): Promise<string[]> => {
  let prev = ''
  const out: string[] = []
  for (const [i, b] of bodies.entries()) {
    const c = await chain({ type: b.type, ts: `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`, ...b.extra }, prev)
    out.push(c.line)
    prev = c.hash
  }
  return out
}
const evaluation = (rating: string, family: string, usd: number): Body => ({
  type: 'evaluation',
  extra: { rating, models: [{ family, agents: 2, usd }] },
})

test('modelUsage : regroupe par famille, somme agents et coût, sous-agents compris', () => {
  const recs = [
    rec({ id: '1', family: 'opus', usd: 2 }),
    rec({ id: '2', family: 'sonnet', usd: 0.5, parentId: '1' }),
    rec({ id: '3', family: 'sonnet', usd: 0.25, parentId: '1' }),
    rec({ id: '4', family: 'haiku', usd: 0.1 }),
  ]
  const usage = modelUsage(recs, 0, 5000, SESSION)
  expect(usage).toEqual([
    { family: 'opus', agents: 1, usd: 2 },
    { family: 'sonnet', agents: 2, usd: 0.75 },
    { family: 'haiku', agents: 1, usd: 0.1 },
  ])
})

test('modelUsage : fenêtre de temps et session respectées, rien en dehors', () => {
  const recs = [
    rec({ id: 'avant', startTime: 500, family: 'opus' }),
    rec({ id: 'dedans', startTime: 2000, family: 'opus' }),
    rec({ id: 'apres', startTime: 9000, family: 'opus' }),
    rec({ id: 'autre-session', startTime: 2000, session: 'session-B', family: 'haiku' }),
  ]
  expect(modelUsage(recs, 1000, 3000, SESSION)).toEqual([{ family: 'opus', agents: 1, usd: 1 }])
  expect(modelUsage(recs, 5000, 6000, SESSION)).toEqual([])
  expect(modelUsage([], 0, 1, SESSION)).toEqual([])
})

test('ratingScore : Conforme 1, À retravailler 0,5, Rejeté 0, Je ne sais pas sans score', () => {
  expect(ratingScore('conforme')).toBe(1)
  expect(ratingScore('a_retravailler')).toBe(0.5)
  expect(ratingScore('rejete')).toBe(0)
  expect(ratingScore('inconnu')).toBeUndefined()
})

test('chaîne mixte : anciennes entrées sans models valides, entrée neuve avec models couverte par le hash', async () => {
  const lines = await build([
    { type: 'approved' },
    { type: 'released', extra: { environment: 'production' } },
    { type: 'evaluation', extra: { rating: 'conforme' } }, // ancienne évaluation, sans `models`
    evaluation('rejete', 'opus', 3),
  ])
  const v = await verifyChain(`${lines.join('\n')}\n`)
  expect(v.ok).toBe(true)
  expect(v.entries).toHaveLength(4)
  expect(v.entries[2]!.models).toBeUndefined()
  // Falsifier le coût de l'entrée neuve casse la chaîne à sa ligne.
  const tampered = [...lines.slice(0, 3), lines[3]!.replace('"usd":3', '"usd":0')]
  const bad = await verifyChain(tampered.join('\n'))
  expect(bad.ok).toBe(false)
  if (!bad.ok) expect(bad.line).toBe(4)
})

test('summarize : peu de notes → une ligne par famille et « Trop peu de notes pour conclure »', async () => {
  const lines = await build([{ type: 'approved' }, { type: 'released' }, evaluation('conforme', 'opus', 2), evaluation('a_retravailler', 'opus', 4), evaluation('rejete', 'haiku', 0.5)])
  const text = summarize(await verifyChain(lines.join('\n')))
  expect(text).toContain('Par famille de modèle')
  expect(text).toContain('Opus : 2 note(s) · Conforme 1 · À retravailler 1 · Rejeté 0 · coût moyen 3,00 $')
  expect(text).toContain('Haiku : 1 note(s)')
  expect(text).not.toContain('Sonnet')
  expect(text).toContain('Trop peu de notes pour conclure')
})

test('summarize : assez de notes → pas de « trop peu », et sans models aucune section', async () => {
  const many = Array.from({ length: MIN_RATINGS_PER_FAMILY }, () => evaluation('conforme', 'sonnet', 1))
  const enough = summarize(await verifyChain((await build(many)).join('\n')))
  expect(enough).toContain(`Sonnet : ${MIN_RATINGS_PER_FAMILY} note(s)`)
  expect(enough).not.toContain('Trop peu')
  const old = summarize(await verifyChain((await build([{ type: 'evaluation', extra: { rating: 'conforme' } }])).join('\n')))
  expect(old).not.toContain('Par famille')
})
