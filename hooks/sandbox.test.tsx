/**
 * Tests du bac à sable exigé pour l'autonomie : classement pur des réglages, refus / autorisation / avertissement
 * du bouton Auto, refus de l'héritage et du lancement du pilote autonome.
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import { launchOptions, PILOTE_TOOL_FULL } from './pilote-lib'
import { classifySandbox } from './sandbox'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const ACTIVE = { sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true } }
const MODES = { plugin: 'orchestre', component: 'SessionMode', requestId: 'modes', props: { modes: [] }, surface: 'desktop' } as const
const START = 'mcp__ccd_session__start_session'

// ---- 1. logique pure ---------------------------------------------------------------------

test('classifySandbox : actif seulement si activé ET sans contournement hors bac à sable', () => {
  expect(classifySandbox(ACTIVE).state).toBe('active')
  expect(classifySandbox({ sandbox: { enabled: true, allowUnsandboxedCommands: false } }).state).toBe('active')
  expect(classifySandbox({ sandbox: { enabled: true, allowUnsandboxedCommands: false } }).reasons).toHaveLength(1) // failIfUnavailable signalé
  expect(classifySandbox(ACTIVE).reasons).toEqual([])
})

test('classifySandbox : inactif si absent, désactivé ou contournement permis (défaut Claude Code : permis)', () => {
  expect(classifySandbox({}).state).toBe('inactive')
  expect(classifySandbox({ language: 'french' }).state).toBe('inactive')
  expect(classifySandbox({ sandbox: { enabled: false, allowUnsandboxedCommands: false } }).state).toBe('inactive')
  expect(classifySandbox({ sandbox: { enabled: true } }).state).toBe('inactive')
  expect(classifySandbox({ sandbox: { enabled: true, allowUnsandboxedCommands: true } }).state).toBe('inactive')
  expect(classifySandbox({ sandbox: { enabled: true } }).reasons.join(' ')).toContain('allowUnsandboxedCommands')
})

test('classifySandbox : inconnu si les réglages ou la clé sont illisibles', () => {
  expect(classifySandbox(undefined).state).toBe('unknown')
  expect(classifySandbox('x').state).toBe('unknown')
  expect(classifySandbox({ sandbox: 'oui' }).state).toBe('unknown')
  expect(classifySandbox({ sandbox: { enabled: 'yes' } }).state).toBe('unknown')
  expect(classifySandbox({ sandbox: { enabled: true, allowUnsandboxedCommands: 'no' } }).state).toBe('unknown')
})

// ---- 2. intégration ------------------------------------------------------------------------

/** Décor : réglages choisis par le test (`settings` rend ce qu'on lui donne, ou lève si `broken`). */
const world = (on: On, initial: unknown, opts: { broken?: boolean; seed?: Record<string, unknown> } = {}) => {
  const current = { settings: initial }
  mock.clock(on, { now: 2_000_000 })
  const seed: Record<string, unknown> = { ...(opts.seed ?? {}) }
  const copy = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.get', (_, e) => ({ value: copy(seed[e.key]) }))
  on('store.set', (_, e) => {
    seed[e.key] = copy(e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete seed[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(seed) }))
  on('settings.read', () => {
    if (opts.broken) throw new Error('illisible')
    return { value: { language: 'french', ...(current.settings as object) } as never }
  })
  const toasts: string[] = []
  const asked: string[] = []
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('agent.limits', () => ({ value: { concurrent: 20, depth: 2, isBackgroundEnabled: true } }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => ({ value: [] as never }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1, window: 1000, percent: 0 }, rateLimits: [], cost: { usd: 0 } } as never }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# État\n' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { message?: unknown }).message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = e.questions[0]!
    asked.push(q.question)
    return { result: { questions: e.questions, answers: { [q.question]: launchOptions()[0]! } } as never }
  })
  on('tool.call', (_, e, next) => (e.tool === 'AskUserQuestion' ? next(e) : { result: {} }))
  return { toasts, asked, store: seed, current }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const chipIsOn = async (modes: { find: (q: { key: string }) => Promise<{ props?: Record<string, unknown> } | undefined> }) => (await modes.find({ key: 'chip-auto' }))?.props?.variant === 'primary'

