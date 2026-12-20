/**
 * Orchestre : le moteur unique du mod (le dessin vit dans views.tsx et deck-views.tsx).
 *
 * Il regroupe deux familles de fonctions :
 *  - tableau de bord multi-agents : agents (`recs`), usage, file de validation, panneau, persistance ;
 *  - bandeau au-dessus de la saisie (ex-cockpit) : tours, CAP (pistes de relance), RELAIS, STYLO,
 *    roue dentée et animation. Aucun sondage en double : les sous-agents du FIL viennent de `recs`
 *    et la jauge de `limits`/`ctx`/`cost`, tous alimentés par le seul `refresh` (2 s).
 */
import { atom, read, update } from 'claude-code'
import type { Atom, EngineInterface, Register } from 'claude-code'

import type { Cap, ChantierStatus, Contract, Ctx, Deck, Exchange, FeatureKey, Features, Limit, Pilote, ProjectView, Rec, Relay, Req, Sample, Status, TurnRow, UiState } from '../types'
import {
  CONTINUE_DELAY_MS,
  MAX_ATTEMPTS,
  addReason,
  launchOptions,
  PILOTE_OFF,
  PILOTE_TOOL,
  PILOTE_TOOL_FULL,
  toolDescription,
  toolSchema,
  applyLaunch,
  applyReport,
  ciStatus,
  classify,
  continueMessage,
  isAutonomous,
  onTurnEnd,
  cadrageRule,
} from './pilote-lib'
import { contractViolation, pauseForContract, type Violation } from './contract-check'
import { deployPreflight,invalidateProof, isProofCommand, isSuccess, launchQuestion, proofCheck, redoCi, repoFacts, withProof } from './pilote-checks'
import type { Report } from './pilote-lib'
import {
  DEFAULT_FEATURES,
  FLASH_MS,
  RELAY_MAX,
  RELAY_MIN,
  cacheReadPct,
  handoffPrompt,
  improvePrompt,
  pruneRows,
  relayFileName,
  resumeMessage,
  capTracks,
  turnTitle,
} from './deck-lib'
import {
  KEEP_DONE,
  PROJECT_FILE,
  promptRule,
  SAMPLE_EVERY,
  clip,
  ctxPercent,
  describeCall,
  familyOf,
  isFinished,
  isSensitive,
  MAX_DONE,
  mapStatus,
  parsePatterns,
  ruleKey,
  refusalPresets,
  pruneDone,
  pruneHistory,
} from './lib'
import { jaugeText } from './deck-views'
import { band, hint, modes, pane } from './views'
import { checkSandboxForAuto, setRequireSandbox } from './sandbox'
import { modelUsage } from './calibrage'
import { isAutoOn, loadOrga, markSelf, onMainTurn, orgaActions, orgaSections, selfId, startOrga, withLevel, withSessionModel, claimAutoInheritance, withAutoInheritance } from './orga'
import { readRegistre, summarize, verifyChain } from './registre'
import { cleanCostly, noteCommand, noteDeployHead, recordApproved, recordEvaluation, recordFailedPause, releaseBody, resetCommands, takeDeployHead, writeReleased } from './pilote-registre'
import { askRating, confirmDeploy, detectLinter, isOwnQuestion } from './qualite'
import { checkBudget, parseBudget } from './budget'
import { registreWriteDenial } from './registre-garde'
import type { Actions, Data } from './tab-types'
import { pickLang, setLang, tr } from './i18n'
import { mergeStore, readStored, removeById, upsertById } from './store-merge'
import { alertKey, closeOrphanTurns, isBlank, isMarkedInterrupted, sameModel } from './reliability'

// Valeurs lues par le dessin. Change l'étiquette `shape` quand la forme d'une valeur change.
const recsAtom = atom({ plugin: 'orchestre', key: 'recs' } as const, [] as Rec[], { shape: 'orchestre-1' })
const queueAtom = atom({ plugin: 'orchestre', key: 'queue' } as const, [] as Req[], { shape: 'orchestre-1' })
const decisionsAtom = atom({ plugin: 'orchestre', key: 'decisions' } as const, [] as Req[], { shape: 'orchestre-1' })
const historyAtom = atom({ plugin: 'orchestre', key: 'history' } as const, [] as Sample[], { shape: 'orchestre-1' })
const limitsAtom = atom({ plugin: 'orchestre', key: 'limits' } as const, [] as Limit[], { shape: 'orchestre-1' })
const costAtom = atom({ plugin: 'orchestre', key: 'cost' } as const, 0, { shape: 'orchestre-1' })
const ctxAtom = atom({ plugin: 'orchestre', key: 'ctx' } as const, { window: 0 } as Ctx, { shape: 'orchestre-1' })
const exchangeAtom = atom({ plugin: 'orchestre', key: 'exchange' } as const, {} as Exchange, { shape: 'orchestre-1' })
const nowAtom = atom({ plugin: 'orchestre', key: 'now' } as const, 0, { shape: 'orchestre-1' })
const blinkAtom = atom({ plugin: 'orchestre', key: 'blink' } as const, false, { shape: 'orchestre-1' })
const projectAtom = atom({ plugin: 'orchestre', key: 'project' } as const, { text: '', mtime: 0 } as ProjectView, { shape: 'orchestre-1' })
const uiAtom = atom(
  { plugin: 'orchestre', key: 'ui' } as const,
  { isOpen: false, tab: 'chantiers', expanded: [], collapsed: [] } as UiState,
  { shape: 'orchestre-1' },
)
// Bandeau (ex-cockpit).
const turnsAtom = atom({ plugin: 'orchestre', key: 'turns' } as const, [] as TurnRow[], { shape: 'orchestre-1' })
const featuresAtom = atom({ plugin: 'orchestre', key: 'features' } as const, { ...DEFAULT_FEATURES } as Features, {
  shape: 'orchestre-1',
})
const capAtom = atom({ plugin: 'orchestre', key: 'cap' } as const, { suggestions: [], isHidden: true } as Cap, {
  shape: 'orchestre-1',
})
const relayAtom = atom({ plugin: 'orchestre', key: 'relay' } as const, { status: 'idle' } as Relay, {
  shape: 'orchestre-1',
})
const deckAtom = atom(
  { plugin: 'orchestre', key: 'deck' } as const,
  { isGearOpen: false, isCapFolded: false, dismissed: [] } as Deck,
  { shape: 'orchestre-1' },
)
const phaseAtom = atom({ plugin: 'orchestre', key: 'phase' } as const, 0, { shape: 'orchestre-1' })
// Pilote automatique : propre à la session, jamais écrit dans $.store.
const piloteAtom = atom({ plugin: 'orchestre', key: 'pilote' } as const, { ...PILOTE_OFF } as Pilote, { shape: 'orchestre-1' })

/** Lit tous les atomes d'un coup : c'est l'unique entrée du dessin. */
async function load($: EngineInterface): Promise<Data> {
  const [turns, features, cap, relay, deck, phase, recs, queue, decisions, history, limits, cost, ctx, exchange, now, ui, project, blink, pilote, orga] =
    await Promise.all([
      read($, turnsAtom),
      read($, featuresAtom),
      read($, capAtom),
      read($, relayAtom),
      read($, deckAtom),
      read($, phaseAtom),
      read($, recsAtom),
      read($, queueAtom),
      read($, decisionsAtom),
      read($, historyAtom),
      read($, limitsAtom),
      read($, costAtom),
      read($, ctxAtom),
      read($, exchangeAtom),
      read($, nowAtom),
      read($, uiAtom),
      read($, projectAtom),
      read($, blinkAtom),
      read($, piloteAtom),
      loadOrga($),
    ])
  return {
    turns,
    features: features as unknown as Features,
    cap,
    relay,
    deck,
    phase,
    recs,
    queue,
    decisions,
    history,
    limits,
    cost,
    ctx,
    exchange,
    now,
    ui,
    project,
    blink,
    session,
    pilote,
    orga,
  }
}

const PANE = 'orchestre'
const TICK_MS = 2000
const PROJECT_EVERY = 5 // ticks : 10 s
const THRESHOLDS = [80, 95] as const
const MAX_DECISIONS = 200
const ALERTED_MAX = 50
const ANIMATE_MS = 500 // rythme de l'animation du FIL
const TURN_TITLE_MAX = 40
const AUTO_RELAY_REARM_GAP = 5 // points sous le seuil avant de réarmer le relais automatique
const FINISH_DELAY_MS = 300 // laisse le tour se refermer avant de vider la conversation
const FILL_DELAY_MS = 500 // attente après /clear avant de pré-remplir la reprise
const RELAY_COMMAND = 'relais'
const TASK_MAX = 300 // `Rec.task` : début du prompt du sous-agent, pas le prompt entier
const NOW_EVERY = 5 // ticks : au repos, l'horloge affichée ne bouge que toutes les 10 s

