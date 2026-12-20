import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { Rec } from '../types'
import { buildTree, ctxPercent, dots, gaugeColor, isSensitive, parseEtat, parsePatterns, ruleKey } from './lib'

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

const agent = (id: string, over: Record<string, unknown>) => ({
  id,
  description: `agent ${id}`,
  type: 'general-purpose',
  status: 'running',
  taskStatus: 'running',
  label: '',
  startTime: 1000,
  cwd: '/',
  tokenCount: 0,
  tokenSamples: [],
  kind: 'local_agent',
  hasRow: true,
  ...over,
})

const SONNET = agent('a1', { name: 'chantier-api', model: 'claude-sonnet-5-5', tokenCount: 140000, contextWindowSize: 200000, cost: { usd: 0.5 } })
const HAIKU = agent('a2', { name: 'tache-unitaire', parentId: 'a1', model: 'claude-haiku-5-5', tokenCount: 2000, contextWindowSize: 200000, cost: { usd: 0.01 } })

const USAGE = {
  startedAt: 0,
  context: { tokens: 109000, window: 1_000_000, percent: 11 },
  rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: new Date(3_600_000).toISOString() }],
  cost: { usd: 1.5 },
}

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

/** Ce que le moteur répond sous le mod ; `agents` est relu à chaque rafraîchissement. */
const engine = (on: On, agents: () => unknown[], store: Record<string, unknown> = {}) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  mock.store(on, store)
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never })) // interface en français pour ces tests
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('command.register', () => ({ value: { command: 'orchestre' } }))
  on('agent.list', () => ({ value: agents() as never }))
  on('session.usage', () => ({ value: USAGE as never }))
  on('audio.play', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n## [2026-11-28] [agent-api] [terminé]\nfait' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // Le fond répond « vide » à tout, sauf à AskUserQuestion : c'est `answerAsk` qui y répond (ou personne).
  on('tool.call', (_, e, next) => (e.tool === 'AskUserQuestion' ? next(e) : { result: {} }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  return clock
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

test('calcule le % de contexte et la couleur de la jauge', () => {
  expect(ctxPercent(140000, 200000)).toBe(70)
  expect(ctxPercent(1, 0)).toBe(0)
  expect(ctxPercent(180000, 200000)).toBe(90)
  expect(gaugeColor(70)).toBe('#2BD6D9')
  expect(gaugeColor(70.1)).toBe('#FFC229')
  expect(gaugeColor(90.1)).toBe('#E5484D')
})

test("l'arbre a trois niveaux et additionne les branches", () => {
  const rec = (id: string, parentId: string | undefined, tokens: number, usd: number): Rec => ({
    id, session: 's', parentId, name: id, type: 't', family: 'autre', task: '', status: 'running',
    startTime: 1, tokens, usd, ctxPct: 0,
  })
  const root = buildTree([rec('sonnet', undefined, 100, 1), rec('haiku', 'sonnet', 10, 0.1), rec('orphan', 'ghost', 5, 0)])
  const sonnet = root.children.find(n => n.id === 'sonnet')
  expect(root.children.map(n => n.id).sort()).toEqual(['orphan', 'sonnet'])
  expect(sonnet?.children[0]?.id).toBe('haiku')
  expect(sonnet?.tokens).toBe(110)
  expect(root.tokens).toBe(115)
})

test('les motifs sensibles retiennent git push et laissent passer ls', () => {
  const p = parsePatterns('git\\s+push;rm\\s+-[rf]+;(')
  expect(p).toHaveLength(2) // le motif invalide est ignoré
  expect(isSensitive('Bash', { command: 'git push origin main' }, p)).toBe(true)
  expect(isSensitive('Bash', { command: 'ls -la' }, p)).toBe(false)
  expect(parseEtat('# T\n## [2026-01-01] [a] [terminé]\nl1').entries[0]?.agent).toBe('a')
})

test("le panneau montre l'arbre Sonnet → Haiku et le % de contexte, sur chaque surface", async ($, on) => {
  const clock = engine(on, () => [SONNET, HAIKU])
  await start($)
  await clock.advance(2000) // un tick relève les agents
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'tab-agents' }) // le volet s'ouvre sur « Chantiers »
    const gauge = await ui.find({ text: /contexte/ })
    expect(gauge?.text).toContain('70')
    await ui.press({ key: 'tab-tree' })
    expect((await ui.find({ type: 'Text', text: /Sonnet · chantier-api/ }))?.text).toContain('Sonnet')
    expect((await ui.find({ type: 'Text', text: /Haiku · tache-unitaire/ }))?.text).toContain('Haiku')
    await ui.press({ key: 'tab-agents' })
    await ui.unmount()
  }
})

