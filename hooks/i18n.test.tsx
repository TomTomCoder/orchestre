/**
 * Tests de la langue de l'interface : choix de la langue, et interface entièrement en anglais quand le
 * réglage `language` de Claude Code est absent (aucun texte français ne doit rester à l'écran).
 */
import { expect, mock } from 'claude-code/testing'
import { test } from './test-kit'
import type { TestBody } from 'claude-code/testing'

import { pickLang } from './i18n'
import { PILOTE_TOOL_FULL } from './pilote-lib'

type Dollar = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

test('pickLang : option forcée, sinon réglage de Claude Code, sinon anglais', () => {
  expect(pickLang('fr', 'english')).toBe('fr')
  expect(pickLang('en', 'french')).toBe('en')
  expect(pickLang('auto', 'French')).toBe('fr')
  expect(pickLang('auto', 'français')).toBe('fr')
  expect(pickLang('auto', 'japanese')).toBe('en')
  expect(pickLang(undefined, undefined)).toBe('en')
})

const BAND = {
  plugin: 'orchestre',
  component: 'AbovePrompt',
  requestId: 'band',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const
const MODES = { plugin: 'orchestre', component: 'SessionMode', requestId: 'modes', props: { modes: [] } } as const
const PANE = {
  plugin: 'orchestre',
  component: 'Pane',
  requestId: 'orchestre',
  props: { title: 'Orchestre', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const HOUR = 3_600_000

/** Décor sans réglage `language` (donc anglais), avec quotas, un sous-agent et des questions notées. */
const world = (on: On) => {
  const clock = mock.clock(on, { now: 10 * HOUR })
  mock.store(on, {})
  const asked: { question: string; options: string[]; header?: string }[] = []
  const toasts: string[] = []
  on('session.id', () => ({ value: 'abcdef123456' }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('agent.limits', () => ({ value: { concurrent: 20, depth: 1, isBackgroundEnabled: true } }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('agent.list', () => ({
    value: [{ id: 'a1', description: 'Export tests', type: 'general-purpose', status: 'running', model: 'claude-haiku-5-5', startTime: 9 * HOUR, kind: 'local_agent', taskStatus: 'running' }] as never,
  }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 300_000, window: 1_000_000, percent: 30 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 22, resetsAt: new Date(11 * HOUR).toISOString() },
        { kind: 'seven_day', percentUsed: 11, resetsAt: new Date(40 * HOUR).toISOString() },
      ],
      cost: { usd: 1.5 },
    } as never,
  }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: false } }))
  on('fs.read', () => ({ value: '# Status\n' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.messages', () => ({ value: [{ role: 'assistant', text: 'Done.', toolUses: [] }] as never }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const q = e.questions[0]!
    asked.push({ question: q.question, options: q.options.map(o => o.label), header: q.header })
    return { result: { questions: e.questions, answers: { [q.question]: q.options[3]!.label } } as never }
  })
  on('tool.call', (_, e, next) => (e.tool === 'AskUserQuestion' ? next(e) : { result: {} }))
  return { clock, asked, toasts }
}

const start = ($: Dollar) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
/** Lettres accentuées et mots français courants : le signe d'un texte resté en français. */
const FRENCH = /[éèêàùçôî]|\b(les|des|une|pour|avec|dans|sans|session principale|en cours|terminé)\b/i

type Drawing = { findAll: (q: { type: 'Text' | 'Button' }) => Promise<readonly { text?: string }[]> }
const textsOf = async (ui: Drawing) =>
  [...(await ui.findAll({ type: 'Text' })), ...(await ui.findAll({ type: 'Button' }))].map(el => String(el.text ?? '')).filter(Boolean)

test('sans réglage de langue, le volet, le bandeau et le pied de page sont en anglais', async ($, on) => {
  const { clock } = world(on)
  await start($)
  await $.turn.start({ text: 'Add the CSV export', turnId: 't1' })
  await clock.advance(2000)
  const modes = await $.ui.mount({ ...MODES, surface: 'desktop' })
  expect((await modes.find({ key: 'chip-auto' }))?.text).toContain('Autonomous')
  expect((await modes.find({ key: 'chip-pilote' }))?.text).toContain('Pilot')
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const seen: string[] = [...(await textsOf(band)), ...(await textsOf(modes))]
  for (const tab of ['chantiers', 'agents', 'tree', 'queue', 'usage', 'project']) {
    await pane.press({ key: `tab-${tab}` })
    seen.push(...(await textsOf(pane)))
  }
  expect(seen.some(s => s.includes('Workstreams') || s.includes('In progress'))).toBe(true)
  expect(seen.filter(s => FRENCH.test(s))).toEqual([])
  await pane.unmount()
  await band.unmount()
  await modes.unmount()
})

test('en anglais : carte « What now? », question d’approbation et question du pilote', async ($, on) => {
  const { asked } = world(on)
  await start($)
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ answer: 'Done.', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(await band.find({ text: /What now\?/ })).toBeDefined()
  expect(await band.find({ text: /Summarise what has just been done/ })).toBeDefined()
  await band.unmount()

  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(asked[0]?.question).toContain('wants to run Bash')
  expect(asked[0]?.options).toEqual(['Approve', 'Approve for this session', 'Refuse', 'Too risky'])

  await $.command.run({ command: 'pilote' } as never)
  const ran = await $.tool.call({ tool: PILOTE_TOOL_FULL, action: 'cadrage_fini', resume: 'Plan: add X' } as never)
  expect(asked[1]?.question).toContain('Plan proposed by the agent')
  expect(asked[1]?.options).toContain('Plan for later')
  expect(String(ran.result)).toContain('keeping this plan for later')
})
