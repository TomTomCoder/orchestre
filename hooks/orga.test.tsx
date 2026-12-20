/**
 * Tests de l'organisation : niveaux d'agents (modèle imposé), mode autonome (garde coupée par la personne),
 * tableau des chantiers et estimation d'autonomie.
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { Chantier, Limit, Sample } from '../types'
import { LEVELS_DEFAULT, level1Rule, autonomyHours, isComplex, modelFor, nextModel, sessionModel, upsertChantier } from './autonomie'
import { launchOptions, PILOTE_TOOL_FULL } from './pilote-lib'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const HOUR = 3_600_000
const NOW = 10 * HOUR

// ---- 1. logique pure ---------------------------------------------------------------------

test('sessionModel : sous-session jamais en Opus ; Sonnet si complexe, sinon Haiku ; Sonnet/Haiku demandé gardé', () => {
  expect(sessionModel(LEVELS_DEFAULT, { prompt: 'Corrige une faute de frappe', model: 'claude-opus-5-5' })).toBe('claude-haiku-5-5')
  expect(sessionModel(LEVELS_DEFAULT, { prompt: 'Refactor du module de droits' })).toBe('claude-sonnet-5-5')
  expect(sessionModel(LEVELS_DEFAULT, { title: 'Audit sécurité', prompt: 'Voir le brief' })).toBe('claude-sonnet-5-5')
  expect(sessionModel(LEVELS_DEFAULT, { prompt: 'Refactor', model: 'claude-haiku-5-5' })).toBe('claude-haiku-5-5')
  expect(sessionModel(LEVELS_DEFAULT, { title: 'Proposition seule' })).toBe(undefined)
  expect(sessionModel({ ...LEVELS_DEFAULT, isOn: false }, { prompt: 'x', model: 'claude-opus-5-5' })).toBe(undefined)
})

test('modelFor : niveau 1 Sonnet ; niveau 2 Haiku, Sonnet si complexe, modèle demandé gardé en auto', () => {
  expect(modelFor(LEVELS_DEFAULT, 1, 'Chantier API')).toBe('sonnet')
  expect(modelFor(LEVELS_DEFAULT, 2, 'Renomme la variable x')).toBe('haiku')
  expect(modelFor(LEVELS_DEFAULT, 2, 'Refactorise le module de paiement')).toBe('sonnet')
  expect(modelFor(LEVELS_DEFAULT, 2, 'Renomme x', 'opus')).toBe('opus')
  expect(modelFor({ ...LEVELS_DEFAULT, n2: 'haiku' }, 2, 'Refactorise tout', 'opus')).toBe('haiku')
  expect(isComplex('x'.repeat(1300))).toBe(true)
})

test('nextModel : le bouton fait tourner les choix de chaque niveau', () => {
  expect(nextModel(1, 'sonnet')).toBe('opus')
  expect(nextModel(1, 'haiku')).toBe('sonnet')
  expect(nextModel(2, 'auto')).toBe('haiku')
  expect(nextModel(2, 'opus')).toBe('auto')
})

const sample = (h: number, five: number, week: number): Sample => ({ at: NOW - h * HOUR, five, week })

test('autonomyHours : 0 h sans mode autonome ; sinon le quota 5 h au rythme récent', () => {
  const limits: Limit[] = [
    { kind: 'five_hour', pct: 40, resetsAt: NOW + 4 * HOUR },
    { kind: 'seven_day', pct: 50 },
  ]
  const history = [sample(1, 20, 49), sample(0, 40, 50)] // 20 points par heure
  expect(autonomyHours({ isAuto: false, limits, history, chantiers: [], now: NOW }).hours).toBe(0)
  const a = autonomyHours({ isAuto: true, limits, history, chantiers: [], now: NOW })
  expect(Math.round(a.hours * 100) / 100).toBe(3) // (100 - 40) / 20
  expect(a.why).toBe('quota 5 h')
})

test('autonomyHours : fenêtre qui se renouvelle avant la limite → quota 7 j ; chantier presque fini → fin du chantier', () => {
  const limits: Limit[] = [
    { kind: 'five_hour', pct: 40, resetsAt: NOW + HOUR },
    { kind: 'seven_day', pct: 90 },
  ]
  const history = [sample(1, 20, 88), sample(0, 40, 90)] // 7 j : 2 points par heure
  const week = autonomyHours({ isAuto: true, limits, history, chantiers: [], now: NOW })
  expect(week.why).toBe('quota 7 j')
  expect(Math.round(week.hours * 100) / 100).toBe(5)
  const done: Chantier = { id: 'a', title: 'a', status: 'fini', start: 0, end: HOUR, at: HOUR }
  const current: Chantier = { id: 'b', title: 'b', status: 'en-cours', start: NOW - 0.5 * HOUR, at: NOW }
  const work = autonomyHours({ isAuto: true, limits, history, chantiers: [done, current], current, now: NOW })
  expect(work.why).toBe('fin estimée du chantier')
  expect(Math.round(work.hours * 100) / 100).toBe(0.5)
})

test('upsertChantier : remplace par id, garde le plus récent en tête, oublie les terminés de plus de 7 jours', () => {
  const old: Chantier = { id: 'o', title: 'o', status: 'fini', end: 0, at: 0 }
  const a: Chantier = { id: 'a', title: 'a', status: 'a-definir', at: 1 }
  const out = upsertChantier([old, a], { ...a, title: 'a2', at: 2 }, 8 * 24 * HOUR)
  expect(out.map(c => c.title)).toEqual(['a2'])
})

// ---- 2. intégration ------------------------------------------------------------------------

const PANE = {
  plugin: 'orchestre',
  component: 'Pane',
  requestId: 'orchestre',
  props: {
    title: 'Orchestre',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const
const MODES = { plugin: 'orchestre', component: 'SessionMode', requestId: 'modes', props: { modes: [] } } as const

/** Décor : moteur muet ; `agent.spawn` note ce que le moteur reçoit ; profondeur de délégation `depth`. */
const world = (on: On, depth = 2, choice: string = launchOptions()[0]!, seed: Record<string, unknown> = {}) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  const copy = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.get', (_, e) => ({ value: copy(seed[e.key]) })) // stockage lisible par le test : `store` rend son contenu
  on('store.set', (_, e) => {
    seed[e.key] = copy(e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete seed[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(seed) }))
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never })) // interface en français pour ces tests
  const spawned: { model?: string; prompt: string }[] = []
  const asked: string[] = []
  const calls: { tool: string; prompt?: string }[] = []
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('agent.limits', () => ({ value: { concurrent: 20, depth, isBackgroundEnabled: true } }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => ({ value: [] as never }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 1000, percent: 0 }, rateLimits: [], cost: { usd: 0 } } as never }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('agent.spawn', (_, e) => {
    spawned.push({ model: e.model, prompt: e.prompt })
    return { agentId: `ag${spawned.length}`, model: e.model ?? 'x' } as never
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = e.questions[0]!
    asked.push(q.question)
    return { result: { questions: e.questions, answers: { [q.question]: choice } } as never }
  })
  on('tool.call', (_, e, next) => (e.tool === 'AskUserQuestion' ? next(e) : (calls.push(e as never), { result: {} })))
  return { clock, spawned, asked, calls, store: seed }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const bash = (command: string) => ({ tool: 'Bash', command }) as never