type Dollar = EngineInterface
type Info = Awaited<ReturnType<Dollar['agent']['list']>>[number]

// État propre au module : repart à zéro à chaque rechargement (le reste vit dans $.state et $.store).
const asking = new Set<string>() // ids des demandes dont la question native est en cours
const tasks = new Map<string, string>()
/** Dernier outil appelé par chaque sous-agent (id moteur → nom d'outil), pour sa bande dans le FIL. */
const agentTools = new Map<string, string>()
const seen = new Map<string, Status>()
let known = new Map<string, Rec>()
let alerted = new Set<string>()
let session = 'session'
let root = ''
let tick = 0
let lastSample = 0
let isBusy = false
let patterns: RegExp[] = []
// Bandeau : état de la boucle principale.
let isTurnRunning = false
let toolsThisTurn: string[] = []
let lastPrompt = ''
let otherText = '' // champ « Autre » de la carte CAP
let currentTurnId = '' // tour de la boucle principale en cours
let relayAwaiting: string | undefined // fichier de relais attendu à la fin du tour de passation
let relayTurnId: string | undefined // tour de passation (le premier tour lancé après la demande)
let timers: { cancel: () => void }[] = [] // minuteries du mod : annulées si session.start est rejoué
let isPersistWarned = false
let autoFired = false // le relais automatique a déjà été lancé
let hasReportedThisTurn = false // le modèle a appelé l'outil pilote pendant ce tour
const PILOTE_COMMAND = 'pilote'
const REGISTRE_COMMAND = 'registre'
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
let isRetryingRelease = false // une seule relance de l'entrée `released` en attente à la fois
let confirmBeforeProd = false // option du mod : confirmation avant chaque déploiement du pilote
let budgetUsd = 0 // option du mod : budget en dollars (0 = aucune alerte)

// ponytail: sons coupés à la demande de l'utilisateur ; remettre `$.audio.play({ asset: `sounds/${name}.wav` })` pour les rétablir.
const ding = (_$: Dollar, _name: 'ok' | 'fail' | 'ask' | 'alert' | 'done'): Promise<void> => Promise.resolve()

/** Écriture refusée : journal à chaque fois, et un toast une seule fois par chargement du mod. */
const warnPersist = ($: Dollar, key: string, err: unknown) => {
  $.ui.log(`orchestre : écriture de « ${key} » impossible (${String(err)})`, { to: 'debug' })
  if (isPersistWarned) return
  isPersistWarned = true
  $.ui.toast(tr('Orchestre : enregistrement impossible, l’historique risque de se perdre.', 'Orchestre: saving failed, the history may be lost.'), { timeoutMs: 8000 })
}

