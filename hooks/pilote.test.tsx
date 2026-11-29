/**
 * Tests du PILOTE automatique.
 *  1. Logique pure (pilote-lib) : classement des commandes, verdict de CI, transitions.
 *  2. Intégration : /pilote, pastille, consigne de cadrage, outil `pilote`, garde en autonomie.
 *
 * Non couvert par le kit : `ciStatus` (git/gh via `$.process`) ; on teste `judgeRuns`, sa partie pure.
 */
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Pilote } from '../types'
import {
  cadrageRule,
  launchOptions,
  MAX_ATTEMPTS,
  MAX_IDLE_TURNS,
  PILOTE_OFF,
  PILOTE_TOOL_FULL,
  applyLaunch,
  applyReport,
  classify,
  judgeRuns,
  onTurnEnd,
} from './pilote-lib'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const on1 = (over: Partial<Pilote> = {}): Pilote => ({ ...PILOTE_OFF, isOn: true, ...over })
const SHA = 'abcdef1234567890'

// ---- 1. logique pure ---------------------------------------------------------------------

test('classify : git push est ordinaire, rm -rf et push --force sont destructeurs', () => {
  expect(classify('git push origin main')).toBe('other')
  expect(classify('rm -rf x')).toBe('destructive')
  expect(classify('git push --force origin main')).toBe('destructive')
  expect(classify('git reset --hard HEAD~1')).toBe('destructive')
  expect(classify('ls -la')).toBe('other')
})

test('classify : npm run deploy, vercel --prod et prisma migrate deploy sont des déploiements', () => {
  expect(classify('npm run deploy')).toBe('deploy')
  expect(classify('vercel --prod')).toBe('deploy')
  expect(classify('npx prisma migrate deploy')).toBe('deploy')
})

test('judgeRuns : aucune exécution pour le commit, en cours ou en échec → pas ok', () => {
  expect(judgeRuns([], SHA, 'main').ok).toBe(false)
  expect(judgeRuns([{ headSha: 'autre', status: 'completed', conclusion: 'success' }], SHA, 'main').ok).toBe(false)
  const pending = judgeRuns([{ headSha: SHA, status: 'in_progress', name: 'ci' }], SHA, 'main')
  expect(pending.ok).toBe(false)
  expect(pending.detail).toContain('en cours')
  const red = judgeRuns([{ headSha: SHA, status: 'completed', conclusion: 'failure', name: 'ci' }], SHA, 'main')
  expect(red.ok).toBe(false)
  expect(red.detail).toContain('rouge')
})

test('judgeRuns : success et skipped → ok', () => {
  const runs = [
    { headSha: SHA, status: 'completed', conclusion: 'success', name: 'build' },
    { headSha: SHA, status: 'completed', conclusion: 'skipped', name: 'docs' },
  ]
  expect(judgeRuns(runs, SHA, 'main').ok).toBe(true)
})

test('applyReport : tests ok → étape CI', () => {
  expect(applyReport(on1({ step: 'tests' }), { etape: 'tests', statut: 'ok' }).next.step).toBe('ci')
})

test('applyReport : CI ok sans vérification du mod → reste en CI', () => {
  const out = applyReport(on1({ step: 'ci', isProdAllowed: true }), { etape: 'ci', statut: 'ok' })
  expect(out.next.step).toBe('ci')
  expect(out.next.note).toContain('CI non validée')
  const red = applyReport(on1({ step: 'ci' }), { etape: 'ci', statut: 'ok' }, { ok: false, detail: 'rouge' })
  expect(red.next.step).toBe('ci')
})

test('applyReport : CI ok vérifiée → prod si autorisée, sinon terminé', () => {
  const ci = { ok: true, detail: 'verte' }
  expect(applyReport(on1({ step: 'ci', isProdAllowed: true }), { etape: 'ci', statut: 'ok' }, ci).next.step).toBe('prod')
  expect(applyReport(on1({ step: 'ci', isProdAllowed: false }), { etape: 'ci', statut: 'ok' }, ci).next.step).toBe('fini')
})

test('applyReport : trois échecs mettent en pause', () => {
  let p = on1({ step: 'tests' })
  for (let i = 1; i < MAX_ATTEMPTS; i += 1) {
    p = applyReport(p, { etape: 'tests', statut: 'echec' }).next
    expect(p.isPaused).toBe(false)
    expect(p.attempts).toBe(i)
  }
  p = applyReport(p, { etape: 'tests', statut: 'echec' }).next
  expect(p.isPaused).toBe(true)
  expect(p.attempts).toBe(MAX_ATTEMPTS)
})

