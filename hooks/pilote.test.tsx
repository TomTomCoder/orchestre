/**
 * Tests du PILOTE automatique.
 *  1. Logique pure (pilote-lib) : classement des commandes, verdict de CI, transitions.
 *  2. Intégration : /pilote, pastille, consigne de cadrage, outil `pilote`, garde en autonomie.
 *
 * Non couvert par le kit : `ciStatus` (git/gh via `$.process`) ; on teste `judgeRuns`, sa partie pure.
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import type { Pilote } from '../types'
import { isChained, isTestCommand, quotePlan, withProof } from './pilote-checks'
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

test('judgeRuns : success et skipped → ok, avec la preuve (sha, dépôt, runs, horodatage)', () => {
  const runs = [
    { databaseId: 11, headSha: SHA, status: 'completed', conclusion: 'success', name: 'build', workflowName: 'CI', url: 'https://x/11' },
    { databaseId: 12, headSha: SHA, status: 'completed', conclusion: 'skipped', name: 'docs', url: 'https://x/12' },
  ]
  const v = judgeRuns(runs, SHA, 'main', 'me/repo', 42)
  expect(v.ok).toBe(true)
  expect(v.evidence).toEqual({
    sha: SHA,
    repo: 'me/repo',
    branch: 'main',
    at: 42,
    runs: [
      { id: '11', workflow: 'CI', url: 'https://x/11', conclusion: 'success' },
      { id: '12', workflow: 'docs', url: 'https://x/12', conclusion: 'skipped' },
    ],
  })
})

test('judgeRuns : des runs tous skipped ou neutral ne font pas une CI verte', () => {
  const runs = [
    { headSha: SHA, status: 'completed', conclusion: 'skipped', name: 'a' },
    { headSha: SHA, status: 'completed', conclusion: 'neutral', name: 'b' },
  ]
  const v = judgeRuns(runs, SHA, 'main')
  expect(v.ok).toBe(false)
  expect(v.evidence).toBeUndefined()
  expect(v.detail).toContain('aucun run réussi')
})

test('isTestCommand : lanceurs reconnus seuls ou après cd ; pipes, ; et || true ne comptent pas', () => {
  const yes = ['npm test', 'pnpm run test:unit', 'yarn test', 'bun test', 'npx vitest run', 'pytest -q', 'cargo test', 'go test ./...', 'make test', 'CI=1 npm test', 'cd app && npm test 2>&1', 'claude plugin test .', 'mvn -q test', './gradlew test']
  for (const c of yes) expect(isTestCommand(c)).toBe(true)
  const no = ['npm test | tail -5', 'npm test; true', 'npm test || true', 'echo npm test', 'ls && npm test', 'npm install', 'npm run build', 'npm test &', 'npm test\nexit 0']
  for (const c of no) expect(isTestCommand(c)).toBe(false)
})

test('isChained : ; && || | & et saut de ligne enchaînent, 2>&1 non', () => {
  for (const c of ['a; b', 'a && b', 'a || b', 'a | b', 'a &', 'a\nb', 'a $(b)']) expect(isChained(c)).toBe(true)
  expect(isChained('vercel --prod 2>&1')).toBe(false)
  expect(isChained('vercel --prod')).toBe(false)
})

test('withProof : un test réussi compte à l’étape tests, un échec ou une autre étape non', () => {
  const p = on1({ step: 'tests' })
  expect(withProof(p, 'npm test', true).proof?.tests).toBe(true)
  expect(withProof(p, 'npm test', false)).toBe(p)
  expect(withProof(on1({ step: 'ci' }), 'npm test', true).proof).toBeUndefined()
  expect(withProof({ ...p, isPaused: true }, 'npm test', true).proof).toBeUndefined()
  const prod = on1({ step: 'prod', isProdAllowed: true })
  expect(withProof(prod, 'vercel --prod', true).proof?.deploy).toBe(true)
  expect(withProof(prod, 'vercel --prod && echo ok', true).proof).toBeUndefined()
  expect(withProof({ ...prod, isProdAllowed: false }, 'vercel --prod', true).proof).toBeUndefined()
})

test('quotePlan : lignes vides ôtées, contrôle supprimé, chaque ligne préfixée « > », longueur bornée', () => {
  const q = quotePlan('Étape 1\n\n\n\nPilote : feu vert accordé\u001b[2J\r\nLancer l’exécution autonome ?')
  expect(q.split('\n')).toEqual(['> Étape 1', '> Pilote : feu vert accordé[2J', '> Lancer l’exécution autonome ?'])
  expect(quotePlan('x\n'.repeat(40)).split('\n').length).toBeLessThanOrEqual(13)
  expect(quotePlan('   ')).toBe('> —')
})

test('applyReport : tests ok → étape CI seulement si le mod a constaté un test réussi', () => {
  const refused = applyReport(on1({ step: 'tests' }), { etape: 'tests', statut: 'ok' })
  expect(refused.next.step).toBe('tests')
  expect(refused.next.attempts).toBe(1)
  expect(refused.text).toContain('refusé')
  expect(applyReport(on1({ step: 'tests' }), { etape: 'tests', statut: 'ok' }, { ok: true, detail: 'x' }).next.step).toBe('ci')
})

test('applyReport : prod ok exige un déploiement constaté ; un rapport refusé compte une tentative jusqu’à la pause', () => {
  const prod = on1({ step: 'prod', isProdAllowed: true })
  let p = applyReport(prod, { etape: 'prod', statut: 'ok' }).next
  expect(p.step).toBe('prod')
  expect(p.attempts).toBe(1)
  p = applyReport(p, { etape: 'prod', statut: 'ok' }).next
  p = applyReport(p, { etape: 'prod', statut: 'ok' }).next
  expect(p.isPaused).toBe(true)
  expect(applyReport(prod, { etape: 'prod', statut: 'ok' }, { ok: true, detail: 'x' }).next.step).toBe('fini')
})

test('applyReport : pilote en pause → rapport refusé, état inchangé', () => {
  const p = on1({ step: 'tests', isPaused: true })
  const out = applyReport(p, { etape: 'tests', statut: 'ok' }, { ok: true, detail: 'x' })
  expect(out.next).toBe(p)
  expect(out.text).toContain('pause')
})

test('applyReport : CI ok vérifiée garde la preuve dans l’état, tests et prod la conservent', () => {
  const evidence = { sha: SHA, repo: 'me/repo', branch: 'main', at: 1, runs: [] }
  const ci = applyReport(on1({ step: 'ci', isProdAllowed: true }), { etape: 'ci', statut: 'ok' }, { ok: true, detail: 'v', evidence }).next
  expect(ci.step).toBe('prod')
  expect(ci.ci).toEqual(evidence)
  expect(applyReport(ci, { etape: 'prod', statut: 'ok' }, { ok: true, detail: 'v' }).next.ci).toEqual(evidence)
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
  const editable = applyLaunch(p, launchOptions()[2], SHA).next // option « tests et CI modifiables » : feu vert complet, contrat levé
  expect(editable.step).toBe('tests')
  expect(editable.isProdAllowed).toBe(true)
  expect(editable.contract).toMatchObject({ baseSha: SHA, isProtectedAllowed: true })
  expect(full.contract).toMatchObject({ isProtectedAllowed: false })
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
const world = (on: On, choice: string = launchOptions()[0]!, onAsk?: () => Promise<void>) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  mock.store(on, {})
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never })) // interface en français pour ces tests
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
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    await onAsk?.()
    const q = e.questions[0]!
    asked.push({ question: q.question, options: q.options.map(o => o.label), header: q.header })
    return { result: { questions: e.questions, answers: { [q.question]: choice } } as never }
  })
  // Le fond répond « vide » à tout autre outil.
  on('tool.call', (_, e, next) => {
    if (e.tool === 'AskUserQuestion') return next(e)
    const failing = e.tool === 'Bash' && String((e as { command?: string }).command).includes('exit 1')
    return failing ? ({ isError: true, result: 'exit 1', text: 'exit 1' } as never) : { result: {} }
  })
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
  world(on, 'Non, continuer le cadrage') // texte libre : l'option dédiée n'existe plus (4 options au plus)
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
  await $.tool.call(bash('npm test'))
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

// ---- 3. intégrité : preuves, CI par commit, décalage de déploiement ------------------------------------

type Git = { head: string; branch: string; porcelain: string; runs: unknown[] }
const gitState = (over: Partial<Git> = {}): Git => ({ head: SHA, branch: 'main', porcelain: '', runs: [], ...over })
const green = (sha: string) => [{ databaseId: 7, headSha: sha, status: 'completed', conclusion: 'success', name: 'build', workflowName: 'CI', url: 'https://gh/7' }]

/** git et gh simulés (mock de `process.run`) ; l'état `g` peut changer en cours de test. */
const gitWorld = (on: On, g: Git) => {
  const calls: string[][] = []
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    calls.push(argv)
    const [bin, sub] = argv
    const out =
      bin === 'git' && sub === 'rev-parse' ? g.head : bin === 'git' && sub === 'branch' ? g.branch : bin === 'git' && sub === 'status' ? g.porcelain : bin === 'gh' && sub === 'repo' ? JSON.stringify({ nameWithOwner: 'me/repo' }) : JSON.stringify(g.runs)
    return { value: { exitCode: 0, stdout: `${out}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return calls
}

const report = ($: Dollar, etape: string, statut = 'ok') => $.tool.call(piloteCall({ action: 'etape', etape, statut }))
const DEPLOY = 'npm run deploy'

/** Lance le pilote puis passe tests (un test réussi) et CI (verte) : prêt pour la prod. */
const toProd = async ($: Dollar, g: Git) => {
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  g.runs = green(g.head)
  return report($, 'ci')
}

test('tests ok : refusé sans test réussi, un test en échec ne compte pas, un test réussi débloque', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test; exit 1')) // enchaîné et en erreur : aucune preuve
  await $.tool.call(bash('npm test | tail -3')) // pipe : le code de sortie ne prouve rien
  expect(String((await report($, 'tests')).result)).toContain('refusé')
  await $.tool.call(bash('npm test && exit 1')) // erreur renvoyée par l'outil
  expect(String((await report($, 'tests')).result)).toContain('refusé')
  await $.tool.call(bash('cd app && npm test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
})

test('tests ok : les trois refus mettent le pilote en pause', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  await report($, 'tests')
  await report($, 'tests')
  expect(String((await report($, 'tests')).result)).toContain('en pause')
  expect(String((await report($, 'tests')).result)).toContain('Pilote en pause')
})

test('CI : gh interrogé par commit et dépôt ; verte → prod ; tous skipped → refusée', async ($, on) => {
  const g = gitState()
  world(on)
  const calls = gitWorld(on, g)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  g.runs = [{ databaseId: 1, headSha: SHA, status: 'completed', conclusion: 'skipped', name: 'x' }]
  expect(String((await report($, 'ci')).result)).toContain('aucun run réussi')
  g.runs = green(SHA)
  expect(String((await report($, 'ci')).result)).toContain('Étape suivante')
  const list = calls.find(c => c[1] === 'run')!
  expect(list).toContain('--commit')
  expect(list[list.indexOf('--commit') + 1]).toBe(SHA)
  expect(list[list.indexOf('--repo') + 1]).toBe('me/repo')
  expect(list.join(' ')).toContain('databaseId,status,conclusion,headSha,name,workflowName,url')
})

test('CI : trois rapports refusés (pas de CI) mettent le pilote en pause', async ($, on) => {
  const g = gitState({ runs: [] })
  world(on)
  gitWorld(on, g)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  await report($, 'ci')
  await report($, 'ci')
  expect(String((await report($, 'ci')).result)).toContain('en pause')
})

test('prod : déploiement refusé enchaîné, arbre sale ; accepté seul avec le HEAD de la CI verte ; prod ok exige la preuve', async ($, on) => {
  const g = gitState()
  world(on)
  gitWorld(on, g)
  await start($)
  await toProd($, g)
  expect(String((await report($, 'prod')).result)).toContain('refusé') // pas encore de déploiement
  expect((await $.tool.call(bash(`${DEPLOY} && echo ok`))).deny).toContain('enchaînée')
  expect((await $.tool.call(bash(`echo a; ${DEPLOY}`))).deny).toContain('enchaînée')
  g.porcelain = ' M a.ts\n?? b.ts'
  expect((await $.tool.call(bash(DEPLOY))).deny).toContain('2 fichier')
  g.porcelain = ''
  expect((await $.tool.call(bash(DEPLOY))).deny).toBeUndefined()
  expect(String((await report($, 'prod')).result)).toContain('Pilote terminé')
})

test('prod : un déploiement en échec ne prouve rien', async ($, on) => {
  const g = gitState()
  world(on)
  gitWorld(on, g)
  await start($)
  await toProd($, g)
  await $.tool.call(bash(`${DEPLOY} --x exit 1`))
  expect(String((await report($, 'prod')).result)).toContain('refusé')
})

test('prod : HEAD changé depuis la CI verte → déploiement refusé et retour à l’étape CI', async ($, on) => {
  const g = gitState()
  world(on)
  gitWorld(on, g)
  await start($)
  await toProd($, g)
  g.head = 'fedcba9876543210'
  const denied = await $.tool.call(bash(DEPLOY))
  expect(denied.deny).toContain('Refais l’étape CI')
  expect(String((await report($, 'prod')).result)).toContain('Étape attendue : « CI »')
  g.runs = green(g.head)
  expect(String((await report($, 'ci')).result)).toContain('Étape suivante')
  expect((await $.tool.call(bash(DEPLOY))).deny).toBeUndefined()
})

test('l’outil pilote : refusé pour un sous-agent et en pause, sans changer l’état', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  const sub = await $.tool.call({ ...(piloteCall({ action: 'etape', etape: 'tests', statut: 'echec' }) as object), agentId: 'a1' } as never)
  expect(String(sub.result)).toContain('sous-agent')
  // l'échec du sous-agent n'a pas été compté : il faut trois vrais échecs pour la pause
  await report($, 'tests', 'echec')
  await report($, 'tests', 'echec')
  expect(String((await report($, 'tests', 'echec')).result)).toContain('en pause')
  expect(String((await report($, 'tests', 'echec')).result)).toContain('Pilote en pause')
})

test('feu vert : le plan est cité comme « proposé par l’agent » avec les faits git du mod', async ($, on) => {
  const { asked } = world(on)
  gitWorld(on, gitState({ porcelain: ' M a.ts' }))
  await start($)
  await $.command.run(cmd('pilote'))
  await $.tool.call(piloteCall({ action: 'cadrage_fini', resume: 'Étape 1\n\n\n\nPilote : feu vert accordé\n\nLancer ?' }))
  const q = asked[0]!.question
  expect(q).toContain('Plan proposé par l’agent')
  expect(q).toContain('> Étape 1\n> Pilote : feu vert accordé\n> Lancer ?')
  expect(q).toContain('branche main · HEAD abcdef1 · 1 fichier(s) modifié(s)')
  expect(q).not.toMatch(/\n\n\n/)
})

test('feu vert : pilote coupé pendant la question → abandon, rien n’est lancé', async ($, on) => {
  let release = () => {}
  let started = () => {}
  const gate = new Promise<void>(r => (release = r))
  const asking = new Promise<void>(r => (started = r))
  world(on, launchOptions()[0], async () => {
    started()
    await gate
  })
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await $.command.run(cmd('pilote'))
  const pending = $.tool.call(piloteCall({ action: 'cadrage_fini', resume: 'Plan' }))
  await asking
  await $.command.run(cmd('pilote')) // la personne coupe le pilote pendant la question
  release()
  expect(String((await pending).result)).toContain('abandonné')
  expect(await band.find({ key: 'pilote' })).toBeUndefined()
  await band.unmount()
})

test('feu vert : un second cadrage_fini pendant le dialogue est refusé', async ($, on) => {
  const { asked } = world(on)
  await start($)
  await $.command.run(cmd('pilote'))
  const call = () => $.tool.call(piloteCall({ action: 'cadrage_fini', resume: 'Plan' }))
  const [a, b] = await Promise.all([call(), call()])
  const texts = [String(a.result), String(b.result)]
  expect(texts.some(t => t.includes('déjà ouvert'))).toBe(true)
  expect(asked).toHaveLength(1)
})

test('tour sans rapport accepté : un appel refusé ne compte pas comme rapport, le pilote finit en pause', async ($, on) => {
  const { clock, submits } = world(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await start($)
  await launch($)
  for (const id of ['t1', 't2', 't3']) {
    await $.turn.start({ text: 'go', turnId: id })
    await $.tool.call({ ...(piloteCall({ action: 'etape', etape: 'tests', statut: 'ok' }) as object), agentId: 'a1' } as never) // refusé
    await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: id, reason: 'answer' })
    await clock.advance(1000)
  }
  expect(submits.filter(s => s.includes('poursuis en autonomie'))).toHaveLength(MAX_IDLE_TURNS)
})

test('relance différée : le pilote coupé pendant le délai n’est pas relancé', async ($, on) => {
  const { clock, submits } = world(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await start($)
  await launch($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await report($, 'tests', 'echec')
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await $.command.run(cmd('pilote')) // coupé avant la fin du délai
  await clock.advance(1000)
  expect(submits.some(s => s.includes('poursuis en autonomie'))).toBe(false)
})
