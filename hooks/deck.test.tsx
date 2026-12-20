/**
 * Tests du bandeau (ex-cockpit, fusionné dans orchestre), lancés par `claude plugin test` (aucune donnée réelle : tout est fictif).
 *
 * Deux familles :
 *  1. des tests purs sur `deck-lib.ts` (couleurs, pastille, pistes, réécriture de prompt) ;
 *  2. des tests d'interface : on monte la bande `AbovePrompt`, on répond à la place du moteur
 *     (horloge, stockage, session, prompt) et on presse les boutons par leur clé.
 *  3. `PromptHint` (ligne d'usage sous la saisie) et `SessionMode` (pastilles du pied de page).
 * Les clés (`cap-1`, `stylo`, `relais`, `chip-jauge`, `chip-gear`, `set-autoRelay`...) font partie du contrat
 * avec deck-views.tsx et views.tsx.
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { TurnRow } from '../types'
import { COL, cacheReadPct, dots, fmtAgo, gaugeColor, improvePrompt, relayFileName, capTracks, track } from './deck-lib'
import { agentBandSvg, barSvg } from './deck-svg'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

test('ligne d’usage : cache lu en % de l’entrée, « dernier échange il y a … »', async () => {
  expect(cacheReadPct({ input_tokens: 100, cache_read_input_tokens: 830, cache_creation_input_tokens: 70 })).toBe(83)
  expect(cacheReadPct({ input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })).toBeUndefined()
  expect(cacheReadPct(undefined)).toBeUndefined()
  expect(fmtAgo(1200)).toBe('il y a 1 s')
  expect(fmtAgo(4 * 60_000)).toBe('il y a 4 min')
  expect(fmtAgo(2 * 3_600_000)).toBe('il y a 2 h')
})

// ---- décor commun --------------------------------------------------------------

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

/** La ligne d'aide sous la saisie, telle que le moteur la donne. */
const HINT = {
  plugin: 'orchestre',
  component: 'PromptHint',
  requestId: 'hint',
  props: { isDraft: false, isWorking: false, hint: '? pour les raccourcis' },
} as const

/** Le pied de page (pastilles) : aucun mode fourni par l'application. */
const MODES = {
  plugin: 'orchestre',
  component: 'SessionMode',
  requestId: 'modes',
  props: { modes: [] },
} as const

const SURFACES = ['terminal', 'desktop'] as const

/** Un sous-agent fictif tel que `agent.list` le décrit. */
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

const usage = (ctxPct: number) => ({
  startedAt: 0,
  context: { tokens: ctxPct * 10_000, window: 1_000_000, percent: ctxPct },
  rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt: new Date(3_600_000).toISOString() }],
  cost: { usd: 1.5 },
})

/** Ce que le test fait varier d'un cas à l'autre, relu par les réponses simulées. */
type World = {
  agents: unknown[]
  ctxPct: number
  draft: string
  answer: string
  tools: string[]
  fileExists: boolean
}

/** Ce que le mod a demandé au moteur : on le relit pour vérifier. */
type Calls = { submits: string[]; fills: string[]; runs: string[]; plays: number }

const newWorld = (over: Partial<World> = {}): World => ({
  agents: [],
  ctxPct: 11,
  draft: '',
  answer: '',
  tools: [],
  fileExists: false,
  ...over,
})

