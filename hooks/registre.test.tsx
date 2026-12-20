/**
 * Tests du registre de mise en prod, de la note humaine, de la confirmation avant prod, de la douleur
 * attendue, du linter exigé et du journal des échecs.
 *  1. logique pure : chaîne, détection d'une ligne modifiée ou retirée, environnement, digest, lint.
 *  2. intégration : système de fichiers, git et gh simulés ; un chantier complet jusqu'à la prod.
 */
import { expect, mock } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { Pilote } from '../types'
import { costlySection, isLintCommand, proofCheck, withProof } from './pilote-checks'
import { addReason, cadrageRule, launchOptions, PILOTE_OFF, PILOTE_TOOL_FULL, toolSchema } from './pilote-lib'
import { canonical, chain, findDigest, inferEnvironment, lastHash, summarize, verifyChain } from './registre'
import { test } from './test-kit'
import { until } from './pilote-world'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const on1 = (over: Partial<Pilote> = {}): Pilote => ({ ...PILOTE_OFF, isOn: true, ...over })
const DIGEST = `sha256:${'ab12'.repeat(16)}`

// ---- 1. logique pure ---------------------------------------------------------------------

const build = async (bodies: { type: 'approved' | 'released' | 'evaluation'; extra?: Record<string, unknown> }[]) => {
  let prev = ''
  const out: string[] = []
  for (const [i, b] of bodies.entries()) {
    const c = await chain({ type: b.type, ts: `2026-12-0${i + 1}T10:00:00.000Z`, ...b.extra }, prev)
    out.push(c.line)
    prev = c.hash
  }
  return out
}

test('canonical : clés triées à tous les niveaux, undefined ignoré', () => {
  expect(canonical({ b: 1, a: { d: undefined, c: [{ z: 1, y: 2 }] } })).toBe('{"a":{"c":[{"y":2,"z":1}]},"b":1}')
})

test('chaîne : première entrée prev vide, chaque ligne porte le hash de la précédente, vérification ok', async () => {
  const lines = await build([{ type: 'approved' }, { type: 'released', extra: { ci: { sha: 'abcdef123456' }, environment: 'production' } }, { type: 'evaluation', extra: { rating: 'conforme' } }])
  const first = JSON.parse(lines[0]!)
  expect(first.prev).toBe('')
  expect(JSON.parse(lines[1]!).prev).toBe(first.hash)
  expect(lastHash(`${lines.join('\n')}\n`)).toBe(JSON.parse(lines[2]!).hash)
  const v = await verifyChain(`${lines.join('\n')}\n`)
  expect(v.ok).toBe(true)
  expect(v.entries).toHaveLength(3)
  expect(summarize(v)).toContain('3 entrée')
  expect(summarize(v)).toContain('environnement production')
  expect(summarize(v)).toContain('Conforme 1')
})

test('chaîne : une ligne modifiée est détectée à sa position, même si son hash est recopié', async () => {
  const lines = await build([{ type: 'approved' }, { type: 'released', extra: { environment: 'staging' } }, { type: 'evaluation', extra: { rating: 'rejete' } }])
  const tampered = [lines[0]!, lines[1]!.replace('staging', 'production'), lines[2]!]
  const v = await verifyChain(tampered.join('\n'))
  expect(v.ok).toBe(false)
  if (!v.ok) {
    expect(v.line).toBe(2)
    expect(v.reason).toContain('hash')
    expect(v.entries).toHaveLength(1)
  }
  expect(summarize(v)).toContain('ligne 2')
})

test('chaîne : une ligne retirée, un JSON cassé et une ligne sans hash sont signalés', async () => {
  const lines = await build([{ type: 'approved' }, { type: 'approved' }, { type: 'approved' }])
  const removed = await verifyChain([lines[0]!, lines[2]!].join('\n'))
  expect(!removed.ok && removed.line).toBe(2)
  expect(!removed.ok && removed.reason).toContain('prev')
  const broken = await verifyChain(`${lines[0]}\n{pas du json`)
  expect(!broken.ok && broken.line).toBe(2)
  const noHash = await verifyChain('{"type":"approved","ts":"x","prev":""}')
  expect(!noHash.ok && noHash.line).toBe(1)
  expect((await verifyChain('')).ok).toBe(true)
  expect(summarize(await verifyChain(''))).toContain('vide')
})

