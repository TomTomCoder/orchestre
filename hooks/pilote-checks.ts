/**
 * PILOTE : vérifications faites par le mod lui-même, jamais sur la parole du modèle.
 *  - preuves : une commande de test (étape tests) ou de déploiement (étape prod) a réellement réussi ;
 *  - faits git : branche, HEAD, arbre de travail ;
 *  - garde du déploiement : commande seule, arbre propre, HEAD identique à celui de la CI verte ;
 *  - texte du feu vert : le plan du modèle est cité tel quel, les faits viennent du code.
 * Fonctions pures ou lecture git ; l'état vit dans l'atome `pilote` de register.tsx.
 */
import type { EngineInterface } from 'claude-code'

import type { Pilote, PiloteStep } from '../types'
import { contractSection, defaultContract } from './contract'
import { tr } from './i18n'
import { classify, isAutonomous, type Check } from './pilote-lib'
import { bound, findDigest } from './registre'

type Dollar = EngineInterface

const DEPLOY_CMD_MAX = 500

// ---- commandes -------------------------------------------------------------------------

const TEST_START =
  '(?:(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test(?::\\S+)?|(?:npx\\s+)?(?:vitest|jest|mocha|pytest|phpunit|rspec)|python3?\\s+-m\\s+(?:pytest|unittest)|' +
  'cargo\\s+(?:test|nextest)|go\\s+test|make\\s+(?:test|check)|claude\\s+plugin\\s+test|mvn\\s+(?:\\S+\\s+)*test|(?:\\./)?gradlew?\\s+(?:\\S+\\s+)*test|dotnet\\s+test|swift\\s+test)(?:\\s|$)'
/** Un segment de commande qui COMMENCE par un lanceur de tests (le préfixe d'environnement et `time` sont ôtés avant). */
const TEST_RE = new RegExp(`^${TEST_START}`, 'i')

/** Variables d'environnement admises devant un lanceur : elles ne changent ni le programme lancé ni ce qu'il charge. */
const ENV_ALLOWED = new Set(['CI', 'NODE_ENV', 'FORCE_COLOR', 'NO_COLOR', 'TZ', 'LANG', 'LC_ALL', 'RUST_BACKTRACE', 'TERM', 'COLUMNS', 'PYTHONDONTWRITEBYTECODE', 'PYTHONUNBUFFERED'])
/** Options qui font réussir sans rien exécuter (ou qui n'exécutent rien) : la commande ne prouve rien. */
const NEUTRALISING_RE = /(?:^|\s)(?:--passWithNoTests|--version|--help|-h|--collect-only|--co|--no-run|--listTests|--exit-zero)(?=[\s=]|$)/i
/** Redirections de flux sans effet sur le chaînage (`2>&1`, `>/dev/null`). */
const REDIRECT_RE = /\d*>&\d+|\d*>>?\s*\/dev\/null/g
/** Enchaînement : `;`, `&`, `|` (donc `&&`, `||`), saut de ligne, substitution de commande. */
const CHAIN_RE = /[;&|\n\r`]|\$\(/

const stripRedirects = (command: string) => command.replace(REDIRECT_RE, ' ')

/** La commande en enchaîne-t-elle d'autres (le code de sortie ne dit plus rien de la dernière) ? */
export const isChained = (command: string): boolean => CHAIN_RE.test(stripRedirects(command))

/**
 * Commande reconnue par `re` : un seul lanceur, éventuellement précédé de `cd dossier &&`. Un pipe, un `;` ou un
 * `|| true` masqueraient l'échec : ces formes ne comptent pas comme preuve.
 */
const isSingleCommand = (command: string, re: RegExp, root: string): boolean => {
  const clean = stripRedirects(command).trim()
  const segments = clean.split('&&').map(s => s.trim())
  if (segments.some(s => s === '' || CHAIN_RE.test(s))) return false
  const last = segments.at(-1) ?? ''
  const before = segments.slice(0, -1)
  if (!before.every(s => isCdInside(s, root))) return false
  const runner = withoutEnvPrefix(last)
  return runner !== undefined && re.test(runner) && !NEUTRALISING_RE.test(runner)
}

/** Segment sans variables d'environnement ni `time` ; undefined si une variable n'est pas dans la liste blanche (PATH, NODE_OPTIONS, LD_*, DYLD_*…). */
const withoutEnvPrefix = (segment: string): string | undefined => {
  let rest = segment
  for (;;) {
    const m = /^(\w+)=\S*\s+/.exec(rest)
    if (!m) break
    if (!ENV_ALLOWED.has(m[1]!)) return undefined
    rest = rest.slice(m[0].length)
  }
  return rest.replace(/^time\s+/, '')
}

/** `cd dossier` vers l'intérieur de la racine du projet : chemin relatif qui ne remonte pas au-dessus, ou absolu sous `root`. */
const isCdInside = (segment: string, root: string): boolean => {
  const m = /^cd\s+(\S+)$/.exec(segment)
  if (!m) return false
  const dir = m[1]!.replace(/^(['"])(.*)\1$/, '$2')
  if (dir === '-' || dir.startsWith('~') || /[$`*?]/.test(dir)) return false
  const parts = dir.split('/')
  if (dir.startsWith('/')) {
    const base = root.replace(/\/+$/, '')
    return base !== '' && (dir === base || dir.startsWith(`${base}/`)) && !parts.includes('..')
  }
  let depth = 0
  for (const part of parts) {
    if (part === '' || part === '.') continue
    depth += part === '..' ? -1 : 1
    if (depth < 0) return false
  }
  return true
}