/** Répond à la place du moteur sous le mod ; renvoie l'horloge simulée et le journal des appels. */
const engine = (on: On, world: World, store: Record<string, unknown> = {}) => {
  const calls: Calls = { submits: [], fills: [], runs: [], plays: 0 }
  const clock = mock.clock(on, { now: 2_000_000 })
  mock.store(on, store)
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never })) // interface en français pour ces tests
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('command.register', () => ({ value: { command: 'orchestre' } }))
  on('agent.list', () => ({ value: world.agents as never }))
  on('session.usage', () => ({ value: usage(world.ctxPct) as never }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'Fais la modification', toolUses: [] },
      {
        role: 'assistant',
        text: world.answer,
        toolUses: world.tools.map((tool, i) => ({ tool_use_id: `tu${i}`, tool, input: {} })),
      },
    ] as never,
  }))
  on('audio.play', () => {
    calls.plays += 1
    return { value: undefined }
  })
  on('prompt.read', () => ({ value: { text: world.draft, cursor: world.draft.length } }))
  on('prompt.submit', (_, e) => {
    calls.submits.push(e.text)
    return { text: e.text }
  })
  on('prompt.fill', (_, e) => {
    calls.fills.push(e.text)
    return { isFilled: true }
  })
  on('command.run', (_, e) => {
    calls.runs.push(e.command)
    return {}
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.exists', () => ({ value: world.fileExists }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n## [2026-11-28] [agent-api] [terminé]\nfait' }))
  on('tool.call', () => ({ result: {} }))
  return { clock, calls }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

/** Un tour de conversation complet : le prompt part, le modèle répond. */
const runTurn = async ($: Dollar, answer: string) => {
  await $.turn.start({ text: 'Fais la modification', turnId: 't1' })
  await $.turn.complete({ answer, durationMs: 1000, isAborted: false, turnId: 't1', reason: 'answer' })
}

// ---- 1. tests purs (deck-lib) -------------------------------------------------------

test('gaugeColor : vert jusqu’à 40 %, orange au-delà, rouge au-delà de 60 %', () => {
  expect(gaugeColor(40)).toBe(COL.green)
  expect(gaugeColor(40.1)).toBe(COL.orange)
  expect(gaugeColor(60)).toBe(COL.orange)
  expect(gaugeColor(60.1)).toBe(COL.red)
})

test('dots : dix points, bornés entre 0 et 100 %', () => {
  expect(dots(37)).toBe('●●●●○○○○○○')
  expect(dots(0)).toBe('○○○○○○○○○○')
  expect(dots(120)).toBe('●●●●●●●●●●')
})

test('track : largeur constante, pastille mobile en cours, rangée à droite une fois finie', () => {
  const width = 30
  const pill = 8
  const total = (t: { before: string; after: string }) => t.before.length + pill + t.after.length
  const early = track(width, pill, 'running', 0)
  const later = track(width, pill, 'running', 3)
  expect(total(early)).toBe(width)
  expect(total(later)).toBe(width)
  expect(later.before.length).not.toBe(early.before.length)
  const done = track(width, pill, 'done', 5)
  expect(done.after).toBe('')
  expect(total(done)).toBe(width)
})

test('CAP_TRACKS : les 3 pistes fixes demandées', () => {
  expect(capTracks()).toHaveLength(3)
  expect(capTracks()[0]).toContain('% d’avancement par évolution')
  expect(capTracks()[2]).toContain('réponse en reco')
})

test('improvePrompt : sections, consignes ajoutées, idempotent', () => {
  const out = improvePrompt('Corrige le bug de connexion. Le login échoue sur mobile. Ne pas toucher à la base.')
  for (const title of ['## Objectif', '## Contexte', '## Contraintes', '## Méthode', '## Résultat attendu']) {
    expect(out).toContain(title)
  }
  expect(out).toContain('mes notes')
  expect(out).toContain('raisonnement')
  expect(improvePrompt(out)).toBe(out)
})

test('relayFileName : RELAIS-AAAAMMJJ-HHMM.md', () => {
  expect(relayFileName(new Date(2026, 10, 28, 9, 5).getTime())).toBe('RELAIS-20261128-0905.md')
})

// ---- 2. JAUGE ---------------------------------------------------------------------

