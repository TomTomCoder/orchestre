/**
 * Organisation : mode autonome de la session, niveaux d'agents (modèle imposé à chaque lancement) et
 * tableau des chantiers partagé entre sessions. Branché par les crochets de register.tsx (`startOrga`, `withLevel`, `orgaSections`, `onMainTurn`), lu par le
 * dessin (`loadOrga`), piloté par les boutons (`orgaActions`) : jamais par le modèle.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Chantier, ChantierStatus, EngineFacts, Levels } from '../types'
import { LEVELS_DEFAULT, START_SESSION_TOOL, level1Rule, levelOf, mainRule, modelFor, nextModel, sessionModel, upsertChantier } from './autonomie'
import { SYSTEM_TITLES, isSystemTurn, turnTitle } from './deck-lib'
import { clip } from './lib'
import { isBlank } from './reliability'
import { tr } from './i18n'
import { mergeStore, readStored } from './store-merge'

type Dollar = EngineInterface
type SpawnInput = {
  prompt: string
  model?: string
  parentAgentId?: string
  fork: boolean
  isTeammate?: true
  workflow?: unknown
  resume?: unknown
}

const autoAtom = atom({ plugin: 'orchestre', key: 'auto' } as const, false, { shape: 'orchestre-1' })
const levelsAtom = atom({ plugin: 'orchestre', key: 'levels' } as const, { ...LEVELS_DEFAULT } as Levels, { shape: 'orchestre-1' })
const factsAtom = atom({ plugin: 'orchestre', key: 'facts' } as const, {} as EngineFacts, { shape: 'orchestre-1' })
const chantiersAtom = atom({ plugin: 'orchestre', key: 'chantiers' } as const, [] as Chantier[], { shape: 'orchestre-1' })

const STORE_KEY = 'chantiers'
const LEVELS_KEY = 'levels'
const SYNC_MS = 10_000 // relecture du tableau partagé (les autres sessions y écrivent)
const TITLE_MAX = 60
/** Profondeur à partir de laquelle un sous-agent peut lancer ses propres sous-agents (niveau 2). */
const DEPTH_FOR_LEVEL2 = 2

let sid = 'session'
let syncTimer: { cancel: () => void } | undefined

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export type Orga = { auto: boolean; levels: Levels; facts: EngineFacts; chantiers: Chantier[]; self: string }

export const selfId = () => `session:${sid}`

export async function loadOrga($: Dollar): Promise<Orga> {
  return {
    auto: await read($, autoAtom),
    levels: await read($, levelsAtom),
    facts: await read($, factsAtom),
    chantiers: await read($, chantiersAtom),
    self: selfId(),
  }
}

export async function isAutoOn($: Dollar): Promise<boolean> {
  return read($, autoAtom)
}

function storedChantiers($: Dollar): Promise<Chantier[]> {
  return readStored($, STORE_KEY, [] as Chantier[])
}

/** Relit le tableau juste avant d'écrire (`mergeStore`) : une autre session ne perd pas son chantier. */
async function writeChantier($: Dollar, id: string, patch: (c: Chantier | undefined, now: number) => Chantier | undefined) {
  const now = await $.clock.now()
  const out = await mergeStore(
    $,
    STORE_KEY,
    list => {
      const next = patch(list.find(c => c.id === id), now)
      return next ? upsertChantier(list, next, now) : list.filter(c => c.id !== id)
    },
    [] as Chantier[],
  )
  await update($, chantiersAtom, () => out)
}

/** Niveaux modifiés : relus puis réécrits, l'atome suit la valeur fusionnée. */
async function writeLevels($: Dollar, change: (cur: Levels) => Levels) {
  const out = await mergeStore($, LEVELS_KEY, (s: Partial<Levels>) => change({ ...LEVELS_DEFAULT, ...s }), { ...LEVELS_DEFAULT } as Levels)
  await update($, levelsAtom, () => out)
}

/** Met à jour le chantier de cette session (titre, statut, plan), le crée au besoin. */
export async function markSelf($: Dollar, patch: Partial<Chantier>) {
  await writeChantier($, selfId(), (c, now) => ({
    id: selfId(),
    title: c?.title ?? 'Session',
    status: c?.status ?? 'en-cours',
    session: sid,
    start: c?.start ?? now,
    ...c,
    ...patch,
    at: now,
  }))
}

/** Relit ce que les autres sessions écrivent : tableau des chantiers et niveaux (modèle imposé). */
async function syncShared($: Dollar) {
  try {
    const [list, levels] = await Promise.all([storedChantiers($), readStored($, LEVELS_KEY, {} as Partial<Levels>)])
    await update($, chantiersAtom, () => list)
    await update($, levelsAtom, cur => (sameJson(cur, { ...cur, ...levels }) ? cur : { ...LEVELS_DEFAULT, ...levels }))
  } catch (err) {
    $.ui.log(`orchestre : tableau des chantiers illisible (${String(err)})`, { to: 'debug' })
  }
}

async function readFacts($: Dollar): Promise<EngineFacts> {
  const facts: { mainModel?: string; depth?: number } = {}
  try {
    facts.mainModel = await $.session.model()
  } catch (err) {
    $.ui.log(`orchestre : modèle principal inconnu (${String(err)})`, { to: 'debug' })
  }
  try {
    facts.depth = (await $.agent.limits()).depth
  } catch (err) {
    $.ui.log(`orchestre : profondeur de délégation inconnue (${String(err)})`, { to: 'debug' })
  }
  return facts
}