/** Commande de test reconnue ; `root` : racine du projet (un `cd` ne doit pas en sortir). */
export const isTestCommand = (command: string, root = ''): boolean => isSingleCommand(command, TEST_RE, root)

const LINT_START =
  '(?:(?:npm|pnpm|yarn|bun)\\s+(?:(?:-r|--recursive|--filter(?:=|\\s+)\\S+|-w|--workspaces?(?:=\\S+)?|-ws|workspace\\s+\\S+)\\s+)*(?:run\\s+)?lint(?::\\S+)?|' +
  '(?:npx\\s+)?eslint|(?:npx\\s+)?biome\\s+(?:check|lint)|(?:python3?\\s+-m\\s+)?ruff\\s+check|cargo\\s+clippy|golangci-lint\\s+run|' +
  '(?:npx\\s+)?turbo\\s+run\\s+lint|(?:npx\\s+)?nx\\s+(?:lint|run-many\\s+(?:-t|--target)(?:=|\\s+)lint|run\\s+\\S+:lint))(?:\\s|$)'
const LINT_RE = new RegExp(`^${LINT_START}`, 'i')

/** Commande de lint reconnue (même forme que les tests : seule, ou après `cd … &&`). */
export const isLintCommand = (command: string, root = ''): boolean => isSingleCommand(command, LINT_RE, root)

/** Déploiement qui compte comme preuve : pas une aide, un essai à blanc, une version ni une migration (elles restent permises comme commandes). */
const NOT_A_DEPLOY_RE = /(?:^|\s)(?:--help|-h|--dry-run|--dryrun|--version)(?=[\s=]|$)|\b(?:migrate|db:migrate|alembic|manage\.py\s+migrate)\b/i
export const isProofDeploy = (command: string): boolean => classify(command) === 'deploy' && !isChained(command) && !NOT_A_DEPLOY_RE.test(command)

/** La commande peut servir de preuve (test, lint ou déploiement) : évite d'écrire l'état pour chaque commande Bash. */
export const isProofCommand = (command: string, root = ''): boolean => isTestCommand(command, root) || isLintCommand(command, root) || isProofDeploy(command)

/** Réussite d'un appel d'outil : ni refusé, ni en erreur. */
export const isSuccess = (ran: { deny?: unknown; isError?: unknown }): boolean => ran.deny === undefined && ran.isError !== true

// ---- preuves ---------------------------------------------------------------------------

/**
 * Pilote après une commande Bash terminée : retient une commande de test réussie (étape tests) ou un
 * déploiement autorisé réussi (étape prod, commande seule). Retourne `p` tel quel si rien ne change.
 */
export type ProofContext = {
  /** Sortie de la commande (digest d'artefact). */
  output?: unknown
  /** Racine du projet : un `cd` ne doit pas en sortir. */
  root?: string
  /** HEAD au moment du déploiement. */
  head?: string
}

export const withProof = (p: Pilote, command: string, ok: boolean, ctx: ProofContext = {}): Pilote => {
  if (!ok || !isAutonomous(p)) return p
  const root = ctx.root ?? ''
  if (p.step === 'tests' && !p.proof?.tests && isTestCommand(command, root)) return { ...p, proof: { ...p.proof, tests: true } }
  if (p.step === 'tests' && !p.proof?.lint && isLintCommand(command, root)) return { ...p, proof: { ...p.proof, lint: true } }
  // Le DERNIER déploiement réussi remplace le précédent : c'est lui qui est livré.
  if (p.step === 'prod' && p.isProdAllowed && isProofDeploy(command)) {
    return { ...p, proof: { ...p.proof, deploy: true, deployCommand: bound(command, DEPLOY_CMD_MAX), deployDigest: findDigest(ctx.output), deployHead: ctx.head } }
  }
  return p
}

