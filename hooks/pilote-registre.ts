/**
 * Écritures du registre faites par le pilote : `approved` (feu vert), `released` (prod acceptée),
 * `failed_pause` (3 échecs) et `evaluation` (note humaine). Une écriture qui échoue prévient par un toast
 * et rend `undefined` : le pilote continue. Tout texte est passé par `safe` (secrets masqués, borné).
 */
import type { EngineInterface } from 'claude-code'

import type { Contract, Pilote } from '../types'
import type { ModelUsage } from './calibrage'
import { tr } from './i18n'
import { classify } from './pilote-lib'
import { isLintCommand, isTestCommand, type RepoFacts } from './pilote-checks'
import { ChainBroken, appendEntry, boundList, boundPlan, inferEnvironment, safe, sha256, type EntryBody, type Rating } from './registre'

type Dollar = EngineInterface

const TOAST_MS = 8000
const COMMAND_MAX = 200
const COSTLY_KEEP = 10
const COSTLY_ITEM_MAX = 200
const RELEASE_COMMAND_MAX = 500

// ---- dernières commandes (module : pas d'écriture d'atome à chaque commande Bash) --------------------

export type Seen = { command: string; status: 'ok' | 'echec' | 'refusee' }
const RECENT_MAX = 5
let recent: Seen[] = []

/** Commande utile au journal des échecs : test, lint, déploiement (ou destructrice, refusée) ou git. */
export const isJournalCommand = (command: string): boolean =>
  isTestCommand(command) || isLintCommand(command) || classify(command) !== 'other' || /^\s*(?:cd\s+\S+\s*&&\s*)?git\s/.test(command)

export const noteCommand = (command: string, status: Seen['status']) => {
  if (!isJournalCommand(command)) return
  recent = [...recent, { command: safe(command, COMMAND_MAX), status }].slice(-RECENT_MAX)
}
export const resetCommands = () => {
  recent = []
}

// HEAD vu juste avant l'exécution d'un déploiement autorisé (le HEAD enregistré avec la preuve).
let deployHead = ''
export const noteDeployHead = (head: string) => {
  deployHead = head
}
export const takeDeployHead = (): string => deployHead

// ---- écriture ---------------------------------------------------------------------------------

type WriteOptions = { isQuiet?: boolean }

async function write($: Dollar, root: string, body: Omit<EntryBody, 'ts'> & { ts?: string }, options: WriteOptions = {}): Promise<string | undefined> {
  try {
    const ts = body.ts ?? new Date(await $.clock.now()).toISOString()
    return await appendEntry($, root, { ...body, ts } as EntryBody)
  } catch (err) {
    $.ui.log(`orchestre : registre non écrit (${String(err)})`, { to: 'debug' })
    if (options.isQuiet) return undefined
    const text =
      err instanceof ChainBroken
        ? tr(`Registre de mise en prod corrompu (ligne ${err.line} : ${err.reason}) : entrée NON ajoutée. Le pilote continue.`, `Release register corrupted (line ${err.line}: ${err.reason}): entry NOT added. The pilot carries on.`)
        : tr('Registre de mise en prod : écriture impossible (.orchestre/releases.jsonl). Le pilote continue.', 'Release register: write failed (.orchestre/releases.jsonl). The pilot carries on.')
    $.ui.toast(text, { timeoutMs: TOAST_MS })
    return undefined
  }
}

/** Décisions coûteuses du modèle : chaînes seulement, bornées. */
export const cleanCostly = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, COSTLY_KEEP).map(x => safe(x, COSTLY_ITEM_MAX)) : []

export async function recordApproved($: Dollar, root: string, session: string, plan: string, costly: readonly string[], isProdAllowed: boolean, facts: RepoFacts | undefined, contract?: Contract) {
  const recorded = boundPlan(plan)
  return write($, root, {
    type: 'approved',
    session,
    plan: recorded,
    planHash: await sha256(recorded), // le hash du texte réellement enregistré
    costlyDecisions: [...costly],
    prodAllowed: isProdAllowed,
    // Champ optionnel : absent des anciennes entrées, dont le hash reste donc valide.
    ...(contract ? { contract: { protectedGlobs: contract.protectedGlobs.map(g => safe(g)), baseSha: contract.baseSha, isProtectedAllowed: contract.isProtectedAllowed } } : {}),
    branch: facts?.branch ?? '',
    head: facts?.head ?? '',
  })
}

/** Corps de l'entrée `released`, figé au moment de l'acceptation (il peut attendre en cas d'écriture ratée). `from` : le pilote juste avant « prod ok ». */
export const releaseBody = (ts: string, session: string, from: Pilote, fallbackHead: string): Record<string, unknown> => {
  const command = from.proof?.deployCommand ?? ''
  return {
    type: 'released',
    ts,
    session,
    ci: from.ci
      ? { sha: from.ci.sha, repo: from.ci.repo, branch: from.ci.branch, runs: from.ci.runs.map(r => ({ id: r.id, workflow: r.workflow, url: r.url, conclusion: r.conclusion })) }
      : undefined,
    command: safe(command, RELEASE_COMMAND_MAX),
    environment: inferEnvironment(command),
    artifactDigest: from.proof?.deployDigest,
    approvedHash: from.approvedHash,
    head: from.proof?.deployHead || from.ci?.sha || fallbackHead,
  }
}

/** Écrit un corps `released` ; `isQuiet` : nouvelle tentative, le toast a déjà été montré. */
export function writeReleased($: Dollar, root: string, body: Record<string, unknown>, options?: WriteOptions) {
  return write($, root, body as Omit<EntryBody, 'ts'> & { ts?: string }, options)
}

export async function recordFailedPause($: Dollar, root: string, session: string, paused: Pilote, facts: RepoFacts | undefined) {
  return write($, root, {
    type: 'failed_pause',
    session,
    step: paused.step,
    reasons: boundList(paused.reasons ?? []),
    commands: recent.map(r => `${r.command} [${r.status}]`),
    head: facts?.head ?? '',
  })
}

/**
 * `ref` : hash de l'entrée notée ; `released` si une livraison a eu lieu, sinon `approved`.
 * `models` (facultatif, voir `modelUsage`) : familles de modèles employées entre le feu vert et la livraison ;
 * absent ou vide, le champ n'est pas écrit (entrée identique à celles d'avant).
 */
export async function recordEvaluation($: Dollar, root: string, session: string, rating: Rating, ref: { hash: string; kind: 'released' | 'approved' }, models?: readonly ModelUsage[]) {
  return write($, root, {
    type: 'evaluation',
    session,
    rating,
    ...(ref.kind === 'released' ? { releasedHash: ref.hash } : { approvedHash: ref.hash }),
    ...(models && models.length > 0 ? { models: models.map(m => ({ ...m })) } : {}),
  })
}