test('sur desktop, la jauge passe à l’orange à 45 % et au rouge à 65 %', async ($, on) => {
  const world = newWorld({ ctxPct: 45 })
  const { clock } = engine(on, world)
  await start($)
  await clock.advance(2000)
  let ui = await $.ui.mount({ ...HINT, surface: 'desktop' })
  expect(await ui.find({ key: 'jauge' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^Contexte/ }))?.props.color).toBe(COL.orange)
  await ui.unmount()

  world.ctxPct = 65
  await clock.advance(2000)
  ui = await $.ui.mount({ ...HINT, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Contexte/ }))?.props.color).toBe(COL.red)
  await ui.unmount()
})

test('sur terminal, le moteur reçoit la jauge en texte (`tail`) sous la saisie', async ($, on) => {
  const world = newWorld({ ctxPct: 45 })
  const { clock } = engine(on, world)
  // Le moteur simulé : il note le `tail` que le mod lui transmet et dessine un texte simple.
  const tails: (string | undefined)[] = []
  on('ui.render', { component: 'PromptHint' }, (_, e) => {
    tails.push((e.props as { tail?: string }).tail)
    return { type: 'Text', children: [e.props.hint] }
  })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount({ ...HINT, surface: 'terminal' })
  expect(tails.at(-1)).toContain('Contexte')
  await ui.unmount()
})

// ---- 3. FIL -----------------------------------------------------------------------

test('un sous-agent terminé montre « ✓ » sans jouer de son (sons coupés)', async ($, on) => {
  const world = newWorld({ agents: [agent({})] })
  const { clock, calls } = engine(on, world)
  await start($)
  await clock.advance(2000) // un tick relève l'agent en cours
  world.agents = [agent({ status: 'completed', taskStatus: 'completed', label: '' })]
  await clock.advance(2000) // le tick suivant le voit terminé
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'done-nest' }) // les lignes finies sont repliées par défaut
  expect(await ui.find({ key: 'row-abcdef12:a1' })).toBeDefined()
  expect((await ui.find({ key: 'row-agents' }))?.text).toContain('✓')
  expect(calls.plays).toBe(0)
  await ui.unmount()
})

// ---- 4. CAP -----------------------------------------------------------------------

test('après une réponse, la carte propose 3 pistes ; cap-1 envoie la piste', async ($, on) => {
  const answer = "J'ai modifié le fichier. Si tu veux, je peux ajouter les tests."
  const world = newWorld({ answer, tools: ['Edit'] })
  const { clock, calls } = engine(on, world)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'cap-1' })).toBeUndefined()
  await runTurn($, answer)
  await clock.advance(1000)
  expect(await ui.find({ text: /Et maintenant, on fait quoi/ })).toBeDefined()
  const first = await ui.find({ key: 'cap-1' })
  expect(first).toBeDefined()
  expect(await ui.find({ key: 'cap-3' })).toBeDefined()
  expect(await ui.find({ key: 'cap-4' })).toBeUndefined()
  expect(await ui.find({ key: 'cap-hide' })).toBeUndefined()
  await ui.press({ key: 'cap-1' })
  expect(calls.submits).toHaveLength(1)
  expect(calls.submits[0]).toContain('% d’avancement par évolution')
  await ui.unmount()
})

test('la carte CAP montre les numéros [1] à [4] et le bouton Envoyer', async ($, on) => {
  const answer = "J'ai modifié le fichier. Si tu veux, je peux ajouter les tests."
  const world = newWorld({ answer, tools: ['Edit'] })
  const { clock } = engine(on, world)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await runTurn($, answer)
  await clock.advance(1000)
  for (const n of [1, 2, 3, 4]) {
    expect(await ui.find({ text: `[${n}]` })).toBeDefined()
  }
  expect(await ui.find({ key: 'cap-send' })).toBeDefined()
  await ui.unmount()
})

test('avec une demande en attente ET des pistes CAP, seule la carte CAP est dessinée (la validation est la question native)', async ($, on) => {
  const answer = "J'ai modifié le fichier. Si tu veux, je peux ajouter les tests."
  const world = newWorld({ answer, tools: ['Edit'] })
  const { clock } = engine(on, world)
  on('tool.call', { tool: 'AskUserQuestion' }, () => new Promise<never>(() => undefined)) // question native sans réponse
  await start($)
  void $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await runTurn($, answer)
  await clock.advance(1000)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: /Approuver/ })).toBeUndefined()
  expect(await ui.find({ key: 'cap-1' })).toBeDefined()
  expect(await ui.find({ key: 'jauge' })).toBeUndefined()
  await ui.unmount()
})

