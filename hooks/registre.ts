/**
 * REGISTRE de mise en prod : `.orchestre/releases.jsonl`, en ajout seul, dans le dépôt du projet.
 * Chaque ligne est un objet JSON aux clés triées, chaînée à la précédente : `prev` = hash de l'entrée d'avant
 * ("" pour la première), `hash` = SHA-256 hex de la ligne sans le champ `hash`. Modifier ou retirer une ligne
 * du milieu casse la chaîne (signalé par `/registre`). Ce n'est pas une signature : celui qui réécrit toute
 * la suite en recalculant les hash ne se voit pas (l'historique git du dépôt sert d'ancre).
 */
import type { EngineInterface } from 'claude-code'

import { familySection } from './calibrage'
import { tr } from './i18n'

type Dollar = EngineInterface

export const REGISTRE_DIR = '.orchestre'
export const REGISTRE_FILE = 'releases.jsonl'

export type Rating = 'conforme' | 'a_retravailler' | 'rejete' | 'inconnu'
export type EntryType = 'approved' | 'released' | 'failed_pause' | 'evaluation'

/** Corps d'une entrée avant chaînage : `type` et `ts` obligatoires, le reste selon le type. */
export type EntryBody = { type: EntryType; ts: string; [key: string]: unknown }
export type Entry = EntryBody & { prev: string; hash: string }

const PLAN_MAX = 2000
const TEXT_MAX = 300
const LIST_MAX = 10
const WRITE_TRIES = 3
// Caractères de contrôle, séparateurs de ligne Unicode compris (construits à l'exécution).
const CONTROL_RE = new RegExp(`[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f${String.fromCharCode(0x2028, 0x2029)}]`, 'g')

/** Texte borné, caractères de contrôle ôtés. */
export const bound = (text: string, max = TEXT_MAX): string => {
  const clean = text.replace(CONTROL_RE, '').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

// ---- secrets ------------------------------------------------------------------------------

const SECRET_FLAG_RE = /(--?(?:token|password|passwd|pwd|secret|api-?key|auth(?:-?token)?|access-?key)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi
const DB_PASSWORD_RE = /\b((?:mysql|mysqldump|mariadb|psql)\b[^\n;&|]*?\s)-p\s*(?:"[^"]*"|'[^']*'|\S+)/g
const AUTH_HEADER_RE = /(Authorization\s*:\s*)[^'"\n]+/gi
const BEARER_RE = /\b(Bearer\s+)[\w.~+/=-]+/gi
const ENV_ASSIGN_RE = /(^|\s)([A-Za-z_]\w*)=(?:"[^"]*"|'[^']*'|\S+)/g
const URL_CREDENTIALS_RE = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi

/** Masque ce qui ressemble à un secret avant écriture dans le registre : options de jeton ou de mot de passe, `VAR=valeur`, Bearer, Authorization, URL à identifiants. */
export const redact = (text: string): string =>
  text
    .replace(AUTH_HEADER_RE, '$1***')
    .replace(BEARER_RE, '$1***')
    .replace(URL_CREDENTIALS_RE, '$1***@')
    .replace(SECRET_FLAG_RE, '$1***')
    .replace(DB_PASSWORD_RE, '$1-p ***')
    .replace(ENV_ASSIGN_RE, '$1$2=***')

/** Texte écrit dans le registre : secrets masqués, puis borné. */
export const safe = (text: string, max = TEXT_MAX): string => bound(redact(text), max)
export const boundPlan = (plan: string): string => safe(plan, PLAN_MAX)
export const boundList = (items: readonly string[], max = TEXT_MAX): string[] => items.slice(-LIST_MAX).map(i => safe(i, max))

// ---- hash et chaîne -------------------------------------------------------------------

const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0)

const sortKeys = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortKeys)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(byKey).map(([k, v]) => [k, sortKeys(v)]))
      : value

/** JSON canonique : clés triées à tous les niveaux, sans espace. */
export const canonical = (value: unknown): string => JSON.stringify(sortKeys(value))

