/**
 * Tests de cas limites du bandeau (AbovePrompt) : état vide, plus de 4 agents, mélange en cours / finis,
 * viewport étroit ou très large, titres longs ou à caractères XML, ancien état `deck` sans `isDoneOpen`.
 * Mêmes décors que deck.test.tsx (horloge et stockage simulés, bande montée par `$.ui.mount`).
 * Les tours « en cours » portent la session `abcdef12` (celle du moteur simulé), sinon ils deviennent « failed ».
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { TurnRow } from '../types'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const SURFACES = ['terminal', 'desktop'] as const
const SESSION = 'abcdef12'
const BAR_MIN = 160
const BAR_MAX = 900
const NOW = 2_000_000

const BAND = {
  plugin: 'orchestre',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const agent = (over: Record<string, unknown>) => ({
  id: 'a1',
  description: 'agent a1',
  type: 'general-purpose',
  status: 'running',
  taskStatus: 'running',
  label: 'Read',
  startTime: 1000,
  cwd: '/',
  tokenCount: 1000,
  tokenSamples: [],
  kind: 'local_agent',
  hasRow: true,
  model: 'claude-sonnet-5-5',
  contextWindowSize: 200000,
  cost: { usd: 0.1 },
  ...over,
})

const running = (n: number, over: Record<string, unknown> = {}) =>
  agent({ id: `a${n}`, name: `agent-${n}`, startTime: 1000 + n, ...over })
const finished = (n: number, over: Record<string, unknown> = {}) =>
  running(n, { status: 'completed', taskStatus: 'completed', label: '', ...over })

const row = (over: Partial<TurnRow>): TurnRow => ({
  id: 'zz000000:d1',
  title: 'tache',
  sub: 'general-purpose',
  status: 'done',
  start: 1,
  end: NOW - 1000,
  session: 'zz000000',
  ...over,
})
const LIVE = row({ id: `${SESSION}:r1`, title: 'tache-en-cours', status: 'running', end: undefined, session: SESSION })
const DONE = row({})

/** Moteur simulé minimal ; `world.agents` est relu à chaque tick. */
const engine = (on: On, world: { agents: unknown[] }, store: Record<string, unknown> = {}) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, store)
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never })) // interface en français pour ces tests
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: `${SESSION}3456` }))
  on('session.root', () => ({ value: '/repo' }))
  on('command.register', () => ({ value: { command: 'orchestre' } }))
  on('agent.list', () => ({ value: world.agents as never }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 1, window: 1_000_000, percent: 1 }, rateLimits: [], cost: { usd: 0 } } as never,
  }))
  on('session.messages', () => ({ value: [] as never }))
  on('audio.play', () => ({ value: undefined }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('fs.exists', () => ({ value: false }))
  on('tool.call', () => ({ result: {} }))
  return { clock }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

/** Un premier tick relève les agents « en cours », le second voit ceux qui ont fini. */
const tick = async (clock: ReturnType<typeof engine>['clock']) => {
  await clock.advance(2000)
}

const mountBand = ($: Dollar, surface: (typeof SURFACES)[number], columns?: number) =>
  $.ui.mount({ ...BAND, surface, ...(columns ? { viewport: { columns, rows: 40 } } : {}) })

const svgSources = async (ui: Awaited<ReturnType<typeof mountBand>>): Promise<string[]> =>
  (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source ?? ''))

const widthOf = (source: string) => Number(/^<svg[^>]* width="(\d+)"/.exec(source)?.[1])

// ---- état vide ---------------------------------------------------------------------

test('état vide : la bande se dessine sans erreur et sans groupe « Sessions terminées »', async ($, on) => {
  const { clock } = engine(on, { agents: [] })
  await start($)
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect(await ui.find({ key: 'done-nest' })).toBeUndefined()
    expect(await ui.find({ key: 'row-agents' })).toBeUndefined()
    expect(await ui.find({ key: 'tools' })).toBeDefined()
    await ui.unmount()
  }
})

// ---- plus de 4 agents -----------------------------------------------------------------

test('plus de 4 agents : 4 lignes d’agent et « + N autres agents »', async ($, on) => {
  const world = { agents: [1, 2, 3, 4, 5, 6].map(n => running(n)) }
  const { clock } = engine(on, world)
  await start($)
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    const lines = (await ui.findAll({ type: 'Box' })).filter(b => /^row-abcdef12:a\d$/.test(b.key ?? ''))
    expect(lines).toHaveLength(4)
    expect(await ui.find({ type: 'Text', text: '+ 2 autres agents' })).toBeDefined()
    await ui.unmount()
  }
})

test('exactement 4 agents : pas de ligne « autres agents »', async ($, on) => {
  const world = { agents: [1, 2, 3, 4].map(n => running(n)) }
  const { clock } = engine(on, world)
  await start($)
  await tick(clock)
  const ui = await mountBand($, 'terminal')
  expect(await ui.find({ key: 'agents-more' })).toBeUndefined()
  await ui.unmount()
})