/** Ce que les boutons de l'organisation déclenchent. `launch` démarre le pilote sur une tâche. */
export function orgaActions($: Dollar, launch: (task: string) => Promise<unknown>) {
  return {
  toggleAuto: async () => {
    const isOn = !(await read($, autoAtom))
    await update($, autoAtom, () => isOn)
    $.ui.toast(
      isOn
        ? tr('Mode autonome : la garde ne pose plus de question (commandes destructrices refusées).', 'Autonomous mode: the guard no longer asks (destructive commands refused).')
        : tr('Mode autonome coupé : la garde demande de nouveau.', 'Autonomous mode off: the guard asks again.'),
    )
  },
  toggleLevels: () => writeLevels($, cur => ({ ...cur, isOn: !cur.isOn })),
  cycleLevel: (level: 1 | 2) =>
    writeLevels($, cur => (level === 1 ? { ...cur, n1: nextModel(1, cur.n1) } : { ...cur, n2: nextModel(2, cur.n2) })),
  addChantier: async (title: string) => {
    const text = title.trim()
    if (!text) return
    const id = `c:${await $.clock.now()}`
    await writeChantier($, id, (_c, now) => ({ id, title: clip(text, TITLE_MAX), plan: text, status: 'a-definir', at: now }))
  },
  setChantier: (id: string, status: ChantierStatus) =>
    writeChantier($, id, (c, now) => (c ? { ...c, status, at: now, end: status === 'fini' ? now : c.end } : undefined)),
  removeChantier: (id: string) => writeChantier($, id, () => undefined),
  /** Lance un chantier dans cette session : pilote activé, tâche (et plan) envoyés en cadrage. */
  launchChantier: async (id: string) => {
    const c = (await storedChantiers($)).find(x => x.id === id)
    if (!c) return
    const task = c.status === 'planifie' && c.plan ? `${c.title}\n\n${tr('Plan déjà validé :', 'Plan already approved:')}\n${c.plan}` : c.plan ?? c.title
    try {
      await launch(task)
    } catch (err) {
      // Lancement raté : le chantier reste dans le tableau, la personne peut recommencer.
      $.ui.log(`orchestre : chantier non lancé (${String(err)})`, { to: 'debug' })
      $.ui.toast(tr('Lancement impossible : le chantier est conservé.', 'Launch failed: the workstream is kept.'))
      return
    }
    await writeChantier($, id, () => undefined)
    await markSelf($, { title: c.title, plan: c.plan, status: 'en-cours' })
  },
  }
}

export type OrgaActions = ReturnType<typeof orgaActions>

/** Démarrage de session (appelé par le `session.start` de register.tsx). */
export async function startOrga($: Dollar) {
  try {
    sid = (await $.session.id()).slice(0, 8)
    syncTimer?.cancel() // session.start rejoué : pas de minuterie doublée
    const stored = await readStored($, LEVELS_KEY, {} as Partial<Levels>)
    await update($, levelsAtom, cur => (isBlank(cur, LEVELS_DEFAULT) ? { ...LEVELS_DEFAULT, ...stored } : cur))
    void readFacts($).then(f => update($, factsAtom, () => f))
    await syncShared($)
    syncTimer = $.clock.every(SYNC_MS, () => void syncShared($))
  } catch (err) {
    $.ui.log(`orchestre : organisation non démarrée (${String(err)})`, { to: 'debug' })
  }
}

/**
 * Lancement d'un agent (appelé par l'`agent.spawn` de register.tsx) : modèle imposé par niveau ; le
 * niveau 1 reçoit sa consigne d'orchestration si la profondeur permet le niveau 2.
 */
export async function withLevel<E extends SpawnInput>($: Dollar, e: E): Promise<E> {
  const levels = await read($, levelsAtom)
  if (!levels.isOn || e.fork || e.isTeammate || e.workflow || e.resume) return e
  const level = levelOf(e.parentAgentId)
  const model = modelFor(levels, level, e.prompt, e.model)
  const depth = (await read($, factsAtom)).depth ?? 1
  const prompt = level === 1 && depth >= DEPTH_FOR_LEVEL2 ? `${e.prompt}\n${level1Rule()}` : e.prompt
  return { ...e, model, prompt }
}

/** Lancement d'une sous-session (start_session) : modèle ramené à Sonnet ou Haiku, jamais Opus. */
export async function withSessionModel<E extends { tool: string }>($: Dollar, e: E): Promise<E> {
  if (e.tool !== START_SESSION_TOOL) return e
  const input = e as unknown as { model?: unknown; prompt?: unknown; title?: unknown }
  const model = sessionModel(await read($, levelsAtom), input)
  return model && model !== input.model ? { ...e, model } : e
}

/** Consigne de niveau 0 pour le prompt système (vide quand les niveaux sont coupés). */
export async function orgaSections($: Dollar) {
  return (await read($, levelsAtom)).isOn ? [{ id: 'orchestre:niveaux', text: mainRule(), scope: 'session' as const }] : []
}

/** Début d'un tour principal : le chantier de la session est créé (titre tiré du message) ou rafraîchi. */
export async function onMainTurn($: Dollar, text: string) {
  try {
    const own = (await read($, chantiersAtom)).find(c => c.id === selfId())
    // Le titre vient du premier vrai message de la personne, jamais d'une notification ou d'un rappel.
    const hasTitle = own?.title && own.title !== 'Session' && !SYSTEM_TITLES.includes(own.title)
    const title = hasTitle ? own.title : isSystemTurn(text) ? 'Session' : clip(turnTitle(text) || 'Session', TITLE_MAX)
    await markSelf($, { title, status: own?.status === 'fini' || !own ? 'en-cours' : own.status })
  } catch (err) {
    $.ui.log(`orchestre : chantier de la session non enregistré (${String(err)})`, { to: 'debug' })
  }
}