export const sha256 = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Entrée chaînée à `prev` : sa ligne (JSON canonique, hash compris) et son hash. */
export async function chain(body: EntryBody, prev: string): Promise<{ line: string; hash: string }> {
  const withPrev = { ...body, prev }
  const hash = await sha256(canonical(withPrev))
  return { line: canonical({ ...withPrev, hash }), hash }
}

export type Verdict =
  | { ok: true; entries: Entry[] }
  | { ok: false; entries: Entry[]; line: number; reason: string }

const lines = (text: string): string[] => text.split('\n').filter(l => l.trim() !== '')

/** Vérifie hash et `prev` de chaque ligne ; s'arrête à la première entrée en défaut. */
export async function verifyChain(text: string): Promise<Verdict> {
  const entries: Entry[] = []
  let prev = ''
  for (const [i, raw] of lines(text).entries()) {
    const n = i + 1
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { ok: false, entries, line: n, reason: tr('ligne illisible (JSON invalide)', 'unreadable line (invalid JSON)') }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, entries, line: n, reason: tr('ligne qui n’est pas une entrée', 'line is not an entry') }
    const { hash, ...rest } = parsed as Record<string, unknown>
    if (typeof hash !== 'string' || typeof rest.type !== 'string' || typeof rest.ts !== 'string') return { ok: false, entries, line: n, reason: tr('champs hash, type ou ts manquants', 'missing hash, type or ts field') }
    if (rest.prev !== prev) return { ok: false, entries, line: n, reason: tr('`prev` ne correspond pas à l’entrée précédente (ligne retirée ou déplacée)', '`prev` does not match the previous entry (line removed or moved)') }
    if ((await sha256(canonical(rest))) !== hash) return { ok: false, entries, line: n, reason: tr('hash incorrect (ligne modifiée)', 'wrong hash (line modified)') }
    entries.push(parsed as Entry)
    prev = hash
  }
  return { ok: true, entries }
}

/** Hash de la dernière ligne lisible ("" si le fichier est vide) : sert de `prev` à l'ajout. */
export const lastHash = (text: string): string => {
  const last = lines(text).at(-1)
  if (!last) return ''
  try {
    const h = (JSON.parse(last) as { hash?: unknown }).hash
    return typeof h === 'string' ? h : ''
  } catch {
    return ''
  }
}

// ---- fichier --------------------------------------------------------------------------

export const registrePath = (root: string): string => `${root.replace(/\/$/, '') || '.'}/${REGISTRE_DIR}/${REGISTRE_FILE}`

/** Contenu du fichier ; "" s'il n'existe pas. */
export async function readRegistre($: Dollar, root: string): Promise<string> {
  const path = registrePath(root)
  if (!(await $.fs.exists(path))) return ''
  return $.fs.read(path)
}

/** Le fichier existant n'est pas une chaîne valide : première ligne en défaut et raison. */
export class ChainBroken extends Error {
  constructor(
    readonly line: number,
    readonly reason: string,
  ) {
    super(`chain broken at line ${line}: ${reason}`)
  }
}

// Une file par processus : deux ajouts de cette session ne se chevauchent jamais.
let queue: Promise<unknown> = Promise.resolve()

/**
 * Ajoute une entrée : relit le fichier, chaîne au dernier hash, réécrit, puis relit pour s'assurer que la ligne y
 * est (une autre session a pu écrire entre-temps : on recommence jusqu'à WRITE_TRIES fois). Rend le hash.
 * Lance une erreur si l'écriture échoue : l'appelant la signale par un toast sans arrêter le pilote.
 */
