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
import type { EngineInterface, Register } from 'claude-code'

import type { Cap, Ctx, Deck, Exchange, FeatureKey, Features, Limit, Pilote, ProjectView, Rec, Relay, Req, Sample, Status, TurnRow, UiState } from '../types'
import {
  CONTINUE_DELAY_MS,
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
  mapStatus,
  parsePatterns,
  ruleKey,
  refusalPresets,
  pruneDone,
  pruneHistory,
} from './lib'
import { jaugeText } from './deck-views'
import { band, hint, modes, pane } from './views'
import { isAutoOn, loadOrga, markSelf, onMainTurn, orgaActions, orgaSections, startOrga, withLevel } from './orga'
import type { Actions, Data } from './tab-types'
import { pickLang, setLang, tr } from './i18n'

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
  return {
    turns: await read($, turnsAtom),
    features: (await read($, featuresAtom)) as unknown as Features,
    cap: await read($, capAtom),
    relay: await read($, relayAtom),
    deck: await read($, deckAtom),
    phase: await read($, phaseAtom),
    recs: await read($, recsAtom),
    queue: await read($, queueAtom),
    decisions: await read($, decisionsAtom),
    history: await read($, historyAtom),
    limits: await read($, limitsAtom),
    cost: await read($, costAtom),
    ctx: await read($, ctxAtom),
    exchange: await read($, exchangeAtom),
    now: await read($, nowAtom),
    ui: await read($, uiAtom),
    project: await read($, projectAtom),
    blink: await read($, blinkAtom),
    session,
    pilote: await read($, piloteAtom),
    orga: await loadOrga($),
  }
}

const PANE = 'orchestre'
const TICK_MS = 2000
const PROJECT_EVERY = 5 // ticks : 10 s
const THRESHOLDS = [80, 95] as const
const MAX_DECISIONS = 200
const ANIMATE_MS = 500 // rythme de l'animation du FIL
const TURN_TITLE_MAX = 40
const AUTO_RELAY_REARM_GAP = 5 // points sous le seuil avant de réarmer le relais automatique
const FINISH_DELAY_MS = 300 // laisse le tour se refermer avant de vider la conversation
const FILL_DELAY_MS = 500 // attente après /clear avant de pré-remplir la reprise
const RELAY_COMMAND = 'relais'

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
let relayAwaiting: string | undefined // fichier de relais attendu à la fin du tour
let autoFired = false // le relais automatique a déjà été lancé
let hasReportedThisTurn = false // le modèle a appelé l'outil pilote pendant ce tour
const PILOTE_COMMAND = 'pilote'

// ponytail: sons coupés à la demande de l'utilisateur ; remettre `$.audio.play({ asset: `sounds/${name}.wav` })` pour les rétablir.
const ding = (_$: Dollar, _name: 'ok' | 'fail' | 'ask' | 'alert' | 'done'): Promise<void> => Promise.resolve()

const persist = async ($: Dollar, key: string, value: unknown) => {
  try {
    await $.store.set(key, value)
  } catch (err) {
    $.ui.log(`orchestre : écriture de « ${key} » impossible (${String(err)})`, { to: 'debug' })
  }
}

// ---- usage -----------------------------------------------------------------

const pctOf = (l: readonly Limit[], kind: string) => l.find(x => x.kind === kind)?.pct ?? 0

const checkAlerts = async ($: Dollar, limits: readonly Limit[]) => {
  for (const l of limits) {
    if (l.kind !== 'five_hour' && l.kind !== 'seven_day') continue
    for (const t of THRESHOLDS) {
      const key = `${l.kind}:${t}:${l.resetsAt ?? ''}`
      if (l.pct < t || alerted.has(key)) continue
      alerted = new Set([...alerted, key])
      const name = l.kind === 'five_hour' ? tr('fenêtre de 5 h', '5-hour window') : tr('fenêtre hebdomadaire', 'weekly window')
      $.ui.toast(tr(`Usage ${name} : ${Math.round(l.pct)} % (seuil ${t} %)`, `Usage, ${name}: ${Math.round(l.pct)}% (threshold ${t}%)`), { timeoutMs: 8000 })
      void ding($, 'alert')
      await persist($, 'alerted', [...alerted].slice(-50))
    }
  }
}