// ---- 5. STYLO ---------------------------------------------------------------------

test('Améliorer le prompt réécrit le brouillon ; Annuler le remet tel quel', async ($, on) => {
  const draft = 'Corrige le bug de connexion. Ne pas toucher à la base.'
  const world = newWorld({ draft })
  const { calls } = engine(on, world)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'stylo' })
  expect(calls.fills).toHaveLength(1)
  expect(calls.fills[0]).toContain('## Objectif')
  await ui.press({ key: 'undo' })
  expect(calls.fills).toHaveLength(2)
  expect(calls.fills[1]).toBe(draft)
  await ui.unmount()
})

// ---- 6. RELAIS --------------------------------------------------------------------

/** Presse « Passer le relais », termine le tour, laisse passer les délais du moteur. */
const relayThenFinish = async ($: Dollar, clock: ReturnType<typeof engine>['clock']) => {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'relais' })
  await $.turn.start({ text: 'Écris le fichier de passation', turnId: 'tr' }) // le tour de passation, lié au relais
  await $.turn.complete({ answer: 'Relais écrit', durationMs: 500, isAborted: false, turnId: 'tr', reason: 'answer' })
  await clock.advance(300)
  await clock.advance(500)
  await clock.advance(2000)
  await ui.unmount()
}

test('relais : le fichier existe, la conversation est vidée puis un message de reprise est préparé', async ($, on) => {
  const world = newWorld({ fileExists: true })
  const { clock, calls } = engine(on, world)
  await start($)
  await relayThenFinish($, clock)
  expect(calls.submits).toHaveLength(1)
  expect(calls.submits[0]).toContain('RELAIS-')
  expect(calls.runs).toEqual(['clear'])
  expect(calls.fills.some(f => f.includes('Reprends'))).toBe(true)
})

test('relais : sans fichier, rien n’est vidé', async ($, on) => {
  const world = newWorld({ fileExists: false })
  const { clock, calls } = engine(on, world)
  await start($)
  await relayThenFinish($, clock)
  expect(calls.submits[0]).toContain('RELAIS-')
  expect(calls.runs).toHaveLength(0)
  expect(calls.fills.some(f => f.includes('Reprends'))).toBe(false)
})

// ---- 7. Pastilles du pied de page et roue dentée -------------------------------------------

test('la pastille Jauge coupe la jauge sous la saisie', async ($, on) => {
  engine(on, newWorld())
  await start($)
  const hint = await $.ui.mount({ ...HINT, surface: 'desktop' })
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  expect(await hint.find({ key: 'jauge' })).toBeDefined()
  await modes.press({ key: 'chip-jauge' })
  expect(await hint.find({ key: 'jauge' })).toBeUndefined()
  await hint.unmount()
  await modes.unmount()
})

test('⚙ ouvre la rangée du bandeau : relais auto et seuil se règlent', async ($, on) => {
  engine(on, newWorld())
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  expect(await band.find({ key: 'gear-row' })).toBeUndefined()
  await modes.press({ key: 'chip-gear' })
  expect(await band.find({ key: 'gear-row' })).toBeDefined()
  const before = await band.find({ key: 'set-autoRelay' })
  await band.press({ key: 'set-autoRelay' })
  expect((await band.find({ key: 'set-autoRelay' }))?.text).not.toBe(before?.text)
  expect(await band.find({ type: 'Text', text: '40 %' })).toBeDefined()
  await band.press({ key: 'relay-plus' })
  expect(await band.find({ type: 'Text', text: '45 %' })).toBeDefined()
  await band.press({ key: 'relay-minus' })
  await band.press({ key: 'relay-minus' })
  expect(await band.find({ type: 'Text', text: '35 %' })).toBeDefined()
  await band.unmount()
  await modes.unmount()
})