export function appendEntry($: Dollar, root: string, body: EntryBody): Promise<string> {
  const job = async (): Promise<string> => {
    const path = registrePath(root)
    for (let i = 0; i < WRITE_TRIES; i += 1) {
      const current = await readRegistre($, root)
      // Chaîne cassée : on n'ajoute rien (une entrée valide masquerait l'altération) ; l'appelant le signale.
      const verdict = await verifyChain(current)
      if (!verdict.ok) throw new ChainBroken(verdict.line, verdict.reason)
      const { line, hash } = await chain(body, lastHash(current))
      const base = current === '' || current.endsWith('\n') ? current : `${current}\n`
      await $.fs.write(path, `${base}${line}\n`)
      if (lines(await $.fs.read(path)).includes(line)) return hash
    }
    throw new Error(tr('le fichier du registre change sans cesse', 'the register file keeps changing'))
  }
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

// ---- déduction des champs -----------------------------------------------------------------

const DIGEST_RE = /sha256:[0-9a-f]{64}/g
// La valeur ne doit pas être suivie de « = » : `-e KEY=valeur` fixe une variable, pas un environnement.
const ENV_FLAG_RE = /(?:^|\s)(?:--(?:env|environment|stage|target|context|workspace|namespace)|-e)(?:=|\s+)([\w./:@-]+)(?![\w./:@=-])/i

/** Digest d'artefact (`sha256:` + 64 hex) lu dans la sortie de la commande de déploiement : le DERNIER affiché (c'est celui du résultat final), sinon undefined. */
export const findDigest = (output: unknown): string | undefined => {
  const text = typeof output === 'string' ? output : output === undefined ? '' : JSON.stringify(output)
  return [...(text ?? '').matchAll(DIGEST_RE)].at(-1)?.[0]
}

/** Environnement visé, déduit de la commande de déploiement : `--prod`, `--env X`, `-e X`, `--context X`… sinon « unknown ». */
export const inferEnvironment = (command: string): string => {
  if (/(?:^|\s)--prod(?:uction)?(?:\s|$)/.test(command)) return 'production'
  return ENV_FLAG_RE.exec(command)?.[1] ?? 'unknown'
}

// ---- lecture : résumé affiché par /registre ---------------------------------------------------

export const RATING_LABELS: Record<Rating, [string, string]> = {
  conforme: ['Conforme', 'Compliant'],
  a_retravailler: ['À retravailler', 'Needs rework'],
  rejete: ['Rejeté', 'Rejected'],
  inconnu: ['Je ne sais pas', 'Don’t know'],
}
export const ratingLabel = (r: Rating): string => tr(...RATING_LABELS[r])

/** Texte de `/registre` : nombre d'entrées, dernière livraison, répartition des notes ; ou la première entrée en défaut. */
export const summarize = (verdict: Verdict): string => {
  if (!verdict.ok) {
    return tr(
      `Registre CORROMPU : première entrée en défaut = ligne ${verdict.line} (${verdict.reason}). ${verdict.entries.length} entrée(s) valide(s) avant elle.`,
      `Register CORRUPTED: first faulty entry = line ${verdict.line} (${verdict.reason}). ${verdict.entries.length} valid entry(ies) before it.`,
    )
  }
  const { entries } = verdict
  if (entries.length === 0) return tr('Registre vide : aucune entrée dans .orchestre/releases.jsonl.', 'Register empty: no entry in .orchestre/releases.jsonl.')
  const last = [...entries].reverse().find(e => e.type === 'released')
  const ci = last?.ci as { sha?: string } | undefined
  const sha = String(ci?.sha ?? '?').slice(0, 7)
  const env = String(last?.environment ?? 'unknown')
  const release = last
    ? tr(`dernière livraison : ${last.ts} · commit ${sha} · environnement ${env}`, `last release: ${last.ts} · commit ${sha} · environment ${env}`)
    : tr('aucune livraison', 'no release yet')
  const ratings = entries.filter(e => e.type === 'evaluation').map(e => e.rating as Rating)
  const counts = (Object.keys(RATING_LABELS) as Rating[]).map(r => ({ r, n: ratings.filter(x => x === r).length })).filter(x => x.n > 0)
  const notes = counts.length > 0 ? counts.map(x => `${ratingLabel(x.r)} ${x.n}`).join(' · ') : tr('aucune', 'none')
  const head = tr(
    `Registre intègre : ${entries.length} entrée(s) ; ${release} ; notes humaines : ${notes}.`,
    `Register intact: ${entries.length} entry(ies); ${release}; human ratings: ${notes}.`,
  )
  const byFamily = familySection(entries, ratingLabel)
  return byFamily === '' ? head : `${head}\n${byFamily}`
}