test('inferEnvironment : --prod, --env, -e, --context, sinon unknown ; findDigest : sha256:64 hex', () => {
  expect(inferEnvironment('vercel --prod')).toBe('production')
  expect(inferEnvironment('npm run deploy -- --env staging')).toBe('staging')
  expect(inferEnvironment('deploy.sh -e eu-west')).toBe('eu-west')
  expect(inferEnvironment('kubectl apply -f k.yaml --context=prod-eu')).toBe('prod-eu')
  expect(inferEnvironment('npm run deploy')).toBe('unknown')
  expect(findDigest(`pushed ${DIGEST} ok`)).toBe(DIGEST)
  expect(findDigest({ stdout: DIGEST })).toBe(DIGEST)
  expect(findDigest('sha256:abc')).toBeUndefined()
  expect(findDigest(undefined)).toBeUndefined()
})

test('isLintCommand : lanceurs reconnus seuls ou après cd ; pipes et enchaînements non', () => {
  const yes = ['npm run lint', 'pnpm lint', 'yarn lint:ts', 'bun run lint', 'npx eslint .', 'eslint src', 'biome check .', 'npx biome lint', 'ruff check .', 'python -m ruff check', 'cargo clippy -- -D warnings', 'golangci-lint run', 'cd app && npm run lint 2>&1']
  for (const c of yes) expect(isLintCommand(c)).toBe(true)
  const no = ['npm run lint | tail', 'npm run lint; true', 'npm run lint || true', 'echo eslint', 'biome format .', 'npm run build', 'ruff format']
  for (const c of no) expect(isLintCommand(c)).toBe(false)
})

test('preuve de lint : retenue à l’étape tests, exigée seulement si un linter est détecté', () => {
  const p = on1({ step: 'tests' })
  const t = withProof(p, 'npm test', true)
  expect(proofCheck(t, 'tests').ok).toBe(true) // pas de linter : le test suffit
  const missing = proofCheck(t, 'tests', 'eslint')
  expect(missing.ok).toBe(false)
  expect(missing.detail).toContain('eslint')
  const both = withProof(t, 'npm run lint', true)
  expect(both.proof).toEqual({ tests: true, lint: true })
  expect(proofCheck(both, 'tests', 'eslint').ok).toBe(true)
  expect(proofCheck(withProof(p, 'npm run lint', true), 'tests', 'eslint').ok).toBe(false) // lint seul : pas de test
  expect(withProof(p, 'npm run lint', false)).toBe(p)
  expect(withProof(on1({ step: 'ci' }), 'npm run lint', true).proof).toBeUndefined()
})

test('preuve de déploiement : commande bornée et digest relevé dans la sortie', () => {
  const prod = on1({ step: 'prod', isProdAllowed: true })
  const done = withProof(prod, 'vercel --prod', true, { output: `built ${DIGEST}` })
  expect(done.proof?.deployCommand).toBe('vercel --prod')
  expect(done.proof?.deployDigest).toBe(DIGEST)
  expect(withProof(prod, 'vercel --prod', true, { output: 'rien' }).proof?.deployDigest).toBeUndefined()
  expect(withProof(prod, `vercel --prod ${'x'.repeat(900)}`, true).proof?.deployCommand?.length).toBeLessThanOrEqual(500)
})

test('douleur attendue : consigne de cadrage et champ decisions_couteuses du schéma', () => {
  expect(cadrageRule()).toContain('DOULEUR ATTENDUE')
  expect(cadrageRule()).toContain('decisions_couteuses')
  const schema = toolSchema() as { properties: Record<string, { type: string; items?: unknown }> }
  expect(schema.properties.decisions_couteuses?.type).toBe('array')
  expect(costlySection(['Schéma users', 'API publique v2'])).toContain('  - Schéma users\n  - API publique v2')
  expect(costlySection([])).toContain('aucune')
})

test('addReason : motifs bornés aux 8 derniers, chacun tronqué', () => {
  let r: string[] | undefined
  for (let i = 0; i < 12; i += 1) r = addReason(r, `m${i}`)
  expect(r).toHaveLength(8)
  expect(r?.[0]).toBe('m4')
  expect(addReason(undefined, 'x'.repeat(500))[0]?.length).toBeLessThanOrEqual(240)
})