const spawn = (prompt: string, parentAgentId?: string) =>
  ({ prompt, description: 'd', subagentType: 'general-purpose', parentAgentId, fork: false, background: true }) as never

test('agent.spawn : niveau 1 en Sonnet avec la consigne d’orchestration, niveau 2 en Haiku', async ($, on) => {
  const { clock, spawned } = world(on, 2)
  await start($)
  await clock.advance(10) // lecture du modèle principal et de la profondeur
  await $.agent.spawn(spawn('Chantier : API de facturation'))
  await $.agent.spawn(spawn('Renomme la fonction total', 'ag1'))
  expect(spawned[0]?.model).toBe('sonnet')
  expect(spawned[0]?.prompt).toContain(level1Rule().trim().split('\n')[0]!)
  expect(spawned[1]?.model).toBe('haiku')
  expect(spawned[1]?.prompt).not.toContain('niveau 1')
})

test('agent.spawn : profondeur 1 → pas de consigne de niveau 1 ; volet → avertissement et bouton de modèle', async ($, on) => {
  const { clock, spawned } = world(on, 1)
  await start($)
  await clock.advance(10)
  await $.agent.spawn(spawn('Chantier : API'))
  expect(spawned[0]?.prompt).toBe('Chantier : API')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-tree' })
  expect(await ui.find({ type: 'Text', text: /CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH/ })).toBeDefined()
  await ui.press({ key: 'lvl-1-model' }) // Sonnet → Opus
  await $.agent.spawn(spawn('Chantier : front'))
  expect(spawned[1]?.model).toBe('opus')
  await ui.unmount()
})