// ---- 7 bis. Barres SVG du FIL ------------------------------------------------------------------

const ROW: TurnRow = { id: 'zz000000:a9', title: 'agent-api', sub: 'general-purpose', status: 'running', start: 1, session: 'zz000000' }

test('FIL : une ligne contient un Svg sur desktop, du texte seulement sur terminal', async ($, on) => {
  engine(on, newWorld(), { turns: [ROW] })
  await start($)
  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // la ligne d'une autre session, récente, reste « en cours » (elle n'est interrompue qu'après 6 h)
  expect(await desktop.find({ type: 'Svg' })).toBeDefined()
  await desktop.unmount()
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  // le groupe est resté ouvert (état partagé)
  expect(await terminal.find({ key: `row-${ROW.id}` })).toBeDefined()
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  await terminal.unmount()
})

test('barSvg : la matrice s’illumine dans tous les états (SMIL), coche, texte échappé', () => {
  const running = barSvg({ status: 'running', label: 'Read', title: 'x' })
  expect(running).toContain('<animate attributeName="opacity"')
  expect(running).toContain('Read')
  expect(running).toContain('#26262b') // piste sombre
  const done = barSvg({ status: 'done', label: '✓ 8s', title: 'x' })
  expect(done).toContain('<animate attributeName="opacity"')
  expect(done).toContain('l3.5 3.5 7-7.5') // coche du badge
  expect(done).toContain('>8s<')
  expect(barSvg({ status: 'failed', label: '✕ 3s', title: 'x' })).toContain('#ef4444')
  const escaped = barSvg({ status: 'running', label: '<b>', title: '<b>' })
  expect(escaped).toContain('&lt;b&gt;')
  expect(escaped).not.toContain('<b>')
})

// ---- 8. Persistance ---------------------------------------------------------------

test('une ligne finie d’une autre session revient depuis le stockage', async ($, on) => {
  const old: TurnRow = {
    id: 'zz000000:a9',
    title: 'ancien-agent',
    sub: 'general-purpose',
    status: 'done',
    start: 1,
    end: 1_999_000,
    session: 'zz000000',
  }
  engine(on, newWorld(), { turns: [old] })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'done-nest' }) // les lignes finies sont repliées par défaut
  const row = await ui.find({ key: 'row-zz000000:a9' })
  expect(row).toBeDefined()
  expect(row?.text).toContain('ancien-agent')
  await ui.unmount()
})

// ---- 9. Groupe « Sessions terminées » et bande d'agent ---------------------------------------

const DONE: TurnRow = { id: 'zz000000:d1', title: 'tache-finie', sub: 'general-purpose', status: 'done', start: 1, end: 1_999_000, session: 'zz000000' }
const LIVE: TurnRow = { id: 'abcdef12:r1', title: 'tache-en-cours', sub: 'general-purpose', status: 'running', start: 1, session: 'abcdef12' }
const FAILED: TurnRow = { ...DONE, id: 'zz000000:f1', title: 'tache-bloquee', status: 'failed' }

test('groupe terminées : replié par défaut, compteur, ouvert par done-nest', async ($, on) => {
  engine(on, newWorld(), { turns: [DONE, FAILED] })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ key: 'done-nest' }))?.text).toContain('▸ Sessions terminées')
  expect(await ui.find({ type: 'Text', text: '· 1 terminée · 1 bloquée' })).toBeDefined()
  expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
  await ui.press({ key: 'done-nest' })
  expect((await ui.find({ key: 'done-nest' }))?.text).toContain('▾ Sessions terminées')
  expect(await ui.find({ key: `row-${DONE.id}` })).toBeDefined()
  expect(await ui.find({ key: `row-${FAILED.id}` })).toBeDefined()
  await ui.press({ key: 'done-nest' })
  expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
  await ui.unmount()
})