test('applyReport : mauvaise étape → état inchangé', () => {
  const p = on1({ step: 'tests' })
  const out = applyReport(p, { etape: 'prod', statut: 'ok' })
  expect(out.next).toBe(p)
})

test('applyLaunch : option 0 → tests + prod autorisée ; option 1 → sans prod ; autre ou rien → cadrage', () => {
  const p = on1()
  const full = applyLaunch(p, launchOptions()[0]).next
  expect(full.step).toBe('tests')
  expect(full.isProdAllowed).toBe(true)
  const noProd = applyLaunch(p, launchOptions()[1]).next
  expect(noProd.step).toBe('tests')
  expect(noProd.isProdAllowed).toBe(false)
  expect(applyLaunch(p, launchOptions()[2]).next.step).toBe('cadrage')
  expect(applyLaunch(p, 'texte libre').next.step).toBe('cadrage')
  expect(applyLaunch(p, undefined).next.step).toBe('cadrage')
})

test('onTurnEnd : tour interrompu → pause', () => {
  const r = onTurnEnd(on1({ step: 'tests' }), false, true)
  expect(r.next.isPaused).toBe(true)
  expect(r.shouldContinue).toBe(false)
})

test('onTurnEnd : trop de tours sans rapport → pause ; un rapport remet à zéro et relance', () => {
  let p = on1({ step: 'tests' })
  for (let i = 1; i <= MAX_IDLE_TURNS; i += 1) {
    const r = onTurnEnd(p, true, false)
    expect(r.shouldContinue).toBe(true)
    p = r.next
  }
  const stop = onTurnEnd(p, true, false)
  expect(stop.next.isPaused).toBe(true)
  expect(stop.shouldContinue).toBe(false)

  const reported = onTurnEnd({ ...p, idleTurns: MAX_IDLE_TURNS }, true, true)
  expect(reported.next.idleTurns).toBe(0)
  expect(reported.shouldContinue).toBe(true)
})

test('onTurnEnd : hors autonomie (cadrage) → rien', () => {
  const r = onTurnEnd(on1({ step: 'cadrage' }), true, false)
  expect(r.shouldContinue).toBe(false)
  expect(r.next.isPaused).toBe(false)
})

// ---- 2. intégration ------------------------------------------------------------------------

const BAND = {
  plugin: 'orchestre',
  component: 'AbovePrompt',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const
const MODES = { plugin: 'orchestre', component: 'SessionMode', requestId: 'modes', props: { modes: [] } } as const

/** Décor : horloge et stockage simulés, moteur muet, `ui.ask` du lancement répond `choice`. */
const world = (on: On, choice: string = launchOptions()[0]!) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  mock.store(on, {})
  on('settings.read', () => ({ value: { language: 'french' } as never })) // interface en français pour ces tests
  const submits: string[] = []
  const asked: { question: string; options: readonly string[]; header?: string }[] = []
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => ({ value: [] as never }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 1000, percent: 0 }, rateLimits: [], cost: { usd: 0 } } as never }))
  on('audio.play', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    submits.push(e.text)
    return { text: e.text }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = e.questions[0]!
    asked.push({ question: q.question, options: q.options.map(o => o.label), header: q.header })
    return { result: { questions: e.questions, answers: { [q.question]: choice } } as never }
  })
  // Le fond répond « vide » à tout autre outil.
  on('tool.call', (_, e, next) => (e.tool === 'AskUserQuestion' ? next(e) : { result: {} }))
  return { clock, submits, asked }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const bash = (command: string) => ({ tool: 'Bash', command }) as never
const piloteCall = (input: Record<string, unknown>) => ({ tool: PILOTE_TOOL_FULL, ...input }) as never
// Le kit complète les champs (origin, args...) : seuls `command` et `text` comptent ici.
const cmd = (command: string) => ({ command }) as never
const say = (text: string) => ({ text }) as never

/** Active le pilote par la commande, puis passe le cadrage jusqu'au lancement autonome. */
const launch = async ($: Dollar) => {
  await $.command.run(cmd('pilote'))
  return $.tool.call(piloteCall({ action: 'cadrage_fini', resume: 'Plan : ajouter X' }))
}

test('/pilote active le pilote : la pastille devient primaire et la rangée Pilote apparaît', async ($, on) => {
  world(on)
  await start($)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await band.find({ key: 'pilote' })).toBeUndefined()
  expect((await modes.find({ key: 'chip-pilote' }))?.props?.variant).not.toBe('primary')

  const ran = await $.command.run(cmd('pilote'))
  expect(ran.text).toContain('Pilote activé')
  expect(await band.find({ key: 'pilote' })).toBeDefined()
  expect((await modes.find({ key: 'chip-pilote' }))?.props?.variant).toBe('primary')

  await modes.press({ key: 'chip-pilote' }) // la pastille éteint
  expect(await band.find({ key: 'pilote' })).toBeUndefined()
  await band.unmount()
  await modes.unmount()
})