// ---- validations par la question native (`$.ui.ask`) --------------------------------

const PUSH = { tool: 'Bash', command: 'git push origin main' } as const

/**
 * Répond à `ui.ask` à la place de l'utilisateur. `$.ui.ask` est un appel de l'outil AskUserQuestion que
 * les crochets `tool.call` entendent : le fond de test y répond par `{ result: { questions, answers } }`
 * (réponse : question -> libellé choisi, ou texte libre). Renvoie le journal des questions posées.
 */
const answerAsk = (on: On, reply: (question: string, options: readonly string[]) => string | Promise<string>) => {
  const asked: { question: string; options: readonly string[]; header?: string }[] = []
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const q = e.questions[0]!
    const options = q.options.map(o => o.label)
    asked.push({ question: q.question, options, header: q.header })
    const label = await reply(q.question, options)
    return { result: { questions: e.questions, answers: { [q.question]: label } } as never }
  })
  return asked
}

test('Approuver laisse passer un git push retenu, avec les 4 choix de la question native', async ($, on) => {
  engine(on, () => [])
  const asked = answerAsk(on, () => 'Approuver')
  await start($)
  expect((await $.tool.call(PUSH)).deny).toBeUndefined()
  expect(asked).toHaveLength(1)
  expect(asked[0]?.options).toEqual(['Approuver', 'Approuver pour la session', 'Refuser', 'Trop risqué'])
  expect(asked[0]?.header).toBe('Validation')
  expect(asked[0]?.question).toContain('git push origin main')
})

test('Refuser bloque l’appel', async ($, on) => {
  engine(on, () => [])
  answerAsk(on, () => 'Refuser')
  await start($)
  expect((await $.tool.call(PUSH)).deny).toContain("Refusé par l'utilisateur")
})

test('« Trop risqué » renvoie le motif du préréglage à l’agent', async ($, on) => {
  engine(on, () => [])
  answerAsk(on, () => 'Trop risqué')
  await start($)
  expect((await $.tool.call(PUSH)).deny).toContain('propose une alternative plus sûre')
})

test('un texte libre (champ « Autre ») est renvoyé à l’agent comme motif', async ($, on) => {
  engine(on, () => [])
  answerAsk(on, () => 'pas avant la revue')
  await start($)
  expect((await $.tool.call(PUSH)).deny).toContain('pas avant la revue')
})

test('« Approuver pour la session » : le même type d’appel repasse sans nouvelle question', async ($, on) => {
  engine(on, () => [])
  const asked = answerAsk(on, () => 'Approuver pour la session')
  await start($)
  expect((await $.tool.call(PUSH)).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Bash', command: 'git push origin dev' })).deny).toBeUndefined()
  expect(asked).toHaveLength(1)
})

test('une question rejetée (dialogue fermé) refuse l’appel', async ($, on) => {
  engine(on, () => [])
  on('tool.call', { tool: 'AskUserQuestion' }, () => {
    throw new Error('dialogue fermé')
  })
  await start($)
  expect((await $.tool.call(PUSH)).deny).toContain('Question fermée sans réponse')
})

test('la demande en attente est en lecture seule dans le panneau, puis passe dans l’historique', async ($, on) => {
  engine(on, () => [])
  let release: (v: string) => void = () => undefined
  answerAsk(on, () => new Promise<string>(resolve => (release = resolve)))
  await start($)
  const call = $.tool.call(PUSH)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-queue' })
  expect((await ui.find({ type: 'Text', text: /Répondez dans la question/ }))?.text).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /Approuver|Refuser/ })).toBeUndefined()
  expect(await ui.find({ type: 'Input' })).toBeUndefined()
  release('Approuver')
  expect((await call).deny).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Répondez dans la question/ })).toBeUndefined()
  await ui.unmount()
})

test('l’attente ne dépend plus d’une promesse interne : 15 s sans réponse ne refusent pas l’appel', async ($, on) => {
  const clock = engine(on, () => [])
  let release: (v: string) => void = () => undefined
  answerAsk(on, () => new Promise<string>(resolve => (release = resolve)))
  await start($)
  let outcome: { deny?: string } | undefined
  const call = $.tool.call(PUSH).then(r => (outcome = r))
  await clock.advance(15_000) // bien au-delà des 10 s du budget d'un crochet
  expect(outcome).toBeUndefined() // l'appel attend toujours la question, rien n'a refusé
  release('Approuver')
  await call
  expect(outcome?.deny).toBeUndefined()
})