test('bouton Auto : refusé avec un bac à sable inactif, le toast dit quels réglages changer', { options: { requireSandboxForAuto: true } }, async ($, on) => {
  const { toasts, store } = world(on, { sandbox: { enabled: false } })
  await start($)
  const modes = await $.ui.mount(MODES)
  await modes.press({ key: 'chip-auto' })
  expect(await chipIsOn(modes)).toBe(false)
  expect(store.auto).toBeUndefined()
  const text = toasts.join('\n')
  expect(text).toContain('sandbox.enabled')
  expect(text).toContain('allowUnsandboxedCommands')
  await modes.unmount()
})

test('bouton Auto : autorisé avec un bac à sable actif, et toujours coupable', async ($, on) => {
  const { toasts, store } = world(on, ACTIVE)
  await start($)
  const modes = await $.ui.mount(MODES)
  await modes.press({ key: 'chip-auto' })
  expect(await chipIsOn(modes)).toBe(true)
  expect(store.auto).toEqual({ abcdef12: true })
  expect(toasts.join('\n')).not.toContain('Attention')
  await modes.press({ key: 'chip-auto' })
  expect(await chipIsOn(modes)).toBe(false)
  await modes.unmount()
})

test('bouton Auto : état inconnu (lecture impossible) → autorisé avec un avertissement', { options: { requireSandboxForAuto: true } }, async ($, on) => {
  const { toasts } = world(on, {}, { broken: true })
  await start($)
  const modes = await $.ui.mount(MODES)
  await modes.press({ key: 'chip-auto' })
  expect(await chipIsOn(modes)).toBe(true)
  expect(toasts.join('\n')).toMatch(/illisible|unreadable/)
  await modes.unmount()
})

test('héritage : une sous-session n’hérite pas du mode autonome si le bac à sable est inactif', { options: { requireSandboxForAuto: true } }, async ($, on) => {
  const { toasts, store, current } = world(on, ACTIVE)
  await start($)
  const modes = await $.ui.mount(MODES)
  await modes.press({ key: 'chip-auto' })
  await $.tool.call({ tool: START, prompt: 'Fais Y' } as never)
  const token = Object.keys((store.autoInherit ?? {}) as Record<string, number>)[0]
  expect(token).toBeDefined()
  await modes.press({ key: 'chip-auto' }) // la session redevient non autonome
  current.settings = { sandbox: { enabled: false } } // le bac à sable est coupé entre-temps
  const out = await $.prompt.submit({ text: `Fais Y\n[orchestre:auto:${token}]` } as never)
  expect(JSON.stringify(out)).not.toContain('orchestre:auto')
  expect(await chipIsOn(modes)).toBe(false)
  expect(toasts.join('\n')).toContain('sandbox.enabled')
  await modes.unmount()
})

test('pilote : le feu vert du lancement autonome est refusé sans question si le bac à sable est inactif', { options: { requireSandboxForAuto: true } }, async ($, on) => {
  const { asked } = world(on, {})
  await start($)
  await $.command.run({ command: 'pilote' } as never)
  const ran = await $.tool.call({ tool: PILOTE_TOOL_FULL, action: 'cadrage_fini', resume: 'Plan : migrer' } as never)
  expect(String(ran.result)).toContain('allowUnsandboxedCommands')
  expect(asked).toHaveLength(0)
})

test('pilote : le feu vert est posé quand le bac à sable est actif', async ($, on) => {
  const { asked } = world(on, ACTIVE)
  await start($)
  await $.command.run({ command: 'pilote' } as never)
  const ran = await $.tool.call({ tool: PILOTE_TOOL_FULL, action: 'cadrage_fini', resume: 'Plan : migrer' } as never)
  expect(asked.length).toBeGreaterThan(0)
  expect(String(ran.result)).not.toContain('Autonomie refusée')
})

test('défaut : sans option, l’autonomie n’exige pas le bac à sable', async ($, on) => {
  const { asked } = world(on, {})
  await start($)
  await $.command.run({ command: 'pilote' } as never)
  const ran = await $.tool.call({ tool: PILOTE_TOOL_FULL, action: 'cadrage_fini', resume: 'Plan : migrer' } as never)
  expect(String(ran.result)).not.toContain('allowUnsandboxedCommands')
  expect(asked.length).toBeGreaterThan(0)
})