/** Un fichier a changé pendant l'étape tests : les preuves de test et de lint déjà retenues ne valent plus. */
export const invalidateProof = (p: Pilote): Pilote =>
  p.step === 'tests' && (p.proof?.tests || p.proof?.lint) ? { ...p, proof: { ...p.proof, tests: undefined, lint: undefined } } : p

/**
 * Verdict sur un rapport `ok` des étapes tests et prod, d'après les preuves retenues. `linter` : nom du linter
 * détecté dans le projet (la preuve de lint est alors exigée en plus des tests), undefined sinon.
 */
export const proofCheck = (p: Pilote, step: PiloteStep, linter?: string): Check => {
  if (step === 'tests') {
    if (!p.proof?.tests) return { ok: false, detail: tr('aucune commande de test reconnue n’a réussi pendant l’étape', 'no recognised test command succeeded during the step') }
    if (linter && !p.proof.lint) {
      return { ok: false, detail: tr(`linter détecté (${linter}) : aucune commande de lint réussie pendant l’étape (seule ou après « cd … && »)`, `linter detected (${linter}): no lint command succeeded during the step (alone or after "cd … &&")`) }
    }
    return { ok: true, detail: linter ? tr('tests et lint réussis', 'tests and lint succeeded') : tr('commande de test réussie', 'test command succeeded') }
  }
  return p.proof?.deploy
    ? { ok: true, detail: tr('déploiement réussi', 'deployment succeeded') }
    : { ok: false, detail: tr('aucune commande de déploiement autorisée n’a réussi pendant l’étape prod', 'no authorised deployment command succeeded during the production step') }
}

// ---- faits git -------------------------------------------------------------------------

export type RepoFacts = { branch: string; head: string; dirtyCount: number }
const GIT_TIMEOUT_MS = 10_000

export async function git($: Dollar, args: string[]): Promise<string> {
  const r = await $.process.run(['git', ...args], { timeoutMs: GIT_TIMEOUT_MS })
  if (r.exitCode !== 0) throw new Error(r.stderr.trim().slice(0, 120) || `git ${args[0]}`)
  return r.stdout
}

/** Branche, HEAD entier et nombre de fichiers modifiés ; `undefined` si git ne répond pas. */
export async function repoFacts($: Dollar): Promise<RepoFacts | undefined> {
  try {
    const head = (await git($, ['rev-parse', 'HEAD'])).trim()
    const branch = (await git($, ['branch', '--show-current'])).trim()
    // Le fichier du registre est écrit par le mod lui-même : lui seul (pas le reste de `.orchestre/`) ne rend pas l'arbre « sale ».
    const dirtyCount = (await git($, ['status', '--porcelain', '--', '.', ':(exclude).orchestre/releases.jsonl'])).split('\n').filter(l => l.trim() !== '').length
    return head ? { branch, head, dirtyCount } : undefined
  } catch {
    return undefined
  }
}

// ---- garde du déploiement ------------------------------------------------------------------

export type Preflight = { deny: string; redoCi?: boolean }

/**
 * Contrôles propres au déploiement (étape prod déjà vérifiée) : commande seule, arbre propre, HEAD égal à
 * celui de la CI verte. `redoCi` : le commit a changé, l'étape CI est à refaire.
 */