// ---- 2. intégration ------------------------------------------------------------------------

const SHA = 'abcdef1234567890abcdef1234567890abcdef12'
const REGISTRE = '/repo/.orchestre/releases.jsonl'
type Git = { head: string; porcelain: string; runs: unknown[]; log: string; diffFails: boolean }
const green = (sha: string) => [{ databaseId: 7, headSha: sha, status: 'completed', conclusion: 'success', name: 'build', workflowName: 'CI', url: 'https://gh/7' }]

/** Décor : horloge, stockage, système de fichiers en mémoire, git et gh simulés, commandes Bash qui répondent `outputs`. */
const world = (on: On, opts: { choice?: string; rating?: string; deployAnswer?: string; files?: Record<string, string> } = {}) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  mock.store(on, {})
  const files = new Map<string, string>(Object.entries(opts.files ?? {}))
  const g: Git = { head: SHA, porcelain: '', runs: [], log: 'aaa1111 feat: x', diffFails: false }
  const asked: { question: string; options: readonly string[]; header?: string }[] = []
  const toasts: string[] = []
  const outputs = new Map<string, string>()
  const state = { failWrite: false }
  const calls: string[][] = []
  on('settings.read', () => ({ value: { language: 'french', sandbox: { enabled: true, allowUnsandboxedCommands: false } } as never }))
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => ({ value: [] as never }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 1000, percent: 0 }, rateLimits: [], cost: { usd: 0 } } as never }))
  on('audio.play', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    if (state.failWrite) throw new Error('EACCES')
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    calls.push(argv)
    const [bin, sub] = argv
    const fail = (stderr: string) => ({ value: { exitCode: 1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    if (bin === 'git' && sub === 'diff' && g.diffFails) return fail('bad revision')
    const out =
      bin === 'git' && sub === 'rev-parse' ? g.head
      : bin === 'git' && sub === 'branch' ? 'main'
      : bin === 'git' && sub === 'status' ? g.porcelain
      : bin === 'git' && sub === 'diff' ? ' src/a.ts | 4 ++--\n 1 file changed'
      : bin === 'git' && sub === 'log' ? g.log
      : bin === 'gh' && sub === 'repo' ? JSON.stringify({ nameWithOwner: 'me/repo' })
      : JSON.stringify(g.runs)
    return { value: { exitCode: 0, stdout: `${out}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = e.questions[0]!
    asked.push({ question: q.question, options: q.options.map(o => o.label), header: q.header })
    const isDeploy = q.header === 'Prod'
    const isRating = q.header === 'Note'
    const answer = isDeploy ? (opts.deployAnswer ?? 'Déployer') : isRating ? (opts.rating ?? 'Conforme') : (opts.choice ?? launchOptions()[0]!)
    if (answer === '__close__') throw new Error('dismissed')
    return { result: { questions: e.questions, answers: { [q.question]: answer } } as never }
  })
  on('tool.call', (_, e, next) => {
    if (e.tool === 'AskUserQuestion') return next(e)
    const command = String((e as { command?: string }).command ?? '')
    return { result: {}, text: outputs.get(command) ?? '' } as never
  })
  return { clock, files, g, asked, toasts, outputs, state, calls }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const bash = (command: string) => ({ tool: 'Bash', command }) as never
const piloteCall = (input: Record<string, unknown>) => ({ tool: PILOTE_TOOL_FULL, ...input }) as never
const cmd = (command: string) => ({ command }) as never
const report = ($: Dollar, etape: string, statut = 'ok', resume?: string) => $.tool.call(piloteCall({ action: 'etape', etape, statut, resume }))
const entriesOf = (files: Map<string, string>) =>
  (files.get(REGISTRE) ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)

const launch = async ($: Dollar, costly: string[] = []) => {
  await $.command.run(cmd('pilote'))
  return $.tool.call(piloteCall({ action: 'cadrage_fini', resume: 'Plan : ajouter X', decisions_couteuses: costly }))
}

const DEPLOY = 'vercel --prod'
const PKG_LINT = JSON.stringify({ scripts: { lint: 'eslint .', test: 'vitest' } })

test('chantier complet : approved, lint exigé, released (CI, commande, env, digest, lien), note, /registre', async ($, on) => {
  const w = world(on, { files: { '/repo/package.json': PKG_LINT } })
  w.outputs.set(DEPLOY, `Deployed. image ${DIGEST}`)
  await start($)
  await launch($, ['Schéma de la table users', 'API publique /v2'])

  // Feu vert : section séparée pour les décisions coûteuses.
  expect(w.asked[0]?.question).toContain('Décisions coûteuses à défaire')
  expect(w.asked[0]?.question).toContain('  - Schéma de la table users')
  let entries = entriesOf(w.files)
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ type: 'approved', session: 'abcdef12', prev: '', branch: 'main', head: SHA, prodAllowed: true, costlyDecisions: ['Schéma de la table users', 'API publique /v2'] })
  expect(entries[0]!.plan).toBe('Plan : ajouter X')
  expect(String(entries[0]!.planHash)).toMatch(/^[0-9a-f]{64}$/)

  // Tests seuls : refusés, car le projet a un script lint ; avec le lint : acceptés.
  await $.tool.call(bash('npm test'))
  expect(String((await report($, 'tests')).result)).toContain('linter détecté')
  await $.tool.call(bash('npm test'))
  await $.tool.call(bash('npm run lint'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')

  w.g.runs = green(SHA)
  expect(String((await report($, 'ci')).result)).toContain('Étape suivante')
  expect((await $.tool.call(bash(DEPLOY))).deny).toBeUndefined()
  expect(String((await report($, 'prod')).result)).toContain('Pilote terminé')

  entries = entriesOf(w.files)
  expect(entries.map(e => e.type)).toEqual(['approved', 'released'])
  const released = entries[1]!
  expect(released).toMatchObject({
    command: DEPLOY,
    environment: 'production',
    artifactDigest: DIGEST,
    approvedHash: entries[0]!.hash,
    head: SHA,
    prev: entries[0]!.hash,
    ci: { sha: SHA, repo: 'me/repo', branch: 'main', runs: [{ id: '7', workflow: 'CI', url: 'https://gh/7', conclusion: 'success' }] },
  })

  // La note humaine est demandée après la livraison, puis enregistrée.
  await until(w.clock, () => entriesOf(w.files).length >= 3)
  const rating = w.asked.find(a => a.header === 'Note')!
  expect(rating.options).toEqual(['Conforme', 'À retravailler', 'Rejeté', 'Je ne sais pas'])
  entries = entriesOf(w.files)
  expect(entries[2]).toMatchObject({ type: 'evaluation', rating: 'conforme', releasedHash: released.hash, prev: released.hash })

  const text = String((await $.command.run(cmd('registre'))).text)
  expect(text).toContain('Registre intègre : 3 entrée(s)')
  expect(text).toContain('environnement production')
  expect(text).toContain('Conforme 1')
})

test('registre : /registre signale la première ligne modifiée après coup', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  await $.tool.call(bash(DEPLOY))
  await report($, 'prod')
  const original = w.files.get(REGISTRE)!
  expect(String((await $.command.run(cmd('registre'))).text)).toContain('intègre')
  w.files.set(REGISTRE, original.replace('"prodAllowed":true', '"prodAllowed":false'))
  const text = String((await $.command.run(cmd('registre'))).text)
  expect(text).toContain('CORROMPU')
  expect(text).toContain('ligne 1')
})

test('registre : /registre sans fichier dit « vide » ; sans linter détecté le test seul suffit', async ($, on) => {
  const w = world(on)
  await start($)
  expect(String((await $.command.run(cmd('registre'))).text)).toContain('vide')
  await launch($)
  await $.tool.call(bash('npm test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
  expect(w.files.has(REGISTRE)).toBe(true)
})

test('note humaine : « Ignorer » (dialogue fermé) n’écrit rien et la question n’est posée qu’une fois', async ($, on) => {
  const w = world(on, { rating: '__close__' })
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  await $.tool.call(bash(DEPLOY))
  await report($, 'prod')
  await until(w.clock, () => w.asked.some(a => a.header === 'Note'))
  await w.clock.advance(500)
  expect(w.asked.filter(a => a.header === 'Note')).toHaveLength(1)
  expect(entriesOf(w.files).map(e => e.type)).toEqual(['approved', 'released']) // ignorée : pas d'entrée
  await w.clock.advance(5000)
  expect(w.asked.filter(a => a.header === 'Note')).toHaveLength(1) // une seule demande par chantier
})

const CONFIRM = { options: { confirmBeforeProd: true } }

test('confirmBeforeProd : la commande exacte, le HEAD, la CI et le diff sont montrés ; refus = déploiement refusé', CONFIRM, async ($, on) => {
  const w = world(on, { deployAnswer: 'Refuser' })
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  const denied = await $.tool.call(bash(DEPLOY))
  expect(denied.deny).toContain('refusé par l’utilisateur')
  const q = w.asked.find(a => a.header === 'Prod')!
  expect(q.question).toContain(`Commande exacte : ${DEPLOY}`)
  expect(q.question).toContain(SHA.slice(0, 12))
  expect(q.question).toContain('CI : verte (CI success)')
  expect(q.question).toContain('20 derniers commits')
  expect(q.question).toContain('aaa1111 feat: x')
  expect(entriesOf(w.files).map(e => e.type)).toEqual(['approved']) // rien de livré
})

test('sans l’option, aucune confirmation avant la prod', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  expect((await $.tool.call(bash(DEPLOY))).deny).toBeUndefined()
  expect(w.asked.some(a => a.header === 'Prod')).toBe(false)
})

test('confirmBeforeProd : accepté, le déploiement passe ; le diff part de la dernière livraison enregistrée', CONFIRM, async ($, on) => {
  const w = world(on)
  await start($)
  const run = async () => {
    await launch($)
    await $.tool.call(bash('npm test'))
    await report($, 'tests')
    w.g.runs = green(w.g.head)
    await report($, 'ci')
    expect((await $.tool.call(bash(DEPLOY))).deny).toBeUndefined()
    await report($, 'prod')
    await $.command.run(cmd('pilote')) // éteint le pilote
  }
  await run()
  expect(w.asked.some(a => a.header === 'Prod')).toBe(true)
  w.g.head = 'fedcba9876543210fedcba9876543210fedcba98'
  await run()
  const second = w.asked.filter(a => a.header === 'Prod')[1]!
  expect(second.question).toContain(`Depuis la dernière livraison (${SHA.slice(0, 7)})`)
  expect(second.question).toContain('1 file changed')
})

test('journal des échecs : 3 échecs → entrée failed_pause (étape, motifs, commandes, HEAD) ; le pilote est en pause', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests', 'echec', 'test A rouge')
  await report($, 'tests', 'echec', 'test B rouge')
  const last = await report($, 'tests', 'echec', 'test C rouge')
  expect(String(last.result)).toContain('en pause')
  const e = entriesOf(w.files).find(x => x.type === 'failed_pause')!
  expect(e).toMatchObject({ step: 'tests', head: SHA, commands: ['npm test [ok]'] })
  expect(e.reasons).toEqual(['échec signalé : test A rouge', 'échec signalé : test B rouge', 'échec signalé : test C rouge'])
  expect(entriesOf(w.files).filter(x => x.type === 'failed_pause')).toHaveLength(1)
})

test('écriture du registre impossible : toast visible à chaque échec, le pilote continue', async ($, on) => {
  const w = world(on)
  w.state.failWrite = true
  await start($)
  const ran = await launch($)
  expect(String(ran.result)).toContain('Lancement validé')
  expect(w.toasts.some(t => t.includes('Registre de mise en prod : écriture impossible'))).toBe(true)
  await $.tool.call(bash('npm test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante') // la suite n'est pas gênée
  w.g.runs = green(SHA)
  await report($, 'ci')
  await $.tool.call(bash(DEPLOY))
  expect(String((await report($, 'prod')).result)).toContain('Pilote terminé')
  expect(w.toasts.filter(t => t.includes('écriture impossible')).length).toBeGreaterThanOrEqual(2)
})

test('arbre de travail : le dossier .orchestre/ n’empêche pas le déploiement (exclu du statut git)', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  await $.tool.call(bash(DEPLOY))
  const status = w.calls.find(a => a[1] === 'status')!
  expect(status).toContain(':(exclude).orchestre/releases.jsonl')
  expect(status).not.toContain(':(exclude).orchestre')
})
