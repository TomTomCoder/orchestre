/**
 * Décor commun des tests d'intégration du pilote et du registre : horloge et stockage simulés, système de
 * fichiers en mémoire, git et gh simulés, commandes Bash dont la sortie est fixée par `outputs`.
 */
import { mock } from 'claude-code/testing' // `mock.clock` seulement
import type { TestBody } from 'claude-code/testing'

import { launchOptions, PILOTE_TOOL_FULL } from './pilote-lib'

declare const setTimeout: (fn: () => void, ms: number) => unknown // minuterie réelle de l'environnement de test (absente des types du mod)

export type Dollar =Parameters<TestBody>[0]
export type On = Parameters<TestBody>[1]

export const SHA = 'abcdef1234567890abcdef1234567890abcdef12'
export const REGISTRE = '/repo/.orchestre/releases.jsonl'
export const DEPLOY = 'vercel --prod'
export const DIGEST = `sha256:${'ab12'.repeat(16)}`

/** `changed` : sortie de `git diff --name-only` (fichiers commités depuis le feu vert) ; vide par défaut. */
export type Git = { head: string; porcelain: string; runs: unknown[]; log: string; changed: string }
export const green = (sha: string) => [{ databaseId: 7, headSha: sha, status: 'completed', conclusion: 'success', name: 'build', workflowName: 'CI', url: 'https://gh/7' }]

export type WorldOptions = {
  rating?: string
  deployAnswer?: string
  /** Réponse à la question du feu vert (la première option par défaut). */
  launchAnswer?: string
  files?: Record<string, string>
  /** Les questions « Prod » attendent cette promesse avant de répondre. */
  hold?: Promise<void>
  /** Sorties des commandes de `process.run` qui échouent (ex. `cargo` → échec). */
  failing?: readonly string[]
  /** Store initial. */
  store?: Record<string, unknown>
}

export const world = (on: On, opts: WorldOptions = {}) => {
  const clock = mock.clock(on, { now: 2_000_000 })
  // Stockage en mémoire, lisible par le test (`mock.store` ne rend rien).
  const data: Record<string, unknown> = { ...(opts.store ?? {}) }
  const copy = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.get', (_, e) => ({ value: copy(data[e.key]) }))
  on('store.set', (_, e) => {
    data[e.key] = copy(e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete data[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(data) }))
  const files = new Map<string, string>(Object.entries(opts.files ?? {}))
  const g: Git = { head: SHA, porcelain: '', runs: [], log: 'aaa1111 feat: x', changed: '' }
  const asked: { question: string; options: readonly string[]; header?: string }[] = []
  const toasts: string[] = []
  const outputs = new Map<string, string>()
  const state = { failWrite: false, failGit: false }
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
    if (opts.failing?.includes(String(bin)) || (bin === 'git' && state.failGit)) return { value: { exitCode: 1, stdout: '', stderr: 'not found', isStdoutTruncated: false, isStderrTruncated: false } }
    const out =
      bin === 'git' && sub === 'rev-parse' ? g.head
      : bin === 'git' && sub === 'branch' ? 'main'
      : bin === 'git' && sub === 'status' ? g.porcelain
      : bin === 'git' && sub === 'diff' && argv.includes('--name-only') ? g.changed
      : bin === 'git' && sub === 'diff' ? ' src/a.ts | 4 ++--\n 1 file changed'
      : bin === 'git' && sub === 'log' ? g.log
      : bin === 'gh' && sub === 'repo' ? JSON.stringify({ nameWithOwner: 'me/repo' })
      : bin === 'cargo' ? 'cargo-clippy 0.1'
      : JSON.stringify(g.runs)
    return { value: { exitCode: 0, stdout: `${out}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async (_, e) => {
    const q = e.questions[0]!
    asked.push({ question: q.question, options: q.options.map(o => o.label), header: q.header })
    if (q.header === 'Prod') await opts.hold
    const answer = q.header === 'Prod' ? (opts.deployAnswer ?? 'Déployer') : q.header === 'Note' ? (opts.rating ?? 'Conforme') : (opts.launchAnswer ?? launchOptions()[0]!)
    return { result: { questions: e.questions, answers: { [q.question]: answer } } as never }
  })
  on('tool.call', (_, e, next) => {
    if (e.tool === 'AskUserQuestion') return next(e)
    const command = String((e as { command?: string }).command ?? '')
    return { result: {}, text: outputs.get(command) ?? '' } as never
  })
  return { clock, files, g, asked, toasts, outputs, state, calls, data }
}

/**
 * Attend, de façon déterministe, qu'une condition devienne vraie : fait avancer l'horloge simulée par petits pas
 * et laisse la main aux tâches asynchrones entre deux pas (pas de délai fixe : un test ne dépend pas de la charge).
 */
export const until = async (clock: { advance: (ms: number) => Promise<unknown> }, condition: () => boolean, maxSteps = 400): Promise<void> => {
  for (let i = 0; i < maxSteps && !condition(); i += 1) {
    await clock.advance(10)
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
}

export const start =($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
export const bash = (command: string) => ({ tool: 'Bash', command }) as never
export const piloteCall = (input: Record<string, unknown>) => ({ tool: PILOTE_TOOL_FULL, ...input }) as never
export const cmd = (command: string) => ({ command }) as never
export const report = ($: Dollar, etape: string, statut = 'ok', resume?: string) => $.tool.call(piloteCall({ action: 'etape', etape, statut, resume }))
export const entriesOf = (files: Map<string, string>) => (files.get(REGISTRE) ?? '').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)

export const launch = async ($: Dollar, plan = 'Plan : ajouter X', costly: string[] = []) => {
  await $.command.run(cmd('pilote'))
  return $.tool.call(piloteCall({ action: 'cadrage_fini', resume: plan, decisions_couteuses: costly }))
}

/** Lance le pilote puis passe tests et CI : prêt pour la prod. */
export const toProd = async ($: Dollar, w: ReturnType<typeof world>) => {
  await launch($)
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(w.g.head)
  await report($, 'ci')
}