test('AskUserQuestion n’est plus interceptée : elle atteint le dialogue natif, sans entrer dans la file', async ($, on) => {
  engine(on, () => [])
  const asked = answerAsk(on, () => 'A')
  await start($)
  const choice = (label: string) => ({ label, description: '' })
  const input = {
    tool: 'AskUserQuestion',
    questions: [{ question: 'Lequel ?', header: 'Choix', options: [choice('A'), choice('B')], multiSelect: false }],
  }
  const ran = await $.tool.call(input as never)
  expect(ran.deny).toBeUndefined()
  expect(asked).toHaveLength(1) // la question est arrivée telle quelle au dialogue natif (ici simulé)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-queue' })
  expect((await ui.find({ type: 'Text', text: /Rien en attente/ }))?.text).toBeDefined()
  await ui.unmount()
})

test('un agent terminé survit à un rechargement, avec sa session', async ($, on) => {
  let agents: unknown[] = [{ ...SONNET, status: 'completed', taskStatus: 'completed' }]
  const clock = engine(on, () => agents)
  await start($)
  await clock.advance(2000) // un tick : l'agent terminé est relevé et stocké
  agents = [] // le moteur l'a oublié
  await start($) // rechargement : le module repart, le stockage reste
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-agents' })
  expect((await ui.find({ type: 'Text', text: /chantier-api/ }))?.text).toContain('chantier-api')
  expect((await ui.find({ type: 'Text', text: /session abcdef12/ }))?.text).toContain('abcdef12')
  await ui.unmount()
})

const BAND = { plugin: 'orchestre', component: 'AbovePrompt', requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

test('les jauges sont des points et la règle de session vise les deux premiers mots', () => {
  expect(dots(37)).toBe('●●●●○○○○○○')
  expect(dots(0)).toBe('○○○○○○○○○○')
  expect(dots(120)).toBe('●●●●●●●●●●')
  expect(ruleKey('Bash', { command: 'git push origin main' })).toBe('Bash:git push')
  expect(ruleKey('Write', { file_path: '/x' })).toBe('Write')
})

test('pendant une question, le bandeau ne dessine aucune carte de validation', async ($, on) => {
  engine(on, () => [])
  answerAsk(on, () => new Promise<string>(() => undefined)) // jamais de réponse
  await start($)
  void $.tool.call(PUSH)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Button', text: /Approuver/ })).toBeUndefined()
    expect(await ui.find({ key: 'jauge' })).toBeUndefined()
    await ui.unmount()
  }
})

test("une demande « pending » sans appel en cours disparaît au tick suivant", async ($, on) => {
  const clock = engine(on, () => [])
  const orphan = {
    id: 'orphelin', kind: 'approval', tool: 'Bash', agent: 'session principale', summary: 'git push origin old',
    at: 1, status: 'pending', session: 'abcdef12',
  }
  // La file « survit » au rechargement : on l'amorce dans l'état, sans question en cours (`asking`) correspondante.
  let queue: unknown = { shape: 'orchestre-1', value: [orphan] }
  let version = 1
  on('state.get', (_, e, next) =>
    e.plugin === 'orchestre' && e.key === 'queue' ? { value: { value: queue as never, version } } : next(e))
  on('state.set', (_, e, next) => {
    if (e.plugin !== 'orchestre' || e.key !== 'queue') return next(e)
    queue = e.value
    version += 1
    return { value: { isSet: true as const, version } }
  })
  await start($)
  await clock.advance(2000) // un tick de rafraîchissement
  const left = (queue as { value: { id: string }[] }).value
  expect(left.map(r => r.id)).not.toContain('orphelin')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /Approuver/ })).toBeUndefined()
  await ui.unmount()
})

test("un agent d'une session précédente revient depuis le stockage", async ($, on) => {
  const old: Rec = {
    id: 'zz:a9', session: 'zz', name: 'ancien-agent', type: 't', family: 'haiku', task: 'vieille tâche',
    status: 'done', startTime: 1, endTime: 1_999_000, tokens: 5, usd: 0, ctxPct: 3,
  }
  engine(on, () => [], { recs: [old] })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'tab-agents' })
  expect((await ui.find({ type: 'Text', text: /ancien-agent/ }))?.text).toContain('ancien-agent')
  await ui.unmount()
})
