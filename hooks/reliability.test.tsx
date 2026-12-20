/**
 * Tests de fiabilité multi-sessions et de performance : écritures fusionnées dans `$.store`, tours orphelins,
 * rechargement (session.start rejoué), relais lié à son tour, alertes en double, `.catch`, règle du prompt.
 */
import type { EngineInterface } from 'claude-code'
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { Chantier, Levels, Rec, Relay, Req, TurnRow } from '../types'
import { LEVELS_DEFAULT } from './autonomie'
import { STALE_RUNNING_MS, pruneRows } from './deck-lib'
import { MAX_DONE, mapStatus, pruneDone } from './lib'
import { alertKey, closeOrphanTurns, isBlank, sameModel } from './reliability'
import { mergeStore, removeById, upsertById } from './store-merge'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const NOW = 2_000_000
const SESSION = 'abcdef12'
const MINUTE = 60_000

const BAND = {
  plugin: 'orchestre',
  component: 'AbovePrompt',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const row = (over: Partial<TurnRow>): TurnRow => ({ id: 'turn:x', title: 't', sub: 'conversation', status: 'running', start: NOW - 1000, session: SESSION, ...over })

type Write = { key: string; value: unknown }
type World = {
  agents: unknown[]
  rateLimits: unknown[]
  model: string
  submits: string[]
  toasts: string[]
  listCalls: number
  isStoreBroken: boolean // `$.store.set` échoue
  hasRelayFile: boolean
  spawnModels: (string | undefined)[]
}
const newWorld = (over: Partial<World> = {}): World => ({ agents: [], rateLimits: [], model: 'claude-opus-5-5', submits: [], toasts: [], listCalls: 0, isStoreBroken: false, hasRelayFile: false, spawnModels: [], ...over })

/** Stockage en mémoire lisible par le test (`mock.store` ne rend rien) : `data` joue « une autre session qui écrit ». */
const memoryStore = (on: On, data: Record<string, unknown>, world: World) => {
  const copy = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.get', (_, e) => ({ value: copy(data[e.key]) }))
  on('store.set', (_, e) => {
    if (world.isStoreBroken) throw new Error('disque plein')
    data[e.key] = copy(e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete data[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(data) }))
}

/** Écoute les écritures d'atomes ; `seed` répond à la lecture d'un atome (état qui survit à un rechargement). */
const stateSpy = (on: On, seed: Record<string, [value: unknown, reads: number]> = {}, failKeys: readonly string[] = []) => {
  const writes: Write[] = []
  // Les atomes à `shape` sont rangés sous une enveloppe { shape, value }.
  const SHAPE = 'orchestre-1'
  on('state.get', (_, e, next) => {
    const planted = seed[e.key]
    if (!planted || planted[1] <= 0) return next(e)
    seed[e.key] = [planted[0], planted[1] - 1] // la valeur plantée sert `reads` lectures, puis le moteur reprend
    return { value: { value: { shape: SHAPE, value: planted[0] }, version: 0 } }
  })
  on('state.set', (_, e, next) => {
    if (failKeys.includes(e.key)) return { value: { isSet: false as const, version: 99 } } // toujours battu : `update` finit par échouer
    writes.push({ key: e.key, value: (e.value as { value?: unknown } | undefined)?.value })
    return next(e)
  })
  const last = <T,>(key: string) => writes.filter(w => w.key === key).at(-1)?.value as T | undefined
  const count = (key: string) => writes.filter(w => w.key === key).length
  return { writes, last, count }
}

const engine = (on: On, world: World, data: Record<string, unknown> = {}, now = NOW) => {
  const clock = mock.clock(on, { now })
  memoryStore(on, data, world)
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: `${SESSION}3456` }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.model', () => ({ value: world.model }))
  on('agent.limits', () => ({ value: { concurrent: 20, depth: 2, isBackgroundEnabled: true } }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => {
    world.listCalls += 1
    return { value: world.agents as never }
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 1, window: 1_000_000, percent: 1 }, rateLimits: world.rateLimits, cost: { usd: 0 } } as never,
  }))
  on('session.messages', () => ({ value: [] as never }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n' }))
  on('fs.exists', () => ({ value: world.hasRelayFile }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.submit', (_, e) => {
    world.submits.push(e.text)
    return { text: e.text }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('command.run', () => ({}))
  on('prompt.fill', () => ({ isFilled: true }))
  on('prompt.compose', () => ({ sections: [] }))
  on('ui.toast', (_, e) => {
    world.toasts.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('agent.spawn', (_, e) => {
    world.spawnModels.push(e.model)
    return { agentId: 'ag1', model: e.model ?? 'x' } as never
  })
  on('tool.call', (_, e) => ({ result: { tool: e.tool } }))
  return { clock, data }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

// ---- 1. mergeStore : écritures qui ne s'écrasent pas ---------------------------------------------------

/** Faux `$.store` : chaque lecture et chaque écriture attend un tour, comme un vrai accès disque. */
const slowStore = (data: Record<string, unknown>) =>
  ({
    store: {
      get: async (key: string) => {
        await Promise.resolve()
        return JSON.parse(JSON.stringify(data[key] ?? null)) ?? undefined
      },
      set: async (key: string, value: unknown) => {
        await Promise.resolve()
        await Promise.resolve()
        data[key] = JSON.parse(JSON.stringify(value))
      },
    },
  }) as unknown as EngineInterface

test('mergeStore : des écritures simultanées gardent chacune leur ligne (pas de dernier gagnant)', async () => {
  const data: Record<string, unknown> = {}
  const $ = slowStore(data)
  await Promise.all(['a', 'b', 'c'].map(x => mergeStore($, 'k', (s: string[]) => [...s, x], [] as string[])))
  expect((data.k as string[]).sort()).toEqual(['a', 'b', 'c'])
})

test('mergeStore : la valeur est relue juste avant l’écriture ; une forme inattendue repart de la valeur vide', async () => {
  const data: Record<string, unknown> = { k: { not: 'une liste' } }
  const $ = slowStore(data)
  expect(await mergeStore($, 'k', (s: string[]) => [...s, 'a'], [] as string[])).toEqual(['a'])
  data.k = ['autre-session'] // une autre session écrit entre deux appels
  expect(await mergeStore($, 'k', (s: string[]) => [...s, 'moi'], [] as string[])).toEqual(['autre-session', 'moi'])
})

test('upsertById / removeById : fusion par id sans toucher aux autres lignes', () => {
  const a = { id: 'a', v: 1 }
  const b = { id: 'b', v: 2 }
  expect(upsertById([a, b], [{ id: 'a', v: 9 }])).toEqual([b, { id: 'a', v: 9 }])
  expect(removeById([a, b], new Set(['a']))).toEqual([b])
  expect(a.v).toBe(1)
})

test('tour de la session : la ligne écrite par une autre session entre-temps est conservée', async ($, on) => {
  const foreign = row({ id: 'turn:autre', session: 'zz000000', status: 'done', end: NOW - 10 })
  const { data } = engine(on, newWorld(), { turns: [] })
  await start($)
  data.turns = [foreign] // une autre session écrit pendant que celle-ci tourne
  await $.turn.start({ text: 'Fais X', turnId: 't1' })
  const rows = data.turns as TurnRow[]
  expect(rows.map(r => r.id).sort()).toEqual(['turn:autre', 'turn:t1'])
})

test('fin de tour : le statut passe à « done » dans le stockage et l’action posée par tool.call est gardée', async ($, on) => {
  const { data } = engine(on, newWorld())
  const spy = stateSpy(on)
  await start($)
  await $.turn.start({ text: 'Fais X', turnId: 't1' })
  await $.tool.call({ tool: 'Read', file_path: '/a' } as never)
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  const atomRow = spy.last<TurnRow[]>('turns')?.find(r => r.id === 'turn:t1')
  expect(atomRow?.status).toBe('done')
  expect(atomRow?.action).toBe('Read')
  expect((data.turns as TurnRow[]).find(r => r.id === 'turn:t1')?.status).toBe('done')
})

test('décisions et fonctions : relues dans le stockage avant l’écriture', async ($, on) => {
  const { data } = engine(on, newWorld(), { features: { cap: true } })
  await start($)
  data.features = { cap: true, jauge: false, relayPct: 70 } // changé par une autre session
  const ui = await $.ui.mount({ plugin: 'orchestre', component: 'SessionMode', requestId: 'modes', props: { modes: [] }, surface: 'desktop' } as never)
  await ui.press({ key: 'chip-cap' })
  const features = data.features as Record<string, unknown>
  expect(features.cap).toBe(false)
  expect(features.jauge).toBe(false) // le réglage de l'autre session survit
  expect(features.relayPct).toBe(70)
  await ui.unmount()
})

// ---- 2. tours orphelins ------------------------------------------------------------------------------

test('closeOrphanTurns : autre session récente gardée, autre session > 6 h et ancien tour de la session fermés', () => {
  const at = 10 * 3_600_000
  const recent = row({ id: 'turn:r', session: 'zz', start: at - MINUTE })
  const stale = row({ id: 'turn:s', session: 'zz', start: at - STALE_RUNNING_MS - 1 })
  const mine = row({ id: 'turn:m', start: at - MINUTE })
  const current = row({ id: 'turn:c', start: at - MINUTE })
  const out = closeOrphanTurns([recent, stale, mine, current], SESSION, 'c', at)
  expect(out.map(r => r.status)).toEqual(['running', 'failed', 'failed', 'running'])
  expect(recent.status).toBe('running') // copie : l'entrée n'est pas modifiée
})

test('pruneRows : un « running » orphelin n’est pas gardé indéfiniment', () => {
  const at = 10 * 3_600_000
  const kept = pruneRows([row({ start: at - MINUTE }), row({ id: 'turn:o', start: at - STALE_RUNNING_MS - 1 })], at)
  expect(kept.map(r => r.id)).toEqual(['turn:x'])
})

test('start : le tour orphelin d’une autre session ancienne est fermé aussi dans le stockage', async ($, on) => {
  const at = 10 * 3_600_000
  const old = row({ id: 'turn:old', session: 'zz000000', start: 1 })
  const fresh = row({ id: 'turn:fresh', session: 'zz000000', start: at - MINUTE })
  const mine = row({ id: 'turn:mine', start: at - MINUTE }) // rechargement : le tour courant n'est pas encore connu, il peut tourner
  const mineOld = row({ id: 'turn:mine-old', start: 1 })
  const { data } = engine(on, newWorld(), { turns: [old, fresh, mine, mineOld] }, at)
  await start($)
  const byId = new Map((data.turns as TurnRow[]).map(r => [r.id, r]))
  expect(byId.get('turn:old')?.status).toBe('failed')
  expect(byId.get('turn:fresh')?.status).toBe('running')
  expect(byId.get('turn:mine')?.status).toBe('running')
  expect(byId.get('turn:mine-old')?.status).toBe('failed')
  expect(byId.get('turn:mine-old')?.action).toBe('interrompu')
})

// ---- 3. Rec.task plafonné, liste des terminés plafonnée ---------------------------------------------------

test('Rec.task : le prompt du sous-agent est tronqué à 300 caractères', async ($, on) => {
  const world = newWorld()
  const { clock } = engine(on, world)
  const spy = stateSpy(on)
  await start($)
  await $.agent.spawn({ prompt: 'x'.repeat(5000), description: 'd', subagentType: 'general-purpose', fork: false, background: true } as never)
  world.agents = [
    { id: 'ag1', description: 'd', type: 'general-purpose', status: 'running', taskStatus: 'running', label: '', startTime: 1, cwd: '/', tokenCount: 0, tokenSamples: [], kind: 'local_agent', hasRow: true, model: 'claude-sonnet-5-5' },
  ]
  await clock.advance(2000)
  const rec = spy.last<Rec[]>('recs')?.find(r => r.id === `${SESSION}:ag1`)
  expect(rec?.task.length).toBeLessThanOrEqual(300)
  expect(rec?.task.startsWith('xxx')).toBe(true)
})

test('pruneDone : au plus MAX_DONE terminés (les plus récents), les agents en cours restent tous', () => {
  const base = { session: 's', name: 'n', type: 't', family: 'autre' as const, task: '', startTime: 0, tokens: 0, usd: 0, ctxPct: 0 }
  const done = Array.from({ length: MAX_DONE + 20 }, (_, i): Rec => ({ ...base, id: `d${i}`, status: 'done', endTime: NOW - 1000 + i }))
  const running = Array.from({ length: 5 }, (_, i): Rec => ({ ...base, id: `r${i}`, status: 'running' }))
  const out = pruneDone([...done, ...running], NOW)
  expect(out.filter(r => r.status === 'done')).toHaveLength(MAX_DONE)
  expect(out.filter(r => r.status === 'running')).toHaveLength(5)
  expect(out.some(r => r.id === 'd0')).toBe(false)
  expect(out.some(r => r.id === `d${MAX_DONE + 19}`)).toBe(true)
})

test('écriture refusée par le stockage : un toast prévient, une seule fois', async ($, on) => {
  const world = newWorld()
  engine(on, world)
  await start($)
  world.isStoreBroken = true
  await $.turn.start({ text: 'A', turnId: 't1' })
  await $.turn.start({ text: 'B', turnId: 't2' })
  expect(world.toasts.filter(t => /enregistrement impossible/.test(t))).toHaveLength(1)
})

// ---- 4. .catch -----------------------------------------------------------------------------------------

test('outil pilote : si le crochet échoue, le modèle reçoit un texte d’erreur et continue', async ($, on) => {
  const world = newWorld()
  engine(on, world)
  await start($)
  await $.command.run({ command: 'pilote' } as never)
  world.isStoreBroken = true
  const ran = await $.tool.call({ tool: 'mcp__orchestre__pilote', action: 'cadrage_fini', resume: 'Plan' } as never)
  expect(String(ran.result)).toMatch(/Pilote indisponible|pilote|Pilote/)
})

// ---- 5. rechargement ----------------------------------------------------------------------------------

test('session.start rejoué : une seule minuterie de rafraîchissement', async ($, on) => {
  const world = newWorld()
  const { clock } = engine(on, world)
  await start($)
  await start($)
  await clock.advance(10) // laisse finir les rafraîchissements du démarrage
  world.listCalls = 0
  await clock.advance(2000)
  expect(world.listCalls).toBe(1)
})

test('session.start rejoué : un atome survivant non vide n’est pas écrasé, un relais « writing » orphelin repasse à idle', async ($, on) => {
  const kept = { id: 'd1', kind: 'approval', status: 'approved', at: 1 } as unknown as Req
  const { data } = engine(on, newWorld(), { decisions: [{ ...kept, id: 'ancien' }] })
  const spy = stateSpy(on, { decisions: [[kept], 1], relay: [{ status: 'writing', file: 'RELAIS-x.md' } satisfies Relay, 2] })
  await start($)
  expect(spy.last<Req[]>('decisions')?.map(r => r.id)).toEqual(['d1'])
  expect(spy.last<Relay>('relay')).toEqual({ status: 'idle', file: 'RELAIS-x.md' })
  expect(data.decisions).toEqual([{ ...kept, id: 'ancien' }]) // le stockage n'est pas touché au démarrage
})

test('relais : seul le tour de passation (le premier lancé après la demande) déclenche la suite', async ($, on) => {
  const world = newWorld()
  const { clock } = engine(on, world)
  const spy = stateSpy(on)
  world.hasRelayFile = true
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'relais' })
  await $.turn.start({ text: 'passation', turnId: 'relay-turn' })
  await $.turn.complete({ answer: 'x', durationMs: 1, isAborted: false, turnId: 'autre-tour', reason: 'answer' })
  await clock.advance(5000)
  expect(spy.last<Relay>('relay')?.status).toBe('writing') // pas fini : ce n'était pas le tour de passation
  await $.turn.complete({ answer: 'fichier écrit', durationMs: 1, isAborted: false, turnId: 'relay-turn', reason: 'answer' })
  await clock.advance(5000)
  expect(spy.last<Relay>('relay')?.status).toBe('idle')
  await ui.unmount()
})

// ---- 6. performance -----------------------------------------------------------------------------------

test('mapStatus : un agent « idle » n’est plus actif (ni « en attente ») ; une demande en attente l’emporte', () => {
  expect(mapStatus('idle', false)).toBe('done')
  expect(mapStatus('idle', true)).toBe('waiting')
  expect(mapStatus('waiting', false)).toBe('waiting')
  expect(mapStatus('running', false)).toBe('running')
})

test('au repos, les atomes de la jauge et des agents ne sont pas réécrits (valeur inchangée entre deux ticks)', async ($, on) => {
  const world = newWorld()
  const { clock } = engine(on, world)
  const spy = stateSpy(on)
  await start($)
  await clock.advance(2000)
  const before = [spy.count('recs'), spy.count('limits'), spy.count('cost'), spy.count('ctx')]
  await clock.advance(6000)
  expect([spy.count('recs'), spy.count('limits'), spy.count('cost'), spy.count('ctx')]).toEqual(before)
})

// ---- 7. alertes de quota --------------------------------------------------------------------------------

const LIMIT = (resetsAt: string, pct = 85) => [{ kind: 'five_hour', percentUsed: pct, resetsAt }]
const quotaToasts = (w: World) => w.toasts.filter(t => /Usage/.test(t))

test('alerte de quota : resetsAt qui varie de quelques ms dans la même minute → une seule alerte', async ($, on) => {
  const world = newWorld({ rateLimits: LIMIT('2026-12-05T10:00:00.123Z') })
  const { clock } = engine(on, world)
  await start($)
  await clock.advance(2000)
  world.rateLimits = LIMIT('2026-12-05T10:00:00.456Z')
  await clock.advance(2000)
  await clock.advance(2000)
  expect(quotaToasts(world)).toHaveLength(1)
  expect(alertKey('five_hour', 80, 1_000)).toBe(alertKey('five_hour', 80, 1_999))
})

test('alerte de quota : déjà signalée par une autre session dans le stockage → pas de doublon', async ($, on) => {
  const resetsAt = '2026-12-05T10:00:00.000Z'
  const world = newWorld()
  const { clock, data } = engine(on, world, {})
  await start($) // cette session ne connaît pas encore l'alerte...
  data.alerted = [alertKey('five_hour', 80, Date.parse(resetsAt))] // ... une autre l'écrit avant le prochain relevé
  world.rateLimits = LIMIT(resetsAt)
  await clock.advance(2000)
  expect(quotaToasts(world)).toHaveLength(0)
})

// ---- 8. règle docs/etat-projet.md -------------------------------------------------------------------------

const hasRule = async ($: Dollar, model: string, traits: string[] = []) =>
  (await $.prompt.compose({ model, promptModel: model, traits, outputStyle: null, surfaces: [], tools: [] } as never)).sections.some(s => s.id === 'orchestre:etat-projet')

test('prompt.compose : la règle est donnée à la session principale, pas aux sous-agents (autre modèle)', async ($, on) => {
  engine(on, newWorld())
  await start($)
  expect(await hasRule($, 'claude-opus-5-5')).toBe(true)
  expect(await hasRule($, 'claude-sonnet-5-5')).toBe(false)
  expect(await hasRule($, 'claude-opus-5-5', ['teammate'])).toBe(false)
})

test('prompt.compose : l’option projectStateRule=false coupe la règle', { options: { projectStateRule: false } }, async ($, on) => {
  engine(on, newWorld())
  await start($)
  expect(await hasRule($, 'claude-opus-5-5')).toBe(false)
})

test('sameModel / isBlank', () => {
  expect(sameModel('opus', 'claude-opus-5-5')).toBe(true)
  expect(sameModel('claude-sonnet-5-5', 'claude-opus-5-5')).toBe(false)
  expect(isBlank([])).toBe(true)
  expect(isBlank({ a: 1 }, { a: 1 })).toBe(true)
  expect(isBlank({ a: 2 }, { a: 1 })).toBe(false)
})

// ---- 9. organisation : niveaux relus, chantier lancé ----------------------------------------------------------

test('niveaux : une modification faite par une autre session est relue sans redémarrer', async ($, on) => {
  const world = newWorld()
  const { clock, data } = engine(on, world)
  const seen = world.spawnModels
  const spawn = { prompt: 'Chantier : API', description: 'd', subagentType: 'general-purpose', fork: false, background: true } as never
  await start($)
  await $.agent.spawn(spawn)
  data.levels = { ...LEVELS_DEFAULT, n1: 'opus' } satisfies Levels // une autre session change le modèle du niveau 1
  await clock.advance(10_000)
  await $.agent.spawn(spawn)
  expect(seen).toEqual(['sonnet', 'opus'])
})

const CHANTIER: Chantier = { id: 'c:1', title: 'Export CSV', plan: 'Exporter', status: 'planifie', at: NOW }
const PANE = { plugin: 'orchestre', component: 'Pane', requestId: 'orchestre', props: { title: 'Orchestre', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const

test('lancer un chantier : retiré du tableau après le lancement réussi', async ($, on) => {
  const world = newWorld()
  const { clock, data } = engine(on, world, { chantiers: [CHANTIER] })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `ch-go-${CHANTIER.id}` })
  await clock.advance(1000)
  expect((data.chantiers as Chantier[]).some(c => c.id === CHANTIER.id)).toBe(false)
  expect(world.submits.some(t => t.includes('Export CSV'))).toBe(true)
  await ui.unmount()
})

test('lancer un chantier : si le lancement échoue, le chantier reste dans le tableau', async ($, on) => {
  const world = newWorld()
  const { data } = engine(on, world, { chantiers: [CHANTIER] })
  stateSpy(on, {}, ['pilote']) // le pilote ne peut pas s'activer : le lancement échoue
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `ch-go-${CHANTIER.id}` })
  expect((data.chantiers as Chantier[]).some(c => c.id === CHANTIER.id)).toBe(true)
  expect(world.toasts.some(t => /Lancement impossible/.test(t))).toBe(true)
  await ui.unmount()
})
