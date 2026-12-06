/**
 * QUALITÉ : ce que le mod exige ou demande à la personne autour de la livraison.
 *  - linter du projet (détecté dans les fichiers) : sa preuve est exigée avec celle des tests ;
 *  - note humaine après une livraison (jamais un juge LLM) ;
 *  - confirmation avant la prod (option `confirmBeforeProd`) : commande, HEAD, CI, diff depuis la dernière livraison.
 */
import type { EngineInterface } from 'claude-code'

import type { CiEvidence } from '../types'
import { tr } from './i18n'
import { RATING_LABELS, bound, ratingLabel, readRegistre, verifyChain, type Rating } from './registre'

type Dollar = EngineInterface

// ---- linter -----------------------------------------------------------------------------

const ESLINT_FILES = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml']
const BIOME_FILES = ['biome.json', 'biome.jsonc']
const RUFF_FILES = ['ruff.toml', '.ruff.toml']
const GOLANGCI_FILES = ['.golangci.yml', '.golangci.yaml', '.golangci.toml', '.golangci.json']

const join = (root: string, name: string) => `${root.replace(/\/$/, '') || '.'}/${name}`
function exists($: Dollar, root: string, name: string): Promise<boolean> {
  return $.fs.exists(join(root, name)).catch(() => false)
}

async function anyExists($: Dollar, root: string, names: readonly string[]): Promise<boolean> {
  return (await Promise.all(names.map(n => exists($, root, n)))).some(Boolean)
}

async function hasLintScript($: Dollar, root: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await $.fs.read(join(root, 'package.json'))) as { scripts?: Record<string, unknown> }
    return typeof pkg.scripts?.lint === 'string'
  } catch {
    return false
  }
}

async function hasRuffSection($: Dollar, root: string): Promise<boolean> {
  try {
    return /^\[tool\.ruff[\].]/m.test(await $.fs.read(join(root, 'pyproject.toml')))
  } catch {
    return false
  }
}

/** Nom du linter détecté dans le projet (script `lint`, config eslint, biome, ruff, clippy, golangci), sinon undefined. */
export async function detectLinter($: Dollar, root: string): Promise<string | undefined> {
  const [script, eslint, biome, ruff, ruffSection, cargo, golangci] = await Promise.all([
    hasLintScript($, root),
    anyExists($, root, ESLINT_FILES),
    anyExists($, root, BIOME_FILES),
    anyExists($, root, RUFF_FILES),
    hasRuffSection($, root),
    exists($, root, 'Cargo.toml'),
    anyExists($, root, GOLANGCI_FILES),
  ])
  if (script) return tr('script « lint » de package.json', 'package.json "lint" script')
  if (eslint) return 'eslint'
  if (biome) return 'biome'
  if (ruff || ruffSection) return 'ruff'
  if (golangci) return 'golangci-lint'
  if (cargo && (await clippyInstalled($, root))) return 'clippy'
  return undefined
}

/** clippy n'est exigé que s'il est installé : `cargo clippy --version` réussit. */
async function clippyInstalled($: Dollar, root: string): Promise<boolean> {
  try {
    const r = await $.process.run(['cargo', 'clippy', '--version'], { cwd: root, timeoutMs: GIT_MS })
    return r.exitCode === 0
  } catch {
    return false
  }
}

// ---- note humaine -------------------------------------------------------------------------

const RATINGS: Rating[] = ['conforme', 'a_retravailler', 'rejete', 'inconnu']