test('prompt.submit : la consigne de cadrage est ajoutée une seule fois', async ($, on) => {
  const { submits } = world(on)
  await start($)
  await $.prompt.submit(say('avant'))
  expect(submits[0]).toBe('avant') // pilote éteint : rien n'est ajouté
  await $.command.run(cmd('pilote'))
  await $.prompt.submit(say('Ajoute la fonction X'))
  expect(submits[1]).toContain('Ajoute la fonction X')
  expect(submits[1]).toContain(cadrageRule())
  await $.prompt.submit(say('deuxième message'))
  expect(submits[2]).toBe('deuxième message')
})

test('cadrage_fini : le mod pose la question de lancement, la réponse 0 passe aux tests avec prod autorisée', async ($, on) => {
  const { asked } = world(on, launchOptions()[0])
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const ran = await launch($)
  expect(asked).toHaveLength(1)
  expect(asked[0]?.options).toEqual(launchOptions())
  expect(asked[0]?.header).toBe('Pilote')
  expect(asked[0]?.question).toContain('Plan : ajouter X')
  expect(String(ran.result)).toContain('Lancement validé')
  expect((await band.find({ type: 'Text', text: /Tests locaux/ }))?.text).toContain('Tests locaux')
  expect(await band.find({ type: 'Text', text: /non autorisée/ })).toBeUndefined()
  await band.unmount()
})

test('cadrage_fini : la réponse « sans la prod » marque la prod non autorisée', async ($, on) => {
  world(on, launchOptions()[1])
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await launch($)
  expect(await band.find({ type: 'Text', text: /Prod \(non autorisée\)/ })).toBeDefined()
  await band.unmount()
})

test('cadrage_fini : « continuer le cadrage » reste au cadrage', async ($, on) => {
  world(on, launchOptions()[2])
  await start($)
  const ran = await launch($)
  expect(String(ran.result)).toContain('le cadrage continue')
  // Toujours au cadrage : AskUserQuestion n'est pas refusée.
  expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Q ?', header: 'H', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }] } as never)).deny).toBeUndefined()
})

test('en autonomie : AskUserQuestion est refusée', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  const q = { question: 'Q ?', header: 'H', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }
  const r = await $.tool.call({ tool: 'AskUserQuestion', questions: [q] } as never)
  expect(r.deny).toContain('pas de question')
})

test('en autonomie : rm -rf est refusé, git push passe sans question', async ($, on) => {
  const { asked } = world(on)
  await start($)
  await launch($)
  const before = asked.length
  expect((await $.tool.call(bash('rm -rf build'))).deny).toContain('destructrice')
  expect((await $.tool.call(bash('git push origin feature'))).deny).toBeUndefined()
  expect(asked).toHaveLength(before) // la garde « sensible » du mod n'a posé aucune question
})

test('hors pilote : git push reste retenu par la garde sensible (question posée)', async ($, on) => {
  const { asked } = world(on)
  await start($)
  await $.tool.call(bash('git push origin feature'))
  expect(asked.some(a => a.question.includes('git push'))).toBe(true)
})

test('en autonomie : npm run deploy est refusé tant que l’étape n’est pas prod', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  const r = await $.tool.call(bash('npm run deploy'))
  expect(r.deny).toContain('déploiement refusé')
  expect(r.deny).toContain('tests')
})

test('l’outil pilote : rapport tests ok fait avancer à l’étape CI', async ($, on) => {
  world(on)
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await launch($)
  const r = await $.tool.call(piloteCall({ action: 'etape', etape: 'tests', statut: 'ok', resume: 'vert' }))
  expect(String(r.result)).toContain('Étape suivante')
  expect(String(r.result)).toContain('CI')
  expect(await band.find({ type: 'Text', text: /Tests locaux : OK/ })).toBeDefined()
  await band.unmount()
})

test('fin de tour en autonomie : relance automatique après le délai, puis pause si le tour est interrompu', async ($, on) => {
  const { clock, submits } = world(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await start($)
  await launch($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call(piloteCall({ action: 'etape', etape: 'tests', statut: 'echec' })) // un rapport : tour non « à vide »
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(1000)
  expect(submits.some(s => s.includes('poursuis en autonomie'))).toBe(true)

  const n = submits.length
  await $.turn.start({ text: 'go', turnId: 't2' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't2', reason: 'aborted' as never })
  await clock.advance(1000)
  expect(submits).toHaveLength(n) // en pause : plus de relance
})