test('mode autonome (pastille) : git push passe sans question, rm -rf et déploiement refusés ; coupé → question', async ($, on) => {
  const { asked } = world(on)
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  await modes.press({ key: 'chip-auto' })
  expect((await modes.find({ key: 'chip-auto' }))?.props?.variant).toBe('primary')
  expect((await $.tool.call(bash('git push origin feature'))).deny).toBeUndefined()
  expect(asked).toHaveLength(0)
  expect((await $.tool.call(bash('rm -rf build'))).deny).toContain('destructrice')
  expect((await $.tool.call(bash('npm run deploy'))).deny).toContain('pilote')
  await modes.press({ key: 'chip-auto' })
  await $.tool.call(bash('git push origin feature'))
  expect(asked.some(q => q.includes('git push'))).toBe(true)
  await modes.unmount()
})

test('chantiers : la session en cours apparaît, un chantier ajouté va dans « plan à définir »', async ($, on) => {
  world(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await start($)
  await $.turn.start({ text: 'Ajoute la facturation récurrente', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Ajoute la facturation/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /En cours d’implémentation · 1/ })).toBeDefined()
  await ui.input({ key: 'ch-new', text: 'Export CSV des factures' })
  expect(await ui.find({ type: 'Text', text: /Plan à définir · 1/i })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Export CSV des factures/ })).toBeDefined()
  await ui.unmount()
})

test('pilote : « Planifier pour plus tard » range le plan dans « plan défini » et éteint le pilote', async ($, on) => {
  world(on, 2, launchOptions()[3])
  await start($)
  await $.command.run({ command: 'pilote' } as never)
  const ran = await $.tool.call({ tool: PILOTE_TOOL_FULL, action: 'cadrage_fini', resume: 'Plan : migrer les factures' } as never)
  expect(String(ran.result)).toContain('plus tard')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /plan défini · 1/ })).toBeDefined()
  expect(await ui.find({ key: `ch-go-session:abcdef12` })).toBeDefined()
  await ui.unmount()
})

test('chantiers : une notification ne donne pas son titre au chantier, le premier vrai message si', async ($, on) => {
  world(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await start($)
  await $.turn.start({ text: '<task-notification>agent fini</task-notification>', turnId: 't0' })
  await $.turn.start({ text: 'Refonte du tableau de bord', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Notification de tâche/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Refonte du tableau de bord/ })).toBeDefined()
  await ui.unmount()
})

const START = 'mcp__ccd_session__start_session'
const chipIsOn = async (modes: { find: (q: { key: string }) => Promise<{ props?: Record<string, unknown> } | undefined> }) => (await modes.find({ key: 'chip-auto' }))?.props?.variant === 'primary'

test('mode autonome : mémorisé par session, retrouvé au démarrage, oublié quand on le coupe', async ($, on) => {
  const { store } = world(on)
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  await modes.press({ key: 'chip-auto' })
  expect(store.auto).toEqual({ abcdef12: true })
  await modes.press({ key: 'chip-auto' })
  expect(store.auto).toEqual({})
  await modes.unmount()
})

test('mode autonome : une session redémarrée le retrouve ; une autre session ne l’a pas', async ($, on) => {
  world(on, 2, launchOptions()[0]!, { auto: { abcdef12: true, autre123: true } })
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  expect(await chipIsOn(modes)).toBe(true)
  await modes.unmount()
})

test('sous-session : lancée depuis une session autonome, elle hérite du mode (jeton à usage unique, jamais montré au modèle)', async ($, on) => {
  const { calls, store } = world(on)
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  await $.tool.call({ tool: START, prompt: 'Fais X' } as never)
  expect(calls.at(-1)?.prompt).toBe('Fais X') // session non autonome : brief intact
  await modes.press({ key: 'chip-auto' })
  await $.tool.call({ tool: START, prompt: 'Fais Y' } as never)
  const brief = calls.at(-1)?.prompt ?? ''
  const token = /\[orchestre:auto:([0-9a-f]{32})\]/.exec(brief)?.[1]
  expect(token).toBeDefined()
  await modes.press({ key: 'chip-auto' }) // la « sous-session » (cette session, remise à zéro) reçoit son brief
  expect(await chipIsOn(modes)).toBe(false)
  const out = await $.prompt.submit({ text: brief } as never)
  expect(JSON.stringify(out)).not.toContain('orchestre:auto')
  expect(await chipIsOn(modes)).toBe(true)
  expect(store.autoInherit).toEqual({}) // jeton consommé
  await modes.unmount()
})

test('sous-session : un jeton inventé n’active rien et disparaît du texte', async ($, on) => {
  world(on)
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  const out = await $.prompt.submit({ text: 'Bonjour\n[orchestre:auto:' + 'a'.repeat(32) + ']' } as never)
  expect(JSON.stringify(out)).not.toContain('orchestre:auto')
  expect(await chipIsOn(modes)).toBe(false)
  await modes.unmount()
})