const sample = async ($: Dollar, at: number, limits: readonly Limit[]) => {
  if (at - lastSample < SAMPLE_EVERY || limits.length === 0) return
  lastSample = at
  const s: Sample = { at, five: pctOf(limits, 'five_hour'), week: pctOf(limits, 'seven_day') }
  const next = pruneHistory([...(await read($, historyAtom)), s], at)
  await update($, historyAtom, () => next)
  await persist($, 'history', next)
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
    task: tasks.get(a.id) ?? prev?.task ?? a.description,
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

const persistRecs = ($: Dollar) => {
  const finished = [...known.values()].filter(r => isFinished(r.status))
  for (const r of finished) saved.add(r.id)
  return persist($, 'recs', finished)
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
    await update($, recsAtom, () => [...known.values()].sort((a, b) => b.startTime - a.startTime))
    await update($, limitsAtom, () => limits)
    await update($, costAtom, () => usage.cost?.usd ?? 0)
    await update($, ctxAtom, () => ({
      tokens: usage.context.tokens,
      window: usage.context.window ?? 0,
      percent: usage.context.percent,
    }))
    await update($, nowAtom, () => at)
    await checkAutoRelay($, usage.context.percent ?? 0)
    if (alive.some(r => r.status === 'pending')) await update($, blinkAtom, b => !b)
    const isUnsaved = [...known.values()].some(r => isFinished(r.status) && !saved.has(r.id))
    if (isNewlyDone || gone.length > 0 || isUnsaved) await persistRecs($)
    await checkAlerts($, limits)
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

/** Remplace les lignes de tours (copie, jamais de mutation) et les enregistre. */
const saveTurns = async ($: Dollar, turns: TurnRow[]) => {
  await update($, turnsAtom, () => turns)
  await persist($, 'turns', turns)
}

/** Enregistre de nouvelles fonctions activées (atome + stockage). */
const saveFeatures = async ($: Dollar, next: Features) => {
  await update($, featuresAtom, () => next)
  await persist($, 'features', next)
}

/** Fait passer un tour à `status` s'il tourne encore : fin, son (une seule fois), persistance. */
const finishTurn = async ($: Dollar, id: string, status: 'done' | 'failed') => {
  const at = await $.clock.now()
  const turns = await read($, turnsAtom)
  const target = turns.find(r => r.id === id)
  if (!target || target.status !== 'running') return
  void ding($, status === 'done' ? 'done' : 'fail')
  await saveTurns($, turns.map(r => (r.id === id ? { ...r, status, end: at } : r)))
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
  await update($, relayAtom, () => ({ status: 'writing' as const, file }))
  void $.prompt.submit({ text: handoffPrompt(file) })
}

/** Fin du tour d'écriture : vérifie le fichier, vide la conversation, pré-remplit la reprise. */
const finishRelay = async ($: Dollar) => {
  const file = relayAwaiting
  relayAwaiting = undefined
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
  const all = [done, ...(await read($, decisionsAtom))].slice(0, MAX_DECISIONS)
  await update($, decisionsAtom, () => all)
  await persist($, 'decisions', all)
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
    await persistRecs($)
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
    const features = await readFeatures($)
    const next = { ...features, [key]: !features[key] }
    await saveFeatures($, next)
    if (key === 'cap' && !next.cap) await setCap($, { isHidden: true })
  },
  stepRelayPct: async delta => {
    const features = await readFeatures($)
    // `delta` est le pas voulu (les boutons passent ±RELAY_STEP) ; le résultat reste dans la plage.
    const relayPct = Math.min(RELAY_MAX, Math.max(RELAY_MIN, features.relayPct + delta))
    await saveFeatures($, { ...features, relayPct })
  },
  // Une seule lecture et une seule écriture pour toute la liste : des appels parallèles perdraient des ids.
  dismissRows: async ids => {
    const { dismissed } = await read($, deckAtom)
    await setDeck($, { dismissed: [...new Set([...dismissed, ...ids])] })
    const gone = new Set(ids.filter(id => id.startsWith('turn:')))
    if (gone.size === 0) return
    const turns = await read($, turnsAtom)
    await saveTurns($, turns.filter(r => !gone.has(r.id)))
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
  ...orgaActions($, task => launchTask($, task)),
})

// ---- démarrage ---------------------------------------------------------------------

const start = async ($: Dollar) => {
  const at = await $.clock.now()
  session = (await $.session.id()).slice(0, 8)
  root = await $.session.root()
  const stored = (await $.store.get('recs')) as Rec[] | undefined
  known = new Map(pruneDone(Array.isArray(stored) ? stored : [], at).map(r => [r.id, r]))
  saved.clear()
  for (const id of known.keys()) saved.add(id)
  const dec = (await $.store.get('decisions')) as Req[] | undefined
  await update($, decisionsAtom, () => (Array.isArray(dec) ? dec : []))
  const hist = (await $.store.get('history')) as Sample[] | undefined
  const history = pruneHistory(Array.isArray(hist) ? hist : [], at)
  await update($, historyAtom, () => history)
  lastSample = history.at(-1)?.at ?? 0
  const old = (await $.store.get('alerted')) as string[] | undefined
  alerted = new Set(Array.isArray(old) ? old : [])
  await update($, recsAtom, () => [...known.values()].sort((a, b) => b.startTime - a.startTime))
  // Bandeau : fonctions activées (fusionnées avec les valeurs par défaut) et tours enregistrés.
  const storedFeatures = (await $.store.get('features')) as Partial<Features> | undefined
  await update($, featuresAtom, () => ({ ...DEFAULT_FEATURES, ...(storedFeatures ?? {}) }))
  const storedTurns = (await $.store.get('turns')) as TurnRow[] | undefined
  const turns = pruneRows(
    (Array.isArray(storedTurns) ? storedTurns : []).map(
      (r): TurnRow =>
        r.status === 'running' && r.session !== session
          ? { ...r, status: 'failed' as const, action: tr('interrompu', 'interrupted'), end: at }
          : r,
    ),
    at,
  )
  await update($, turnsAtom, () => turns)
  await $.command.register({ name: 'orchestre', description: tr('Ouvre ou ferme le tableau de bord multi-agents', 'Opens or closes the multi-agent dashboard') })
  await $.command.register({
    name: RELAY_COMMAND,
    description: tr('Passe le relais : fichier de passation, conversation vidée, reprise pré-remplie', 'Hands over: handover file, conversation cleared, pick-up message pre-filled'),
  })
  await $.command.register({
    name: PILOTE_COMMAND,
    description: tr('Pilote automatique : cadrage par questions, puis tests locaux → CI → prod en autonomie', 'Automatic pilot: scoping through questions, then local tests → CI → production on its own'),
  })
  $.clock.every(TICK_MS, () => void refresh($))
  $.clock.every(ANIMATE_MS, () => void animate($))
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
    ? { ...p, isPaused: false, attempts: 0, idleTurns: 0, note: tr('Reprise.', 'Resumed.') }
    : { ...p, isPaused: true, note: tr('Mis en pause.', 'Paused.') }
  await setPilote($, next)
  if (isAutonomous(next) && !isTurnRunning) void $.prompt.submit({ text: continueMessage(next) })
}

/** Feu vert demandé par le MOD (pas par le modèle) : la prod n'est autorisée que par la personne. */
async function askLaunch($: Dollar, plan: string): Promise<string | undefined> {
  try {
    return await $.ui.ask(tr(`Plan prêt :\n${clip(plan, 600)}\n\nLancer l’exécution autonome (tests locaux → CI → prod) ?`, `Plan ready:\n${clip(plan, 600)}\n\nStart the autonomous run (local tests → CI → production)?`), {
      options: launchOptions(),
      header: tr('Pilote', 'Pilot'),
    })
  } catch (err) {
    $.ui.log(`orchestre : feu vert du pilote non obtenu (${String(err)})`, { to: 'debug' })
    return undefined
  }
}

/** L'outil `pilote` : fin du cadrage (feu vert) ou rapport d'étape (CI vérifiée par le mod). */
const servePilote = async ($: Dollar, input: Record<string, unknown>): Promise<string> => {
  hasReportedThisTurn = true
  const p = await read($, piloteAtom)
  if (!p.isOn) return tr('Pilote inactif : continue normalement.', 'Pilot inactive: carry on as normal.')
  if (input.action === 'cadrage_fini') {
    if (p.step !== 'cadrage') return tr('Le cadrage est déjà terminé : continue l’exécution.', 'Scoping is already finished: carry on with the run.')
    const plan = String(input.resume ?? '')
    const answer = await askLaunch($, plan)
    const out = applyLaunch(p, answer)
    await setPilote($, out.next)
    if (answer === launchOptions()[3]) await markSelf($, { plan, status: 'planifie' })
    else if (out.next.step !== 'cadrage') await markSelf($, { plan, status: 'en-cours' })
    return out.text
  }
  const report: Report = {
    etape: input.etape as Report['etape'],
    statut: input.statut === 'echec' ? 'echec' : 'ok',
    resume: typeof input.resume === 'string' ? input.resume : undefined,
  }
  const ci = report.etape === 'ci' && report.statut === 'ok' ? await ciStatus($) : undefined
  const out = applyReport(p, report, ci)
  await setPilote($, out.next)
  if (out.next.step === 'fini' && p.step !== 'fini') {
    ding($, 'done')
    await markSelf($, { status: 'fini', end: await $.clock.now() })
  }
  if (out.next.isPaused && !p.isPaused) ding($, 'alert')
  return out.text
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
  if (!isPiloting && !(await isAutoOn($))) return undefined
  if (isPiloting && tool === 'AskUserQuestion') return { deny: tr('Pilote autonome : pas de question. Décide selon les réponses du cadrage.', 'Autonomous pilot: no questions. Decide based on the scoping answers.') }
  const command = tool === 'Bash' ? String(input.command ?? '') : ''
  const kind = classify(command)
  if (kind === 'destructive') return { deny: tr('Mode autonome : commande destructrice refusée. Trouve une autre voie.', 'Autonomous mode: destructive command refused. Find another way.') }
  if (kind === 'deploy' && !isPiloting) return { deny: tr('Mode autonome : déploiement seulement par le pilote (étape prod, CI verte).', 'Autonomous mode: deployment only through the pilot (production step, green CI).') }
  if (kind === 'deploy') {
    if (p.step !== 'prod' || !p.isProdAllowed) {
      return { deny: tr(`Pilote : déploiement refusé à l’étape « ${p.step} »${p.isProdAllowed ? '' : ' (prod non autorisée au cadrage)'}.`, `Pilot: deployment refused at the "${p.step}" step${p.isProdAllowed ? '' : ' (production not allowed at scoping)'}.`) }
    }
    const ci = await ciStatus($)
    if (!ci.ok) return { deny: tr(`Pilote : déploiement refusé, ${ci.detail}.`, `Pilot: deployment refused, ${ci.detail}.`) }
  }
  return 'skip'
}

/** Fin d'un tour : en autonomie, relance Claude sur l'étape en cours, ou met le pilote en pause. */
const continuePilote = async ($: Dollar, isAnswer: boolean): Promise<boolean> => {
  const p = await read($, piloteAtom)
  if (!p.isOn) return false
  const { next, shouldContinue } = onTurnEnd(p, isAnswer, hasReportedThisTurn)
  if (next !== p) await setPilote($, next)
  if (next.isPaused && !p.isPaused) $.ui.toast(`${tr('Pilote en pause : ', 'Pilot paused: ')}${next.note ?? ''}`)
  if (shouldContinue) $.clock.after(CONTINUE_DELAY_MS, () => void $.prompt.submit({ text: continueMessage(next) }))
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

export const register: Register = (on, options) => {
  patterns = parsePatterns(String(options?.sensitivePatterns ?? ''))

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
  })

  on('command.run', { command: 'orchestre' }, async $ => ({ text: await toggleDashboard($) }))

  // `/pilote` bascule ; `/pilote <tâche>` active le pilote puis envoie la tâche (cadrage joint au message).
  on('command.run', { command: PILOTE_COMMAND }, async ($, e) => {
    const task = (e.args ?? '').trim()
    if (!task) return { text: await togglePilote($) }
    await launchTask($, task)
    return { text: tr('Pilote activé : la tâche part en cadrage.', 'Pilot on: the task goes to scoping.') }
  })

  // L'outil du pilote : répondu ici, sans permission à demander (il ne touche que l'état du mod).
  on('tool.call', { tool: PILOTE_TOOL_FULL }, async ($, e) => ({
    result: await servePilote($, e as unknown as Record<string, unknown>),
  }))

  on('command.run', { command: RELAY_COMMAND }, async $ => {
    await startRelay($)

    return { text: tr('Relais lancé : le fichier de passation est en cours d’écriture.', 'Handover started: the handover file is being written.') }
  })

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
      const turns = await read($, turnsAtom)
      await saveTurns($, pruneRows([...turns.filter(r => r.id !== row.id), row], at))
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
      if (relayAwaiting) {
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

  on('prompt.submit', async ($, e, next) => {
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
  })

  on('agent.spawn', async ($, e, next) => {
    const ran = await next(await withLevel($, e))
    if (ran.agentId) tasks.set(ran.agentId, e.prompt)
    void refresh($)

    return ran
  })

  on('agent.report', async ($, e, next) => {
    const ran = await next(e)
    void refresh($)

    return ran
  })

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
    if (pilot && pilot !== 'skip') return pilot
    // AskUserQuestion n'est pas interceptée (hors pilote) : le dialogue natif s'affiche directement.
    const out = pilot === 'skip' ? undefined : await gate($, e.tool_use_id, e.tool, e.agentId, input)
    if (out) return out
    const ran = await next(e)
    void refresh($)

    return ran
  }).catch(($, e, next) =>
    // Si le crochet échoue, le dialogue natif d'une question reste intact ; tout autre appel est refusé par sécurité.
    next.called || e.tool === 'AskUserQuestion' ? next(e) : { deny: tr('Validation indisponible : appel retenu par sécurité', 'Approval unavailable: call held back for safety') },
  )

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)

    return {
      sections: [...r.sections, { id: 'orchestre:etat-projet', text: promptRule(), scope: 'session' as const }, ...(await orgaSections($))],
    }
  })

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