export async function deployPreflight($: Dollar, p: Pilote, command: string): Promise<Preflight | undefined> {
  if (isChained(command)) {
    return { deny: tr('Pilote : déploiement refusé, la commande est enchaînée avec une autre (;, &&, ||, |, saut de ligne). Lance-la seule.', 'Pilot: deployment refused, the command is chained with another (;, &&, ||, |, newline). Run it alone.') }
  }
  const facts = await repoFacts($)
  if (!facts) return { deny: tr('Pilote : déploiement refusé, état git illisible.', 'Pilot: deployment refused, git state unreadable.') }
  if (facts.dirtyCount > 0) {
    return { deny: tr(`Pilote : déploiement refusé, ${facts.dirtyCount} fichier(s) modifié(s) non commités (git status). Commit, pousse, refais la CI.`, `Pilot: deployment refused, ${facts.dirtyCount} uncommitted changed file(s) (git status). Commit, push, redo CI.`) }
  }
  if (!p.ci || p.ci.sha !== facts.head) {
    return { redoCi: true, deny: tr(`Pilote : déploiement refusé, HEAD (${facts.head.slice(0, 7)}) n’est plus le commit de la CI verte${p.ci ? ` (${p.ci.sha.slice(0, 7)})` : ''}. Refais l’étape CI.`, `Pilot: deployment refused, HEAD (${facts.head.slice(0, 7)}) is no longer the commit of the green CI${p.ci ? ` (${p.ci.sha.slice(0, 7)})` : ''}. Redo the CI step.`) }
  }
  return undefined
}

/** Retour à l'étape CI : le verdict vert ne vaut plus pour le commit courant. */
export const redoCi = (p: Pilote): Pilote => ({
  ...p,
  step: 'ci',
  attempts: 0,
  proof: undefined,
  ci: undefined,
  reasons: undefined,
  note: tr('HEAD a changé depuis la CI verte : étape CI à refaire.', 'HEAD changed since the green CI: redo the CI step.'),
})

// ---- feu vert --------------------------------------------------------------------------

const PLAN_MAX_LINES = 12
const PLAN_LINE_MAX = 160
const PLAN_MAX = 600
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/**
 * Plan écrit par le modèle, normalisé : caractères de contrôle ôtés, lignes vides supprimées, longueur bornée,
 * et chaque ligne préfixée par « > » pour qu'aucune ne puisse passer pour du texte de l'interface.
 */
export const quotePlan = (plan: string): string => {
  const lines = plan
    .replace(CONTROL_RE, '')
    .split(/\r\n|\r|\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(l => l !== '')
  const kept = lines.slice(0, PLAN_MAX_LINES).map(l => `> ${cut(l, PLAN_LINE_MAX)}`)
  if (kept.length === 0) return '> —'
  const joined = kept.join('\n')
  const isTruncated = lines.length > kept.length || joined.length > PLAN_MAX || lines.some(l => l.length > PLAN_LINE_MAX)
  const total = lines.reduce((n, l) => n + l.length, 0)
  const note = tr(`> … (tronqué, ${total} caractères au total)`, `> … (truncated, ${total} characters in total)`)
  return isTruncated ? `${cut(joined, PLAN_MAX)}\n${note}` : joined
}

const COSTLY_MAX = 8

/** Décisions coûteuses à défaire signalées par le modèle : section séparée, une ligne chacune (texte du modèle). */
export const costlySection = (costly: readonly string[]): string => {
  const head = tr('Décisions coûteuses à défaire (signalées par l’agent, à valider) :', 'Decisions costly to undo (flagged by the agent, to validate):')
  if (costly.length === 0) return `${head} ${tr('aucune signalée.', 'none flagged.')}`
  const rows = costly.slice(0, COSTLY_MAX).map(c => `  - ${cut(c.replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim(), PLAN_LINE_MAX)}`)
  return [head, ...rows, ...(costly.length > COSTLY_MAX ? ['  - …'] : [])].join('\n')
}

/** Faits relevés par le code, pas par le modèle. */
export const factsLine = (facts: RepoFacts | undefined): string => {
  if (!facts) return tr('état git indisponible', 'git state unavailable')
  const tree = facts.dirtyCount === 0 ? tr('arbre de travail propre', 'working tree clean') : tr(`${facts.dirtyCount} fichier(s) modifié(s)`, `${facts.dirtyCount} modified file(s)`)
  return `${tr('branche', 'branch')} ${facts.branch || '?'} · HEAD ${facts.head.slice(0, 7)} · ${tree}`
}

/** Texte de la question de lancement. */
export const launchQuestion = (plan: string, facts: RepoFacts | undefined, costly: readonly string[] = []): string =>
  [
    tr('Plan proposé par l’agent (texte du modèle, non vérifié) :', 'Plan proposed by the agent (model text, unverified):'),
    quotePlan(plan),
    '',
    costlySection(costly),
    '',
    contractSection(defaultContract(facts?.head)),
    '',
    `${tr('Relevé par le mod', 'Read by the mod')} : ${factsLine(facts)}`,
    '',
    tr('Lancer l’exécution autonome (tests locaux → CI → prod) ?', 'Start the autonomous run (local tests → CI → production)?'),
  ].join('\n')