/** Fusionne dans `$.store` (relecture juste avant l'écriture) sans jamais faire échouer l'appelant. */
const mergePersist = async <T,>($: Dollar, key: string, fn: (current: T) => T, empty: T): Promise<T | undefined> => {
  try {
    return await mergeStore($, key, fn, empty)
  } catch (err) {
    warnPersist($, key, err)
    return undefined
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// ---- usage -----------------------------------------------------------------

const pctOf = (l: readonly Limit[], kind: string) => l.find(x => x.kind === kind)?.pct ?? 0

const checkAlerts = async ($: Dollar, limits: readonly Limit[]) => {
  for (const l of limits) {
    if (l.kind !== 'five_hour' && l.kind !== 'seven_day') continue
    for (const t of THRESHOLDS) {
      const key = alertKey(l.kind, t, l.resetsAt)
      if (l.pct < t || alerted.has(key)) continue
      alerted = new Set([...alerted, key])
      if (!(await claimAlert($, key))) continue // une autre session l'a déjà signalée
      const name = l.kind === 'five_hour' ? tr('fenêtre de 5 h', '5-hour window') : tr('fenêtre hebdomadaire', 'weekly window')
      $.ui.toast(tr(`Usage ${name} : ${Math.round(l.pct)} % (seuil ${t} %)`, `Usage, ${name}: ${Math.round(l.pct)}% (threshold ${t}%)`), { timeoutMs: 8000 })
      void ding($, 'alert')
    }
  }
}

/** Inscrit l'alerte dans le stockage commun ; faux si une autre session l'y avait déjà mise. */
const claimAlert = async ($: Dollar, key: string): Promise<boolean> => {
  let isNew = true
  const out = await mergePersist($, 'alerted', (s: string[]) => {
    isNew = !s.includes(key)
    return isNew ? [...s, key].slice(-ALERTED_MAX) : s
  }, [] as string[])
  return out === undefined || isNew // stockage en panne : mieux vaut une alerte en double qu'aucune
}

const sample = async ($: Dollar, at: number, limits: readonly Limit[]) => {
  if (at - lastSample < SAMPLE_EVERY || limits.length === 0) return
  lastSample = at
  const s: Sample = { at, five: pctOf(limits, 'five_hour'), week: pctOf(limits, 'seven_day') }
  const next = await mergePersist($, 'history', (h: Sample[]) => pruneHistory([...h.filter(x => x.at !== s.at), s].sort((a, b) => a.at - b.at), at), [] as Sample[])
  await update($, historyAtom, () => next ?? pruneHistory([s], at))
}

// ---- agents ------------------------------------------------------------------

const toRec = (a: Info, at: number, pending: ReadonlySet<string>): Rec => {
  const id = `${session}:${a.id}`
  const prev = known.get(id)
  const status = mapStatus(a.status, pending.has(a.id))
  const u = a.usage ?? []
  const tokens = u.length
    ? u.reduce((n, x) => n + x.input_tokens + x.output_tokens + x.cache_creation_input_tokens, 0)
    : a.tokenCount
  return {
    id,
    session,
    parentId: a.parentId ? `${session}:${a.parentId}` : undefined,
    name: a.name ?? a.description,
    type: a.type,
    model: a.model ?? prev?.model,
    family: familyOf(a.model ?? prev?.model),
    task: clip(tasks.get(a.id) ?? prev?.task ?? a.description, TASK_MAX),
    status,
    startTime: a.startTime,
    endTime: isFinished(status) ? (prev?.endTime ?? at) : undefined,
    tokens,
    usd: a.cost?.usd ?? prev?.usd ?? 0,
    ctxPct: ctxPercent(a.tokenCount, a.contextWindowSize),
    // Le dernier outil appelé par l'agent (« Read ») d'abord, comme l'exemple ; sinon son libellé.
    activity: agentTools.get(a.id) ?? (clip((a.label ?? '').split('\n')[0] ?? '', 40) || prev?.activity),
  }
}

const saved = new Set<string>() // terminés déjà écrits dans $.store

const persistRecs = async ($: Dollar) => {
  const finished = [...known.values()].filter(r => isFinished(r.status))
  for (const r of finished) saved.add(r.id)
  const at = await $.clock.now()
  // Fusion par id avec ce que les autres sessions viennent d'écrire ; le plafond MAX_DONE vient de pruneDone.
  return mergePersist($, 'recs', (s: Rec[]) => pruneDone(upsertById(s, finished), at), [] as Rec[])
}

const loadProject = async ($: Dollar) => {
  const path = `${root}/${PROJECT_FILE}`
  const cur = await read($, projectAtom)
  const stat = await $.fs.stat(path).catch(() => undefined)
  if (!stat) {
    if (cur.error === undefined)
      await update($, projectAtom, () => ({ text: '', mtime: 0, error: tr(`${PROJECT_FILE} introuvable`, `${PROJECT_FILE} not found`) }))
    return
  }
  if (stat.mtimeMs === cur.mtime && cur.error === undefined) return
  const text = String(await $.fs.read(path))
  await update($, projectAtom, () => ({ text, mtime: stat.mtimeMs }))
}

const refresh = async ($: Dollar) => {
  void retryRelease($).catch(err => $.ui.log(`orchestre : livraison en attente non écrite (${String(err)})`, { to: 'debug' }))
  if (isBusy) return
  isBusy = true
  try {
    const [list, usage, at, queue] = await Promise.all([
      $.agent.list(),
      $.session.usage(),
      $.clock.now(),
      read($, queueAtom),
    ])
    // Demandes « pending » orphelines : après un rechargement du mod, `asking` repart vide alors que
    // l'atome de file survit. Plus personne ne répond à ces appels : on les retire (écriture seulement si besoin).
    // Une demande dont la question est en cours (id dans `asking`) n'est jamais purgée.
    const orphans = new Set(queue.filter(r => r.status === 'pending' && !asking.has(r.id)).map(r => r.id))
    if (orphans.size > 0) {
      await update($, queueAtom, q => q.filter(r => !(orphans.has(r.id) && r.status === 'pending' && !asking.has(r.id))))
    }
    const alive = queue.filter(r => !orphans.has(r.id))
    const pending = new Set(alive.filter(r => r.status === 'pending' && r.agentId).map(r => r.agentId!))
    const live = list.map(a => toRec(a, at, pending))
    const liveIds = new Set(live.map(r => r.id))
    // Un agent de cette session que le moteur a oublié sans le dire est terminé.
    const gone = [...known.values()]
      .filter(r => r.session === session && !liveIds.has(r.id) && !isFinished(r.status))
      .map((r): Rec => ({ ...r, status: 'done', endTime: at }))
    const merged = new Map(known)
    for (const r of [...live, ...gone]) merged.set(r.id, r)
    known = new Map(pruneDone([...merged.values()], at).map(r => [r.id, r]))

    let isNewlyDone = false
    for (const r of known.values()) {
      const before = seen.get(r.id)
      seen.set(r.id, r.status)
      if (isFinished(r.status) && before !== undefined && !isFinished(before)) {
        isNewlyDone = true
        void ding($, r.status === 'done' ? 'ok' : 'fail')
      }
    }

    const limits: Limit[] = usage.rateLimits.map(l => ({
      kind: l.kind,
      pct: l.percentUsed,
      resetsAt: l.resetsAt ? Date.parse(l.resetsAt) : undefined,
    }))
    // Rien n'est réécrit tant que la valeur ne change pas : au repos, le dessin n'est pas redemandé.
    const isLively = [...known.values()].some(r => !isFinished(r.status))
    const recsNow = [...known.values()].sort((a, b) => b.startTime - a.startTime)
    const ctxNow: Ctx = { tokens: usage.context.tokens, window: usage.context.window ?? 0, percent: usage.context.percent }
    if (!sameJson(await read($, recsAtom), recsNow)) await update($, recsAtom, () => recsNow)
    if (!sameJson(await read($, limitsAtom), limits)) await update($, limitsAtom, () => limits)
    if ((await read($, costAtom)) !== (usage.cost?.usd ?? 0)) await update($, costAtom, () => usage.cost?.usd ?? 0)
    if (!sameJson(await read($, ctxAtom), ctxNow)) await update($, ctxAtom, () => ctxNow)
    if (isLively || tick % NOW_EVERY === 0) await update($, nowAtom, () => at)
    await checkAutoRelay($, usage.context.percent ?? 0)
    if (alive.some(r => r.status === 'pending')) await update($, blinkAtom, b => !b)
    const isUnsaved = [...known.values()].some(r => isFinished(r.status) && !saved.has(r.id))
    if (isNewlyDone || gone.length > 0 || isUnsaved) await persistRecs($)
    await checkAlerts($, limits)
    await checkBudget({ budget: budgetUsd, session, recs: recsNow, sessionUsd: usage.cost?.usd ?? 0, toast: (t, o) => $.ui.toast(t, o), getPilote: () => read($, piloteAtom), setPilote: p => setPilote($, p) })
    await sample($, at, limits)
    tick += 1
    if (tick % PROJECT_EVERY === 1) await loadProject($)
  } catch (err) {
    $.ui.log(`orchestre : rafraîchissement impossible (${String(err)})`, { to: 'debug' })
  } finally {
    isBusy = false
  }
}

// ---- bandeau : tours, animation, relais ----------------------------------------------

const readFeatures = async ($: Dollar): Promise<Features> => (await read($, featuresAtom)) as unknown as Features

const setDeck = ($: Dollar, patch: Partial<Deck>) => update($, deckAtom, d => ({ ...d, ...patch }))
const setCap = ($: Dollar, patch: Partial<Cap>) => update($, capAtom, c => ({ ...c, ...patch }))

/**
 * Modifie les lignes de tours dans le stockage commun (relues juste avant, fusionnées par id), puis met
 * l'atome à jour : l'`action` posée par `tool.call` (atome seul) est gardée, jamais écrasée par le stockage.
 */
const mergeTurns = async ($: Dollar, fn: (rows: TurnRow[]) => TurnRow[]): Promise<TurnRow[]> => {
  const out = (await mergePersist($, 'turns', fn, [] as TurnRow[])) ?? fn(await read($, turnsAtom))
  await update($, turnsAtom, cur =>
    out.map(r => {
      const action = r.action ?? cur.find(c => c.id === r.id)?.action
      return action === undefined ? r : { ...r, action }
    }),
  )
  return out
}

/** Change les fonctions activées : la valeur est relue dans le stockage, puis l'atome suit. */
const changeFeatures = async ($: Dollar, fn: (cur: Features) => Features): Promise<Features> => {
  const out = await mergePersist($, 'features', (s: Partial<Features>) => fn({ ...DEFAULT_FEATURES, ...s }), { ...DEFAULT_FEATURES } as Features)
  const next = out ?? fn({ ...DEFAULT_FEATURES, ...(await readFeatures($)) })
  await update($, featuresAtom, () => next)
  return next
}

/** Fait passer un tour à `status` s'il tourne encore : fin, son (une seule fois), persistance. */
const finishTurn = async ($: Dollar, id: string, status: 'done' | 'failed') => {
  const at = await $.clock.now()
  let isRunning = false
  await mergeTurns($, rows => {
    // Un tour marqué « interrompu » à tort (rechargement) est rouvert et clos avec son vrai résultat.
    isRunning = rows.some(r => r.id === id && (r.status === 'running' || isMarkedInterrupted(r)))
    return isRunning ? rows.map(r => (r.id === id ? { ...r, status, end: at, action: r.status === 'running' ? r.action : undefined } : r)) : rows
  })
  if (isRunning) void ding($, status === 'done' ? 'done' : 'fail')
}

/** Animation du FIL : n'écrit que si une ligne tourne ou vient de finir (sinon, aucun redessin). */
const animate = async ($: Dollar) => {
  try {
    const [turns, at] = await Promise.all([read($, turnsAtom), $.clock.now()])
    const isLively =
      turns.some(r => r.status === 'running' || at - (r.end ?? 0) < FLASH_MS) ||
      [...known.values()].some(
        r => r.status === 'running' || r.status === 'waiting' || at - (r.endTime ?? 0) < FLASH_MS,
      )
    if (!isLively) return
    await update($, phaseAtom, p => p + 1)
    await update($, nowAtom, () => at)
  } catch (err) {
    $.ui.log(`orchestre : animation impossible (${String(err)})`, { to: 'debug' })
  }
}

/** Demande au modèle d'écrire le fichier de passation ; la suite se passe à la fin du tour. */
const startRelay = async ($: Dollar) => {
  const relay = await read($, relayAtom)
  if (relay.status === 'writing') return
  const file = relayFileName(await $.clock.now())
  relayAwaiting = file
  relayTurnId = undefined
  await update($, relayAtom, () => ({ status: 'writing' as const, file }))
  void $.prompt.submit({ text: handoffPrompt(file) })
}

/** Fin du tour d'écriture : vérifie le fichier, vide la conversation, pré-remplit la reprise. */
const finishRelay = async ($: Dollar) => {
  const file = relayAwaiting
  relayAwaiting = undefined
  relayTurnId = undefined
  if (!file) return
  try {
    if (!(await $.fs.exists(`${root}/${file}`))) {
      // Jamais de /clear sans fichier : la conversation reste intacte.
      const message = tr(`Fichier ${file} introuvable : conversation conservée.`, `File ${file} not found: conversation kept.`)
      await update($, relayAtom, () => ({ status: 'error' as const, file, message }))
      $.ui.toast(message)
      return
    }
    await $.command.run({ command: 'clear' })
    await $.clock.sleep(FILL_DELAY_MS)
    await $.prompt.fill({ text: resumeMessage(file), mode: 'replace' })
    await update($, relayAtom, () => ({ status: 'idle' as const, file }))
    $.ui.toast(tr(`Relais passé : ${file}`, `Handed over: ${file}`))
  } catch (err) {
    const message = tr(`Relais interrompu : ${String(err)}`, `Handover interrupted: ${String(err)}`)
    await update($, relayAtom, () => ({ status: 'error' as const, file, message }))
    $.ui.log(`orchestre : ${message}`, { to: 'debug' })
  }
}

/** Relais automatique : une seule fois au-delà du seuil, hors tour, puis réarmé sous `relayPct - 5`. */
const checkAutoRelay = async ($: Dollar, ctxPct: number) => {
  const features = await readFeatures($)
  if (ctxPct < features.relayPct - AUTO_RELAY_REARM_GAP) autoFired = false
  const relay = await read($, relayAtom)
  const isDue =
    features.relais &&
    features.autoRelay &&
    ctxPct >= features.relayPct &&
    !isTurnRunning &&
    relay.status === 'idle' &&
    !autoFired
  if (!isDue) return
  autoFired = true
  $.ui.toast(tr(`Contexte à ${Math.round(ctxPct)} % : relais automatique.`, `Context at ${Math.round(ctxPct)}%: automatic handover.`))
  await startRelay($)
}

/** Pistes de relance (CAP) : lues dans le dernier message de l'assistant. */
const proposeNextSteps = async ($: Dollar) => {
  const features = await readFeatures($)
  if (!features.cap) return
  const messages = await $.session.messages({ last: 2 })
  if (!Array.isArray(messages)) return
  const lastAssistant = messages.filter(m => m.role === 'assistant').at(-1)
  if (!lastAssistant) return
  await update($, capAtom, () => ({ suggestions: capTracks(), isHidden: false }))
}

// ---- demandes ----------------------------------------------------------------

const agentName = (agentId?: string) =>
  agentId ? (known.get(`${session}:${agentId}`)?.name ?? agentId.slice(0, 8)) : tr('session principale', 'main session')

/**
 * Clôt une demande : la retire de la file et l'inscrit dans l'historique des décisions (persisté).
 * Elle ne réveille personne : l'attente se fait dans `$.ui.ask`, pas dans une promesse interne.
 */
const decide = async ($: Dollar, id: string, patch: Partial<Req>) => {
  const at = await $.clock.now()
  const req = (await read($, queueAtom)).find(r => r.id === id)
  if (!req) return
  const done: Req = { ...req, ...patch, decidedAt: at }
  await update($, queueAtom, q => q.filter(r => r.id !== id))
  const all = await mergePersist($, 'decisions', (s: Req[]) => [done, ...s.filter(r => r.id !== id)].slice(0, MAX_DECISIONS), [] as Req[])
  await update($, decisionsAtom, cur => all ?? [done, ...cur].slice(0, MAX_DECISIONS))
  void refresh($)
}

/** Inscrit la demande dans la file (panneau + historique) et prévient l'utilisateur. */
const enqueue = async ($: Dollar, req: Omit<Req, 'at' | 'status' | 'session'>): Promise<void> => {
  const at = await $.clock.now()
  await update($, queueAtom, q => [...q, { ...req, at, status: 'pending' as const, session }])
  $.ui.toast(tr(`Approbation requise : ${req.agent} → ${req.tool}`, `Approval needed: ${req.agent} → ${req.tool}`), { timeoutMs: 8000 })
  void ding($, 'ask')
  void refresh($)
}

// ---- validation par la question native ---------------------------------------------

const allowed = new Set<string>() // règles « approuver pour la session » : repartent à zéro au rechargement

/** Choix de la question d'approbation, dans la langue en cours. */
const approvalOptions = () => ({
  approve: tr('Approuver', 'Approve'),
  session: tr('Approuver pour la session', 'Approve for this session'),
  deny: tr('Refuser', 'Refuse'),
  risky: tr('Trop risqué', 'Too risky'),
})
const ASK_HEADER = 'Validation' // pastille de la question (12 caractères au plus), même mot en anglais
const deniedDefault = () => tr("Refusé par l'utilisateur", 'Refused by the user')
const deniedClosed = () => tr('Question fermée sans réponse', 'Question closed without an answer')

/** Pose la question dans le dialogue natif de l'app : attente sans limite, hors du budget du crochet. */
async function askApproval($: Dollar, agent: string, tool: string, summary: string): Promise<string> {
  const o = approvalOptions()
  return $.ui.ask(tr(`${agent} veut lancer ${tool} :\n${summary}\nAutoriser ?`, `${agent} wants to run ${tool}:\n${summary}\nAllow it?`), {
    options: [o.approve, o.session, o.deny, o.risky],
    header: ASK_HEADER,
  })
}

/** Traduit la réponse du dialogue : « passe » ou « refus avec motif » (texte libre = motif). */
const interpret = (answer: string): { ok: boolean; reason?: string; isSession?: boolean } => {
  const text = answer.trim()
  const o = approvalOptions()
  const risky = refusalPresets().find(p => p.label === o.risky)
  const sep = tr(' : ', ': ')
  if (text === o.approve) return { ok: true }
  if (text === o.session) return { ok: true, isSession: true }
  if (text === o.deny || text === '') return { ok: false, reason: deniedDefault() }
  if (text === o.risky && risky) return { ok: false, reason: `${deniedDefault()}${sep}${risky.reason}` }
  return { ok: false, reason: `${deniedDefault()}${sep}${text}` }
}

// ---- actions des vues ----------------------------------------------------------

const actions = ($: Dollar): Actions => ({
  setTab: tab => update($, uiAtom, u => ({ ...u, tab })),
  toggle: (key, list) =>
    update($, uiAtom, u => ({
      ...u,
      [list]: u[list].includes(key) ? u[list].filter(k => k !== key) : [...u[list], key],
    })),
  askKill: id => update($, uiAtom, u => ({ ...u, confirmKill: id || undefined })),
  kill: async id => {
    await update($, uiAtom, u => ({ ...u, confirmKill: undefined }))
    const rec = known.get(id)
    if (!rec || rec.session !== session) return
    const ran = await $.tool.call({ tool: 'TaskStop', task_id: id.slice(id.indexOf(':') + 1) })
    if (ran.deny) $.ui.toast(`${tr('Arrêt refusé : ', 'Stop refused: ')}${clip(ran.deny, 80)}`)
    void refresh($)
  },
  purge: async () => {
    known = new Map([...known].filter(([, r]) => !isFinished(r.status)))
    saved.clear()
    await mergePersist($, 'recs', (s: Rec[]) => s.filter(r => !isFinished(r.status)), [] as Rec[])
    await update($, recsAtom, list => list.filter(r => !isFinished(r.status)))
  },

  // ---- bandeau (ex-cockpit) ----
  toggleGear: async () => {
    const { isGearOpen } = await read($, deckAtom)
    await setDeck($, { isGearOpen: !isGearOpen })
  },
  togglePilote: () => togglePilote($),
  pausePilote: () => pausePilote($),
  toggleDone: async () => {
    const { isDoneOpen } = await read($, deckAtom)
    await setDeck($, { isDoneOpen: !isDoneOpen })
  },
  /**
   * Active/désactive une fonction. NB : `validations` ne pilote plus aucune carte (la question native la
   * remplace) ; les appels sensibles restent toujours retenus par le crochet tool.call.
   */
  toggleFeature: async (key: FeatureKey) => {
    const next = await changeFeatures($, cur => ({ ...cur, [key]: !cur[key] }))
    if (key === 'cap' && !next.cap) await setCap($, { isHidden: true })
  },
  stepRelayPct: async delta => {
    // `delta` est le pas voulu (les boutons passent ±RELAY_STEP) ; le résultat reste dans la plage.
    await changeFeatures($, cur => ({ ...cur, relayPct: Math.min(RELAY_MAX, Math.max(RELAY_MIN, cur.relayPct + delta)) }))
  },
  // Une seule lecture et une seule écriture pour toute la liste : des appels parallèles perdraient des ids.
  dismissRows: async ids => {
    const { dismissed } = await read($, deckAtom)
    await setDeck($, { dismissed: [...new Set([...dismissed, ...ids])] })
    const gone = new Set(ids.filter(id => id.startsWith('turn:')))
    if (gone.size === 0) return
    await mergeTurns($, rows => removeById(rows, gone))
  },
  capPick: async text => {
    await setCap($, { isHidden: true })
    void $.prompt.submit({ text })
  },
  capHide: () => setCap($, { isHidden: true }),
  capFold: async () => {
    const { isCapFolded } = await read($, deckAtom)
    await setDeck($, { isCapFolded: !isCapFolded })
  },
  setOther: text => {
    otherText = text
  },
  capSend: async () => {
    const text = otherText.trim()
    if (!text) return
    otherText = ''
    await setCap($, { isHidden: true })
    void $.prompt.submit({ text })
  },
  improve: async () => {
    const { text } = await $.prompt.read()
    if (!text.trim()) {
      $.ui.toast(tr('Le champ est vide.', 'The input box is empty.'))
      return
    }
    const improved = improvePrompt(text)
    if (improved === text.trim()) {
      $.ui.toast(tr('Déjà structuré.', 'Already structured.'))
      return
    }
    await setDeck($, { lastDraft: text })
    const filled = await $.prompt.fill({ text: improved, mode: 'replace' })
    if (!filled.isFilled) $.ui.toast(tr("Le texte n'a pas pu être remplacé dans le champ.", 'The text could not be replaced in the input box.'))
  },
  undoDraft: async () => {
    const { lastDraft } = await read($, deckAtom)
    if (lastDraft === undefined) return
    await $.prompt.fill({ text: lastDraft, mode: 'replace' })
    await setDeck($, { lastDraft: undefined })
  },
  relay: () => startRelay($),
  ...withRating($, orgaActions($, task => launchTask($, task))),
})

// ---- démarrage ---------------------------------------------------------------------

const start = async ($: Dollar) => {
  // session.start rejoué (rechargement) : les minuteries précédentes sont arrêtées avant d'en créer d'autres.
  for (const t of timers) t.cancel()
  timers = []
  const at = await $.clock.now()
  session = (await $.session.id()).slice(0, 8)
  root = await $.session.root()
  const stored = await readStored($, 'recs', [] as Rec[])
  known = new Map(pruneDone(stored, at).map(r => [r.id, r]))
  saved.clear()
  for (const id of known.keys()) saved.add(id)
  const storedDecisions = await readStored($, 'decisions', [] as Req[])
  await update($, decisionsAtom, cur => (isBlank(cur) ? storedDecisions : cur)) // un atome survivant n'est écrasé que s'il est vide
  const history = pruneHistory(await readStored($, 'history', [] as Sample[]), at)
  await update($, historyAtom, cur => (isBlank(cur) ? history : cur))
  lastSample = history.at(-1)?.at ?? 0
  alerted = new Set(await readStored($, 'alerted', [] as string[]))
  const startRecs = [...known.values()].sort((a, b) => b.startTime - a.startTime)
  await update($, recsAtom, cur => (isBlank(cur) ? startRecs : cur))
  // Bandeau : fonctions activées (fusionnées avec les valeurs par défaut) et tours enregistrés.
  const storedFeatures = await readStored($, 'features', {} as Partial<Features>)
  const startFeatures = { ...DEFAULT_FEATURES, ...storedFeatures } as Features
  await update($, featuresAtom, cur => (isBlank(cur, DEFAULT_FEATURES) ? startFeatures : cur))
  // Tours « en cours » orphelins : ceux d'une autre session seulement s'ils sont anciens, et ceux de cette
  // session qui ne sont pas le tour courant. Écrits aussi dans le stockage, sinon ils y restent « running ».
  await mergeTurns($, rows => pruneRows(closeOrphanTurns(rows, session, currentTurnId, at), at))
  if (relayAwaiting === undefined && (await read($, relayAtom)).status === 'writing') {
    await update($, relayAtom, r => ({ ...r, status: 'idle' as const })) // passation abandonnée par un rechargement
  }
  await $.command.register({ name: 'orchestre', description: tr('Ouvre ou ferme le tableau de bord multi-agents', 'Opens or closes the multi-agent dashboard') })
  await $.command.register({
    name: RELAY_COMMAND,
    description: tr('Passe le relais : fichier de passation, conversation vidée, reprise pré-remplie', 'Hands over: handover file, conversation cleared, pick-up message pre-filled'),
  })
  await $.command.register({
    name: PILOTE_COMMAND,
    description: tr('Pilote automatique : cadrage par questions, puis tests locaux → CI → prod en autonomie', 'Automatic pilot: scoping through questions, then local tests → CI → production on its own'),
  })
  await $.command.register({
    name: REGISTRE_COMMAND,
    description: tr('Vérifie le registre des mises en prod (.orchestre/releases.jsonl) : chaîne, dernière livraison, notes', 'Checks the release register (.orchestre/releases.jsonl): chain, last release, ratings'),
  })
  timers = [$.clock.every(TICK_MS, () => void refresh($)), $.clock.every(ANIMATE_MS, () => void animate($))]
  void refresh($)
  // Après les minuteurs : un outil refusé (hôte qui n'en accepte pas) ne doit pas bloquer le reste du mod.
  try {
    await $.tool.register({ name: PILOTE_TOOL, description: toolDescription(), inputSchema: toolSchema(), isDeferred: false })
  } catch (err) {
    $.ui.log(`orchestre : outil du pilote non enregistré (${String(err)})`, { to: 'debug' })
  }
}

const toggleDashboard = async ($: Dollar) => {
  const { isOpen } = await read($, uiAtom)
  if (isOpen) {
    await $.ui.close({ id: PANE })
    await update($, uiAtom, u => ({ ...u, isOpen: false }))
    return tr('Tableau de bord fermé.', 'Dashboard closed.')
  }
  await $.ui.open({ id: PANE, title: 'Orchestre' })
  await update($, uiAtom, u => ({ ...u, isOpen: true }))
  void refresh($)
  return tr('Tableau de bord ouvert.', 'Dashboard opened.')
}

// ---- pilote ----------------------------------------------------------------------

const setPilote = ($: Dollar, next: Pilote) => update($, piloteAtom, () => next)

/** /pilote ou la pastille : active (phase de cadrage) ou désactive le pilote de cette session. */
const togglePilote = async ($: Dollar): Promise<string> => {
  const p = await read($, piloteAtom)
  const text = p.isOn
    ? tr('Pilote désactivé.', 'Pilot off.')
    : tr('Pilote activé : décrivez la tâche, Claude posera d’abord toutes ses questions de cadrage.', 'Pilot on: describe the task, and Claude will first ask all its scoping questions.')
  await setPilote($, p.isOn ? { ...PILOTE_OFF } : { ...PILOTE_OFF, isOn: true, note: tr('Cadrage : en attente de la tâche.', 'Scoping: waiting for the task.') })
  $.ui.toast(text)
  return text
}

/** Active le pilote (s'il ne l'est pas) puis envoie la tâche, qui part en cadrage. */
const launchTask = async ($: Dollar, task: string) => {
  const p = await read($, piloteAtom)
  if (!p.isOn) await togglePilote($)
  $.clock.after(FINISH_DELAY_MS, () => void $.prompt.submit({ text: task }))
}

/** Pause ou reprise ; une reprise en autonomie relance Claude sur l'étape en cours. */
const pausePilote = async ($: Dollar) => {
  const p = await read($, piloteAtom)
  if (!p.isOn || p.step === 'fini') return
  const next: Pilote = p.isPaused
    ? { ...p, isPaused: false, attempts: 0, idleTurns: 0, reasons: undefined, note: tr('Reprise.', 'Resumed.') }
    : { ...p, isPaused: true, note: tr('Mis en pause.', 'Paused.') }
  await setPilote($, next)
  if (isAutonomous(next) && !isTurnRunning) void $.prompt.submit({ text: continueMessage(next) })
}

let isLaunchAsking = false // un seul dialogue de feu vert à la fois

/** Feu vert demandé par le MOD (pas par le modèle) : la prod n'est autorisée que par la personne. */
async function askLaunch($: Dollar, plan: string, costly: readonly string[]): Promise<string | undefined> {
  const question = launchQuestion(plan, await repoFacts($), costly)
  try {
    return await $.ui.ask(question, { options: launchOptions(), header: tr('Pilote', 'Pilot') })
  } catch (err) {
    $.ui.log(`orchestre : feu vert du pilote non obtenu (${String(err)})`, { to: 'debug' })
    return undefined
  }
}

/** Transition atomique de l'atome `pilote` : `change` voit la valeur COURANTE (un `read` répété dans le même crochet resservirait l'ancienne) ; `undefined` = on laisse l'état tel quel. */
const transition = async <T extends { next: Pilote }>($: Dollar, change: (cur: Pilote) => T | undefined): Promise<{ from?: Pilote; out?: T }> => {
  const box: { from?: Pilote; out?: T } = {}
  await update($, piloteAtom, cur => {
    box.from = cur
    box.out = change(cur)
    return box.out?.next ?? cur
  })
  return box
}

/** Fin du cadrage : question de lancement, puis état COURANT revérifié (la personne a pu couper ou mettre en pause entre-temps). */
const serveLaunch = async ($: Dollar, plan: string, costly: readonly string[]): Promise<string> => {
  if (isLaunchAsking) return tr('Un dialogue de feu vert est déjà ouvert : attends la réponse de l’utilisateur.', 'A green-light dialog is already open: wait for the user’s answer.')
  isLaunchAsking = true // le verrou précède le contrôle (asynchrone) : un second appel ne passe pas entre-temps
  try {
    // Autonomie : le bac à sable de Claude Code doit être actif (option requireSandboxForAuto) ; refus avant toute question.
    const sandbox = await checkSandboxForAuto($)
    if (!sandbox.allowed) return sandbox.message ?? ''
    if (sandbox.warning) $.ui.toast(sandbox.warning)
    const answer = await askLaunch($, plan, costly)
    const baseSha = (await repoFacts($))?.head // HEAD au feu vert : départ de la différence git du contrat
    const { from, out } = await transition($, cur => (cur.isOn && !cur.isPaused && cur.step === 'cadrage' ? applyLaunch(cur, answer, baseSha) : undefined))
    if (!out) return tr('Pilote coupé, en pause ou sorti du cadrage pendant la question : feu vert abandonné, rien n’est lancé.', 'Pilot switched off, paused or out of scoping during the question: green light dropped, nothing started.')
    if (out.next !== from) hasReportedThisTurn = true
    if (out.next.step === 'tests') await registerApproval($, plan, costly, out.next.isProdAllowed, out.next.contract)
    if (answer === launchOptions()[3]) await markSelf($, { plan, status: 'planifie' })
    else if (out.next.step !== 'cadrage') await markSelf($, { plan, status: 'en-cours' })
    return out.text
  } finally {
    isLaunchAsking = false
  }
}

/** Vérification faite par le mod pour un rapport `ok` : CI lue avec gh, tests et prod d'après les preuves retenues. */
const checkReport = async ($: Dollar, p: Pilote, report: Report) => {
  if (report.statut !== 'ok' || report.etape !== p.step) return undefined
  if (report.etape === 'ci') return ciStatus($)
  if (report.etape === 'tests') return proofCheck(p, 'tests', await detectLinter($, root).catch(() => undefined)) // lint exigé si le projet a un linter
  return report.etape === 'prod' ? proofCheck(p, 'prod') : undefined
}

// ---- registre de mise en prod ---------------------------------------------------------

/** Feu vert accepté : entrée `approved`, dont le hash est gardé dans l'état du pilote (lien de l'entrée `released`). */
const registerApproval = async ($: Dollar, plan: string, costly: readonly string[], isProdAllowed: boolean, contract?: Contract) => {
  resetCommands()
  const hash = await recordApproved($, root, session, plan, costly, isProdAllowed, await repoFacts($), contract)
  const approvedAt = await $.clock.now()
  if (hash) await update($, piloteAtom, cur => ({ ...cur, approvedHash: hash, approvedAt }))
}

/** Prod acceptée : entrée `released` (preuves du pilote juste avant le rapport), puis la note humaine est demandée. */
const registerRelease = async ($: Dollar, from: Pilote) => {
  const ts = new Date(await $.clock.now()).toISOString()
  const body = releaseBody(ts, session, from, (await repoFacts($))?.head ?? '')
  const hash = await writeReleased($, root, body)
  // Écriture ratée : l'entrée (figée maintenant) attend dans l'état du pilote, la note aussi.
  await update($, piloteAtom, cur => (hash ? { ...cur, releasedHash: hash, pendingRelease: undefined } : { ...cur, pendingRelease: body }))
  if (hash) $.clock.after(FINISH_DELAY_MS, () => void rateWork($))
}

/** Au tick suivant (ou au prochain rapport) : réessaie l'entrée `released` en attente, puis demande la note. */
const retryRelease = async ($: Dollar) => {
  const pending = (await read($, piloteAtom)).pendingRelease
  if (!pending || isRetryingRelease) return
  isRetryingRelease = true
  try {
    const hash = await writeReleased($, root, pending, { isQuiet: true })
    if (!hash) return
    await update($, piloteAtom, cur => ({ ...cur, releasedHash: hash, pendingRelease: undefined }))
    $.ui.toast(tr('Registre de mise en prod : livraison enregistrée.', 'Release register: release recorded.'), { timeoutMs: 4000 })
    $.clock.after(FINISH_DELAY_MS, () => void rateWork($))
  } finally {
    isRetryingRelease = false
  }
}

/** Note humaine, une seule fois par chantier : liée à la livraison, ou à défaut au feu vert. Fermer le dialogue = ignorer. */
const rateWork = async ($: Dollar) => {
  // Pas de note tant que la livraison n'est pas écrite dans le registre (elle serait sans cible).
  const { from } = await transition($, cur => (cur.isRated || cur.pendingRelease ? undefined : { next: { ...cur, isRated: true } }))
  if (!from || from.isRated) return
  const ref = from.releasedHash ? { hash: from.releasedHash, kind: 'released' as const } : from.approvedHash ? { hash: from.approvedHash, kind: 'approved' as const } : undefined
  if (!ref) return
  const what = ref.kind === 'released' ? tr('La mise en prod est enregistrée.', 'The production release is recorded.') : tr('Chantier terminé.', 'Workstream finished.')
  const rating = await askRating($, what)
  if (!rating) return
  const now = await $.clock.now()
  const models = modelUsage(await read($, recsAtom), from.approvedAt ?? now, now, session) // modèles utilisés depuis le feu vert
  await recordEvaluation($, root, session, rating, ref, models)
}

/** Le bouton « Terminé » du tableau des chantiers demande aussi la note (chantier de cette session seulement). */
const withRating = <A extends { setChantier: (id: string, status: ChantierStatus) => Promise<unknown> }>($: Dollar, orga: A): A => ({
  ...orga,
  setChantier: async (id: string, status: ChantierStatus) => {
    await orga.setChantier(id, status)
    if (status === 'fini' && id === selfId()) $.clock.after(FINISH_DELAY_MS, () => void rateWork($))
  },
})

/** `/registre` : vérifie la chaîne et résume. */
const showRegistre = async ($: Dollar): Promise<string> => {
  try {
    return summarize(await verifyChain(await readRegistre($, root)))
  } catch (err) {
    return tr(`Registre illisible : ${String(err).slice(0, 160)}`, `Register unreadable: ${String(err).slice(0, 160)}`)
  }
}

/** Contrat du plan violé : pause immédiate, sans question à la personne ; la violation est inscrite au registre. */
const pauseOnContract = async ($: Dollar, p: Pilote, violation: Violation): Promise<string> => {
  const text = `${violation.note} ${tr('Arrête-toi et explique la situation à l’utilisateur, sans poser de question.', 'Stop and explain the situation to the user, without asking a question.')}`
  const { out } = await transition($, cur => (cur.isOn && !cur.isPaused && cur.step === p.step ? { next: pauseForContract(cur, violation), text } : undefined))
  if (!out) return tr('L’état du pilote a changé pendant la vérification : rien n’est changé, signale l’étape à nouveau.', 'The pilot state changed during the check: nothing was changed, report the step again.')
  hasReportedThisTurn = true
  ding($, 'alert')
  await recordFailedPause($, root, session, out.next, await repoFacts($))
  return out.text
}

/** L'outil `pilote` : fin du cadrage (feu vert) ou rapport d'étape (vérifié par le mod). Réservé à la session principale. */
const servePilote = async ($: Dollar, input: Record<string, unknown>): Promise<string> => {
  if (typeof input.agentId === 'string') return tr('L’outil pilote est réservé à la session principale : un sous-agent ne peut pas le piloter. Rien n’est changé.', 'The pilot tool is reserved for the main session: a subagent cannot drive it. Nothing was changed.')
  const p = await read($, piloteAtom)
  if (!p.isOn) return tr('Pilote inactif : continue normalement.', 'Pilot inactive: carry on as normal.')
  if (p.isPaused) return tr('Pilote en pause : rien n’est changé. Arrête-toi et explique la situation à l’utilisateur.', 'Pilot paused: nothing was changed. Stop and explain the situation to the user.')
  if (input.action === 'cadrage_fini') {
    if (p.step !== 'cadrage') return tr('Le cadrage est déjà terminé : continue l’exécution.', 'Scoping is already finished: carry on with the run.')
    return serveLaunch($, String(input.resume ?? ''), cleanCostly(input.decisions_couteuses))
  }
  const report: Report = {
    etape: input.etape as Report['etape'],
    statut: input.statut === 'echec' ? 'echec' : 'ok',
    resume: typeof input.resume === 'string' ? input.resume : undefined,
  }
  const violation = report.statut === 'ok' && report.etape === p.step ? await contractViolation($, p, p.step) : undefined
  if (violation) return pauseOnContract($, p, violation)
  const check = await checkReport($, p, report)
  const { from, out } = await transition($, cur => (cur.isOn && !cur.isPaused && cur.step === p.step ? applyReport(cur, report, check) : undefined))
  if (!out || !from) return tr('L’état du pilote a changé pendant la vérification : rien n’est changé, signale l’étape à nouveau.', 'The pilot state changed during the check: nothing was changed, report the step again.')
  if (out.next !== from) hasReportedThisTurn = true
  if (out.next.step === 'fini' && from.step !== 'fini') {
    ding($, 'done')
    await markSelf($, { status: 'fini', end: await $.clock.now() })
    if (from.step === 'prod') await registerRelease($, from)
  }
  if (out.next.isPaused && !from.isPaused) {
    ding($, 'alert')
    if (out.next.attempts >= MAX_ATTEMPTS) await recordFailedPause($, root, session, out.next, await repoFacts($))
  }
  return out.text
}

/** Commande Bash terminée : retient une commande de test ou de déploiement réussie pour l'étape en cours. */
const recordProof = async ($: Dollar, command: string, ok: boolean, output?: unknown) => {
  noteCommand(command, ok ? 'ok' : 'echec')
  if (ok && isProofCommand(command, root)) await update($, piloteAtom, cur => withProof(cur, command, ok, { output, root, head: takeDeployHead() }))
}

/**
 * Garde du pilote en autonomie : plus de question (AskUserQuestion refusée, appels sensibles passés sans
 * demander), SAUF les commandes destructrices (refusées) et les déploiements (seulement à l'étape prod,
 * prod autorisée au cadrage et CI constatée verte par le mod). Retourne `skip` pour sauter la question.
 */
const piloteGate = async ($: Dollar, tool: string, input: Record<string, unknown>): Promise<{ deny: string } | 'skip' | undefined> => {
  const p = await read($, piloteAtom)
  const isPiloting = isAutonomous(p)
  // Mode autonome (bouton de la personne, jamais du modèle) : mêmes règles que le pilote, sans le refus des questions.
  const isAuto = await isAutoOn($)
  // Le registre n'est pas modifiable par le modèle tant que le pilote est actif ou que le mode autonome tourne (lecture permise).
  const guarded = p.isOn || isAuto ? registreWriteDenial(tool, input) : undefined
  if (guarded) return { deny: guarded }
  if (!isPiloting && !isAuto) return undefined
  if (isPiloting && tool === 'AskUserQuestion' && !isOwnQuestion(input)) return { deny: tr('Pilote autonome : pas de question. Décide selon les réponses du cadrage.', 'Autonomous pilot: no questions. Decide based on the scoping answers.') }
  const command = tool === 'Bash' ? String(input.command ?? '') : ''
  const kind = classify(command)
  if (kind === 'destructive') return { deny: tr('Mode autonome : commande destructrice refusée. Trouve une autre voie.', 'Autonomous mode: destructive command refused. Find another way.') }
  if (kind === 'deploy' && !isPiloting) return { deny: tr('Mode autonome : déploiement seulement par le pilote (étape prod, CI verte).', 'Autonomous mode: deployment only through the pilot (production step, green CI).') }
  if (kind === 'deploy') {
    if (p.step !== 'prod' || !p.isProdAllowed) {
      return { deny: tr(`Pilote : déploiement refusé à l’étape « ${p.step} »${p.isProdAllowed ? '' : ' (prod non autorisée au cadrage)'}.`, `Pilot: deployment refused at the "${p.step}" step${p.isProdAllowed ? '' : ' (production not allowed at scoping)'}.`) }
    }
    const pre = await deployPreflight($, p, command)
    if (pre) {
      if (pre.redoCi) await update($, piloteAtom, cur => (cur.step === 'prod' ? redoCi(cur) : cur))
      return { deny: pre.deny }
    }
    const ci = await ciStatus($)
    if (!ci.ok) return { deny: tr(`Pilote : déploiement refusé, ${ci.detail}.`, `Pilot: deployment refused, ${ci.detail}.`) }
    noteDeployHead(p.ci?.sha ?? '') // la garde a vérifié HEAD = commit de la CI verte
    // Option confirmBeforeProd : la personne voit la commande exacte, même en autonomie.
    if (confirmBeforeProd) return (await confirmDeploy($, root, command, ci.evidence?.sha ?? p.ci?.sha ?? '', ci.evidence ?? p.ci)) ?? 'skip'
  }
  return 'skip'
}

/** Relance différée : l'état est relu, la personne a pu couper, pauser ou reprendre la main pendant le délai. */
const resumeAfterDelay = async ($: Dollar) => {
  const cur = await read($, piloteAtom)
  if (!isAutonomous(cur) || isTurnRunning) return
  await $.prompt.submit({ text: continueMessage(cur) })
}

/** Fin d'un tour : en autonomie, relance Claude sur l'étape en cours, ou met le pilote en pause. */
const continuePilote = async ($: Dollar, isAnswer: boolean): Promise<boolean> => {
  const p = await read($, piloteAtom)
  if (!p.isOn) return false
  const { next, shouldContinue } = onTurnEnd(p, isAnswer, hasReportedThisTurn)
  if (next !== p) await setPilote($, next)
  if (next.isPaused && !p.isPaused) $.ui.toast(`${tr('Pilote en pause : ', 'Pilot paused: ')}${next.note ?? ''}`)
  if (shouldContinue) $.clock.after(CONTINUE_DELAY_MS, () => void resumeAfterDelay($))
  return isAutonomous(p) || p.step === 'cadrage'
}

/**
 * Appel sensible : la demande est inscrite dans la file (historique, panneau), puis la décision vient de la
 * question native `$.ui.ask`. Cette attente ne consomme pas le budget du crochet (contrairement à une
 * promesse interne). Retourne un refus, ou undefined pour laisser passer.
 */
const gate = async ($: Dollar, id: string, tool: string, agentId: string | undefined, input: Record<string, unknown>) => {
  if (!isSensitive(tool, input, patterns)) return undefined
  const rule = ruleKey(tool, input)
  if (allowed.has(rule)) return undefined
  const agent = agentName(agentId)
  const summary = clip(describeCall(tool, input), 400)
  asking.add(id) // protège la demande de la purge des orphelines pendant la question
  try {
    await enqueue($, { id, kind: 'approval', rule, agentId, agent, tool, summary })
    let verdict: ReturnType<typeof interpret>
    try {
      verdict = interpret(await askApproval($, agent, tool, summary))
    } catch (err) {
      $.ui.log(`orchestre : question fermée (${String(err)})`, { to: 'debug' })
      verdict = { ok: false, reason: deniedClosed() } // dialogue fermé, ou mode -p sans personne
    }
    if (verdict.isSession) allowed.add(rule)
    await decide($, id, {
      status: verdict.ok ? 'approved' : 'denied',
      reason: verdict.isSession ? tr('approuvé pour la session', 'approved for this session') : verdict.reason,
    })
    return verdict.ok ? undefined : { deny: verdict.reason ?? deniedDefault() }
  } finally {
    asking.delete(id)
  }
}

/** Option `projectStateRule` (activée par défaut) : seule la valeur `false` la coupe. */
const isProjectRuleOn = (value: unknown) => value !== false && String(value ?? '').toLowerCase() !== 'false'

/**
 * Le prompt est-il celui de la session principale ? `prompt.compose` ne dit pas pour quel agent il compose :
 * on écarte les rendus de coéquipier et les modèles qui diffèrent de celui de la session (sous-agents d'un autre niveau).
 */
async function isMainPrompt($: Dollar, e: { model: string; traits: readonly string[] }): Promise<boolean> {
  if (e.traits.includes('teammate')) return false
  try {
    const sessionModel = await $.session.model()
    return sessionModel.trim() === '' || sameModel(e.model, sessionModel) // modèle de la session inconnu : la règle reste donnée
  } catch {
    return true // modèle de la session inconnu : la règle reste donnée
  }
}

export const register: Register = (on, options) => {
  patterns = parsePatterns(String(options?.sensitivePatterns ?? ''))
  setRequireSandbox(options?.requireSandboxForAuto)
  budgetUsd = parseBudget(options?.budgetUsd)
  confirmBeforeProd = options?.confirmBeforeProd === true || String(options?.confirmBeforeProd ?? '').toLowerCase() === 'true'

  on('session.start', async ($, e, next) => {
    let claudeLanguage: unknown
    try {
      claudeLanguage = (await $.settings.read()).language
    } catch (err) {
      $.ui.log(`orchestre : réglages illisibles (${String(err)})`, { to: 'debug' })
    }
    setLang(pickLang(options?.language, claudeLanguage))
    await start($)
    await startOrga($)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'orchestre' }, async $ => ({ text: await toggleDashboard($) }))

  // `/pilote` bascule ; `/pilote <tâche>` active le pilote puis envoie la tâche (cadrage joint au message).
  on('command.run', { command: PILOTE_COMMAND }, async ($, e) => {
    const task = (e.args ?? '').trim()
    if (!task) return { text: await togglePilote($) }
    await launchTask($, task)
    return { text: tr('Pilote activé : la tâche part en cadrage.', 'Pilot on: the task goes to scoping.') }
  }).catch(() => ({ text: tr('Pilote indisponible.', 'Pilot unavailable.') }))

  // L'outil du pilote : répondu ici, sans permission à demander (il ne touche que l'état du mod).
  on('tool.call', { tool: PILOTE_TOOL_FULL }, async ($, e) => ({
    result: await servePilote($, e as unknown as Record<string, unknown>),
  })).catch(() => ({
    result: tr('Pilote indisponible : continue normalement.', 'Pilot unavailable: carry on as normal.'),
  }))

  on('command.run', { command: REGISTRE_COMMAND }, async $ => ({ text: await showRegistre($) })).catch(() => ({ text: tr('Registre indisponible.', 'Register unavailable.') }))

  on('command.run', { command: RELAY_COMMAND }, async $ => {
    await startRelay($)

    return { text: tr('Relais lancé : le fichier de passation est en cours d’écriture.', 'Handover started: the handover file is being written.') }
  }).catch(() => ({ text: tr('Relais indisponible.', 'Handover unavailable.') }))

  // Tours de la boucle principale (les sous-agents passent par `recs`) : e.agentId absent.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      const at = await $.clock.now()
      isTurnRunning = true
      hasReportedThisTurn = false
      toolsThisTurn = []
      currentTurnId = e.turnId
      const row: TurnRow = {
        id: `turn:${e.turnId}`,
        title: clip(turnTitle(e.text || lastPrompt) || 'Tâche', TURN_TITLE_MAX),
        sub: 'conversation',
        status: 'running',
        start: at,
        session,
      }
      if (relayAwaiting && relayTurnId === undefined) relayTurnId = e.turnId // le premier tour après la demande écrit la passation
      await mergeTurns($, rows => pruneRows(upsertById(rows, [row]), at))
      await onMainTurn($, e.text || lastPrompt)
    } catch (err) {
      $.ui.log(`orchestre : début de tour non enregistré (${String(err)})`, { to: 'debug' })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    try {
      isTurnRunning = false
      const endedAt = await $.clock.now()
      await update($, exchangeAtom, x => ({ cachePct: cacheReadPct(e.usage) ?? x.cachePct, at: endedAt }))
      await finishTurn($, `turn:${e.turnId}`, e.reason === 'answer' ? 'done' : 'failed')
      const isPiloting = await continuePilote($, e.reason === 'answer')
      if (relayAwaiting && e.turnId === relayTurnId) {
        // Le tour d'écriture du relais vient de finir : la suite se joue hors de ce hook.
        $.clock.after(FINISH_DELAY_MS, () => void finishRelay($))
      } else if (!isPiloting) {
        await proposeNextSteps($)
      }
    } catch (err) {
      $.ui.log(`orchestre : fin de tour non traitée (${String(err)})`, { to: 'debug' })
    }

    return next(e)
  })

  on('prompt.submit', async ($, submitted, next) => {
    const e = { ...submitted, text: await claimAutoInheritance($, submitted.text) } // sous-session : héritage du mode autonome
    lastPrompt = e.text
    await setCap($, { isHidden: true })
    // Pilote en cadrage : la consigne accompagne le premier message (une section du prompt système
    // ne changerait qu'au fil suivant). Les consignes d'autonomie arrivent par les réponses de l'outil.
    const p = await read($, piloteAtom)
    if (p.isOn && p.step === 'cadrage' && !p.isBriefed && !p.isPaused) {
      await setPilote($, { ...p, isBriefed: true, note: tr('Cadrage : questions en cours.', 'Scoping: questions in progress.') })
      return next({ ...e, text: `${e.text}\n\n${cadrageRule()}` })
    }

    return next(e)
  }).catch(($, e, next) => next(e)) // le crochet échoue : le message part tel quel

  on('agent.spawn', async ($, e, next) => {
    const ran = await next(await withLevel($, e))
    if (ran.agentId) tasks.set(ran.agentId, clip(e.prompt, TASK_MAX))
    void refresh($)

    return ran
  }).catch(($, e, next) => next(e)) // sans niveaux ni suivi, le sous-agent part quand même

  on('agent.report', async ($, e, next) => {
    const ran = await next(e)
    void refresh($)

    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    // Bandeau : note l'outil de la boucle principale (sans jamais empêcher la suite).
    if (e.agentId === undefined) {
      try {
        toolsThisTurn = [...toolsThisTurn, e.tool]
        await update($, turnsAtom, ts => ts.map(r => (r.id === `turn:${currentTurnId}` ? { ...r, action: e.tool } : r)))
      } catch (err) {
        $.ui.log(`orchestre : outil non enregistré (${String(err)})`, { to: 'debug' })
      }
    } else {
      agentTools.set(e.agentId, e.tool)
    }
    const input = e as unknown as Record<string, unknown>
    // Pilote en autonomie : refus ou passage sans question ; sinon la garde habituelle.
    const pilot = await piloteGate($, e.tool, input)
    if (pilot && pilot !== 'skip') {
      if (e.tool === 'Bash') {
        noteCommand(String(input.command ?? ''), 'refusee')
        await update($, piloteAtom, cur => (isAutonomous(cur) ? { ...cur, reasons: addReason(cur.reasons, pilot.deny) } : cur))
      }
      return pilot
    }
    // AskUserQuestion n'est pas interceptée (hors pilote) : le dialogue natif s'affiche directement.
    const out = pilot === 'skip' ? undefined : await gate($, e.tool_use_id, e.tool, e.agentId, input)
    if (out) return out
    // Sous-session : le mod impose Sonnet ou Haiku (jamais Opus), comme pour les sous-agents.
    const ran = await next(await withAutoInheritance($, await withSessionModel($, e)))
    // Un fichier modifié pendant l'étape tests invalide les preuves de test et de lint déjà retenues.
    if (EDIT_TOOLS.has(e.tool) && isSuccess(ran)) await update($, piloteAtom, invalidateProof).catch(err => $.ui.log(`orchestre : preuve non invalidée (${String(err)})`, { to: 'debug' }))
    if (e.tool === 'Bash') await recordProof($, String(input.command ?? ''), isSuccess(ran), ran.text ?? ran.result).catch(err => $.ui.log(`orchestre : preuve du pilote non enregistrée (${String(err)})`, { to: 'debug' }))
    void refresh($)

    return ran
  }).catch(($, e, next) =>
    // Si le crochet échoue, le dialogue natif d'une question reste intact ; tout autre appel est refusé par sécurité.
    next.called || e.tool === 'AskUserQuestion' ? next(e) : { deny: tr('Validation indisponible : appel retenu par sécurité', 'Approval unavailable: call held back for safety') },
  )

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    // La règle de docs/etat-projet.md ne vaut que pour la session principale, jamais pour les sous-agents.
    const rule = isProjectRuleOn(options?.projectStateRule) && (await isMainPrompt($, e)) ? [{ id: 'orchestre:etat-projet', text: promptRule(), scope: 'session' as const }] : []

    return { ...r, sections: [...r.sections, ...rule, ...(await orgaSections($))] }
  }).catch(($, e, next) => next(e))

  // Un seul bandeau : le dessin décide quoi montrer (validations, jauge, fil, CAP, roue...).
  on('ui.render', { component: 'AbovePrompt' }, async ($, e) => band($, e, await load($), actions($)))

  // Ligne d'usage sous la saisie : le terminal n'accepte qu'un texte (`tail`), les autres surfaces une colonne.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const d = await load($)
    if (!d.features.jauge) return next(e)
    if (e.surface === 'terminal') return next({ ...e, props: { ...e.props, tail: jaugeText(d) } } as typeof e)

    return hint($, e, d, await next(e))
  })

  // Pastilles de fonctions (Cap, Fil, Jauge...) et ⚙ dans le pied de page, à côté du modèle.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => modes($, e, await load($), actions($), await next(e)))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => pane($, e, await load($), actions($)))
}