// Questions posées par le mod lui-même : la garde du pilote ne les refuse pas (AskUserQuestion est interdite au modèle).
// L'exemption est liée au texte exact de la question en cours : une autre question du modèle reste refusée.
const ownQuestions = new Map<string, number>()
/** Cet appel `AskUserQuestion` est-il une question que le mod est en train de poser lui-même ? */
export const isOwnQuestion = (input: Record<string, unknown>): boolean => {
  const questions = input.questions
  if (!Array.isArray(questions) || questions.length !== 1) return false
  const text = (questions[0] as { question?: unknown } | undefined)?.question
  return typeof text === 'string' && (ownQuestions.get(text.trim()) ?? 0) > 0
}
const asOwn = async <T>(raw: string, fn: () => Promise<T>): Promise<T> => {
  const question = raw.trim()
  ownQuestions.set(question, (ownQuestions.get(question) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const left = (ownQuestions.get(question) ?? 1) - 1
    if (left > 0) ownQuestions.set(question, left)
    else ownQuestions.delete(question)
  }
}

/** Note choisie par la personne, ou undefined si elle ignore (dialogue fermé, texte libre). */
export async function askRating($: Dollar, what: string): Promise<Rating | undefined> {
  try {
    const question = tr(`${what}\nQuelle note donnez-vous à ce chantier ? (fermez le dialogue pour ignorer)`, `${what}\nWhat rating do you give this workstream? (close the dialog to skip)`)
    const answer = await asOwn(question, () => $.ui.ask(question, { options: RATINGS.map(ratingLabel), header: tr('Note', 'Rating') }))
    return RATINGS.find(r => RATING_LABELS[r].includes(answer.trim()))
  } catch (err) {
    $.ui.log(`orchestre : note humaine ignorée (${String(err)})`, { to: 'debug' })
    return undefined
  }
}

// ---- confirmation avant la prod ------------------------------------------------------------------

const GIT_MS = 10_000
const LOG_COUNT = '20'
const STAT_MAX = 1200

async function gitText($: Dollar, args: string[]): Promise<string | undefined> {
  try {
    const r = await $.process.run(['git', ...args], { timeoutMs: GIT_MS })
    return r.exitCode === 0 ? r.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

/** `git diff --stat` depuis la dernière livraison enregistrée, ou à défaut les 20 derniers commits. */
export async function changesSinceRelease($: Dollar, root: string): Promise<string> {
  let since: string | undefined
  try {
    const verdict = await verifyChain(await readRegistre($, root))
    const last = [...verdict.entries].reverse().find(e => e.type === 'released')
    since = (last?.ci as Partial<CiEvidence> | undefined)?.sha
  } catch {
    since = undefined
  }
  const stat = since ? await gitText($, ['diff', '--stat', `${since}..HEAD`]) : undefined
  if (since && stat !== undefined) return bound(`${tr(`Depuis la dernière livraison (${since.slice(0, 7)}) :`, `Since the last release (${since.slice(0, 7)}):`)}\n${stat || tr('(aucune différence)', '(no difference)')}`, STAT_MAX)
  const log = (await gitText($, ['log', '--oneline', '-n', LOG_COUNT])) ?? tr('(historique illisible)', '(history unreadable)')
  return bound(`${tr('20 derniers commits :', 'Last 20 commits:')}\n${log}`, STAT_MAX)
}

export const confirmOptions = () => [tr('Déployer', 'Deploy'), tr('Refuser', 'Refuse')]

/** Option `confirmBeforeProd` : la personne voit la commande exacte avant le déploiement. Retourne un refus, ou undefined. */
export async function confirmDeploy($: Dollar, root: string, command: string, head: string, ci: CiEvidence | undefined): Promise<{ deny: string } | undefined> {
  const question = confirmQuestion(command, head, ci, await changesSinceRelease($, root))
  let answer: string | undefined
  try {
    answer = await asOwn(question, () => $.ui.ask(question, { options: confirmOptions(), header: tr('Prod', 'Production') }))
  } catch (err) {
    $.ui.log(`orchestre : confirmation de prod fermée (${String(err)})`, { to: 'debug' })
  }
  if (answer === confirmOptions()[0]) return undefined
  return { deny: tr('Pilote : déploiement refusé par l’utilisateur à la confirmation avant prod (option confirmBeforeProd). Ne relance pas la commande : explique la situation et attends ses instructions.', 'Pilot: deployment refused by the user at the pre-production confirmation (confirmBeforeProd option). Do not run the command again: explain the situation and wait for instructions.') }
}

const COMMAND_SHOWN_MAX = 500

/** La commande telle que la personne la lit ; si elle est tronquée, le texte le dit (et la longueur totale). */
export const shownCommand = (command: string): string =>
  command.length > COMMAND_SHOWN_MAX
    ? `${command.slice(0, COMMAND_SHOWN_MAX)} … ${tr(`(tronquée, ${command.length} caractères au total)`, `(truncated, ${command.length} characters in total)`)}`
    : command

/** Texte de la confirmation : tout vient du code (commande reçue, HEAD, CI relevée, diff), rien du plan du modèle. */
export const confirmQuestion = (command: string, head: string, ci: CiEvidence | undefined, changes: string): string =>
  [
    tr('Déployer en production ?', 'Deploy to production?'),
    `${tr('Commande exacte', 'Exact command')} : ${shownCommand(command)}`,
    `HEAD : ${head.slice(0, 12)}`,
    `CI : ${ci ? `${tr('verte', 'green')} (${ci.runs.map(r => `${r.workflow} ${r.conclusion}`).join(', ') || '—'})` : tr('non constatée', 'not seen')}`,
    changes,
  ].join('\n')