// ---- mélange en cours / finis ------------------------------------------------------------

test('agents en cours + finis : le groupe Agents reste hors du groupe terminées', async ($, on) => {
  const world = { agents: [running(1), running(2), finished(3)] }
  const { clock } = engine(on, world)
  await start($)
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect(await ui.find({ key: 'row-agents' })).toBeDefined()
    expect(await ui.find({ key: 'done-nest' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '0%' })).toBeUndefined()
    await ui.unmount()
  }
})

test('tous les agents finis : le groupe Agents passe dans « Sessions terminées »', async ($, on) => {
  const world = { agents: [running(1), running(2)] as unknown[] }
  const { clock } = engine(on, world)
  await start($)
  await tick(clock)
  world.agents = [finished(1), finished(2)]
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect(await ui.find({ key: 'done-nest' })).toBeDefined()
    expect(await ui.find({ key: 'row-agents' })).toBeUndefined() // replié par défaut
    await ui.press({ key: 'done-nest' })
    expect(await ui.find({ key: 'row-agents' })).toBeDefined()
    await ui.press({ key: 'done-nest' }) // état partagé : on referme pour la surface suivante
    await ui.unmount()
  }
})

// ---- viewport étroit / très large -------------------------------------------------------------

test('viewport étroit (40) et très large (300) : pas d’erreur, largeur SVG bornée à 160..900', async ($, on) => {
  const world = { agents: [running(1)] }
  const { clock } = engine(on, world, { turns: [LIVE, DONE] })
  await start($)
  await tick(clock)
  for (const columns of [40, 300]) {
    for (const surface of SURFACES) {
      const ui = await mountBand($, surface, columns)
      expect(await ui.find({ key: 'tools' })).toBeDefined()
      // Les séparateurs (une ligne de 1 px, hauteur 17) suivent la largeur de la carte : hors de cette borne.
      const sources = (await svgSources(ui)).filter(s => !s.includes(' height="17"'))
      if (surface === 'terminal') expect(sources).toHaveLength(0)
      else {
        expect(sources.length).toBeGreaterThan(0)
        for (const s of sources) {
          expect(widthOf(s)).toBeGreaterThanOrEqual(BAR_MIN)
          expect(widthOf(s)).toBeLessThanOrEqual(BAR_MAX)
        }
        const w = widthOf(sources[0] ?? '')
        expect(w).toBe(columns === 40 ? BAR_MIN : BAR_MAX)
      }
      await ui.unmount()
    }
  }
})

test('viewport minuscule (1 colonne) : pas d’erreur', async ($, on) => {
  const { clock } = engine(on, { agents: [running(1)] }, { turns: [LIVE] })
  await start($)
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface, 1)
    expect(await ui.find({ key: 'tools' })).toBeDefined()
    await ui.unmount()
  }
})

// ---- titres longs / caractères XML ----------------------------------------------------------------

test('titres très longs ou avec < > & : pas d’erreur, SVG échappé', async ($, on) => {
  const nasty = '<b>&"x"'
  const longTitle = `${nasty}${'z'.repeat(500)}`
  const world = { agents: [running(1, { name: `<i>&${'y'.repeat(300)}` }), running(2, { name: nasty })] }
  const { clock } = engine(on, world, { turns: [row({ ...LIVE, title: longTitle })] })
  await start($)
  await tick(clock)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect(await ui.find({ key: 'tools' })).toBeDefined()
    if (surface === 'desktop') {
      const all = (await svgSources(ui)).join('\n')
      expect(all).toContain('&lt;b&gt;&amp;')
      expect(all).toContain('&lt;i&gt;&amp;')
      expect(all).not.toContain('<b>')
      expect(all).not.toContain('<i>')
      expect(all).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/)
      // le nom affiché est coupé (seule l'infobulle <title> garde le nom complet)
      expect(all).not.toMatch(/<tspan[^>]*>[^<]{250}/)
      expect(all).toContain('…')
    }
    await ui.unmount()
  }
})

// ---- ancien état `deck` sans isDoneOpen ---------------------------------------------------------------

test('ancien état deck sans isDoneOpen : groupe fermé par défaut, la bascule marche', async ($, on) => {
  const old = { isGearOpen: false, isCapFolded: false, dismissed: [] }
  engine(on, { agents: [] }, { turns: [DONE], deck: old })
  await start($)
  for (const surface of SURFACES) {
    const ui = await mountBand($, surface)
    expect((await ui.find({ key: 'done-nest' }))?.text).toContain('▸ Sessions terminées')
    expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
    await ui.press({ key: 'done-nest' })
    expect((await ui.find({ key: 'done-nest' }))?.text).toContain('▾ Sessions terminées')
    expect(await ui.find({ key: `row-${DONE.id}` })).toBeDefined()
    await ui.press({ key: 'done-nest' })
    expect((await ui.find({ key: 'done-nest' }))?.text).toContain('▸ Sessions terminées')
    expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
    await ui.unmount()
  }
})