test('groupe terminées : x-done ferme toutes les lignes finies, le tour en cours reste', async ($, on) => {
  engine(on, newWorld(), { turns: [LIVE, DONE] })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '· 1 terminée' })).toBeDefined()
  await ui.press({ key: 'x-done' })
  expect(await ui.find({ key: 'done-nest' })).toBeUndefined()
  expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
  expect(await ui.find({ key: `row-${LIVE.id}` })).toBeDefined()
  await ui.unmount()
})

test('groupe terminées : un tour en cours reste hors du groupe, replié', async ($, on) => {
  engine(on, newWorld(), { turns: [LIVE, DONE] })
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ key: `row-${LIVE.id}` })).toBeDefined()
  expect(await ui.find({ key: `row-${DONE.id}` })).toBeUndefined()
  await ui.unmount()
})

test('agentBandSvg : largeur donnée, hauteur 24, XML échappé, nom coupé, action facultative', () => {
  const base = { status: 'running' as const, name: 'agent', model: 'sonnet', time: '07s', width: 400 }
  const svg = agentBandSvg({ ...base, action: 'Lecture' })
  expect(svg.startsWith('<svg')).toBe(true)
  expect(svg).toContain('width="400"')
  expect(svg).toContain('height="24"')
  expect(svg).toContain('Lecture')
  expect(agentBandSvg(base)).not.toContain('Lecture')
  const escaped = agentBandSvg({ ...base, name: '<b>&' })
  expect(escaped).toContain('&lt;b&gt;&amp;')
  expect(escaped).not.toContain('<b>')
  const long = agentBandSvg({ ...base, name: 'x'.repeat(200), width: 200 })
  expect(long).toContain('…')
  expect(long).toContain('<tspan font-weight="600" dominant-baseline="central">xxx')
  expect(long).not.toContain('x'.repeat(100) + '</tspan>') // le nom affiché est coupé (seul le titre garde le nom complet)
})

// ---- barre en cours : pas de clignotement ---------------------------------------------

test('tour en cours : la barre garde la même source entre deux rafraîchissements (pas de rechargement)', async ($, on) => {
  const world = newWorld({})
  const { clock } = engine(on, world)
  await start($)
  await $.turn.start({ text: 'Analyse toutes les sessions', turnId: 't-live' })
  const barOf = async () => {
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const src = (await ui.findAll({ type: 'Svg' })).map(el => String(el.props.source ?? '')).find(s => s.includes('animateTransform'))
    await ui.unmount()
    return src
  }
  await clock.advance(2000)
  const first = await barOf()
  await clock.advance(6000)
  const later = await barOf()
  expect(first).toBeDefined()
  expect(later).toBe(first)
})

test('barSvg : en cours le badge avance en SMIL ; fini ou ratio imposé, il ne bouge pas', () => {
  expect(barSvg({ status: 'running', label: 'Commande', title: 'x', elapsedMs: 5000, width: 460 })).toContain('animateTransform')
  expect(barSvg({ status: 'running', label: '2 en cours', title: 'x', ratio: 0.33, width: 460 })).not.toContain('animateTransform')
  expect(barSvg({ status: 'done', label: '✓ 8s', title: 'x', width: 460 })).not.toContain('animateTransform')
})

test('bande d’agent en cours : durée animée en CSS, source sous la limite de 131 072 caractères', () => {
  const live = agentBandSvg({ status: 'running', name: 'Résumer radar-youtube', model: 'haiku 5.5 · medium', action: 'Read', time: '7s', width: 900, index: 1, liveFromMs: 7000 })
  expect(live).toContain('@keyframes ct')
  expect(live).toContain('>7s<')
  expect(live).toContain('>1m 07s<')
  expect(live.length).toBeLessThan(131_072)
  const done = agentBandSvg({ status: 'done', name: 'x', model: 'm', time: '9s', width: 900, index: 1 })
  expect(done).not.toContain('@keyframes ct')
})
