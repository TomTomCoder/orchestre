/**
 * PILOTE : une session passe par un CADRAGE (Claude pose toutes ses questions d'un coup, avec une option
 * recommandée), puis travaille seule : tests locaux → CI → prod, l'une après l'autre.
 *
 * Ce fichier ne garde aucun état : transitions pures, consignes du prompt système, classement des
 * commandes, et la vérification de la CI (gh), faite par le mod lui-même et non sur la parole du modèle.
 * L'état vit dans l'atome `pilote` de register.tsx.
 */
import type { EngineInterface } from 'claude-code'

import type { CiEvidence, Pilote, PiloteStep } from '../types'
import { defaultContract, protectedOptionLabel } from './contract'
import { tr } from './i18n'

type Dollar = EngineInterface

export type { CiEvidence }

/** Verdict d'une vérification faite par le mod ; `evidence` accompagne un verdict CI vert. */
export type Check = { ok: boolean; detail: string; evidence?: CiEvidence }

/** Nom court de l'outil ; le modèle l'appelle `mcp__orchestre__pilote`. */
export const PILOTE_TOOL = 'pilote'
export const PILOTE_TOOL_FULL = `mcp__orchestre__${PILOTE_TOOL}`
/** Échecs tolérés par étape avant la pause. */
export const MAX_ATTEMPTS = 3
/** Tours finis sans rapport d'étape avant la pause (évite une boucle de relances à vide). */
export const MAX_IDLE_TURNS = 2
/** Délai (ms) laissé au tour pour se refermer avant la relance automatique. */
export const CONTINUE_DELAY_MS = 800

export const PILOTE_OFF: Pilote = {
  isOn: false,
  step: 'cadrage',
  isPaused: false,
  isProdAllowed: false,
  attempts: 0,
  idleTurns: 0,
}

/** Étapes affichées dans le bandeau, dans l'ordre. */
export const steps = (): { id: PiloteStep; label: string }[] => [
  { id: 'cadrage', label: tr('Cadrage', 'Scoping') },
  { id: 'tests', label: tr('Tests locaux', 'Local tests') },
  { id: 'ci', label: 'CI' },
  { id: 'prod', label: tr('Prod', 'Production') },
]

export const stepLabel = (s: PiloteStep) => steps().find(x => x.id === s)?.label ?? tr('Terminé', 'Done')

/** Exécution autonome en cours : plus de questions, relance automatique à la fin de chaque tour. */
export const isAutonomous = (p: Pilote) => p.isOn && !p.isPaused && p.step !== 'cadrage' && p.step !== 'fini'

// ---- classement des commandes ------------------------------------------------------

/** Déploiements et migrations : seulement à l'étape prod, prod autorisée et CI vérifiée verte. */
const DEPLOY_RE =
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?deploy\b|\bvercel\b.*--prod|\bkubectl\s+apply|\bterraform\s+apply|\bfly\s+deploy|\bfirebase\s+deploy|\bhelm\s+(install|upgrade)|\bdb:migrate|\bmigrate\s+(up|deploy)|\bprisma\s+migrate\s+deploy|\balembic\s+upgrade|\bmanage\.py\s+migrate|\bgh\s+workflow\s+run\s+\S*(deploy|release|prod)/i

/** Destructeur ou irréversible : toujours refusé pendant l'autonomie (personne n'est là pour dire non). */
const DESTRUCTIVE_RE =
  /\brm\s+-[a-zA-Z]*(r[a-zA-Z]*f|f[a-zA-Z]*r)|\bgit\s+reset\s+--hard|\bDROP\s+(TABLE|DATABASE)|\bgit\s+push\b.*(--force\b|\s-f\b)|\bgit\s+clean\s+-[a-zA-Z]*f|\bgit\s+branch\s+-D\b/i

export type CallKind = 'deploy' | 'destructive' | 'other'

export const classify = (command: string): CallKind =>
  DESTRUCTIVE_RE.test(command) ? 'destructive' : DEPLOY_RE.test(command) ? 'deploy' : 'other'

// ---- transitions ---------------------------------------------------------------------

const after = (p: Pilote, s: PiloteStep): PiloteStep =>
  s === 'tests' ? 'ci' : s === 'ci' ? (p.isProdAllowed ? 'prod' : 'fini') : 'fini'

export type Report = { etape: PiloteStep; statut: 'ok' | 'echec'; resume?: string }
export type Outcome = { next: Pilote; text: string }

/**
 * Rapport d'étape du modèle. `ci` est la vérification faite par le mod (exigée pour valider l'étape CI).
 * Retourne le nouvel état et ce que le modèle lit en réponse.
 */
export const applyReport = (p: Pilote, r: Report, check?: Check): Outcome => {
  if (!p.isOn) return { next: p, text: tr('Pilote inactif : rien à signaler.', 'Pilot inactive: nothing to report.') }
  if (p.step === 'cadrage') return { next: p, text: tr('Cadrage en cours : appelle d’abord le pilote avec action « cadrage_fini ».', 'Scoping in progress: first call the pilot with action "cadrage_fini".') }
  if (p.step === 'fini') return { next: p, text: tr('Pilote terminé : plus rien à faire.', 'Pilot finished: nothing left to do.') }
  if (p.isPaused) return { next: p, text: tr('Pilote en pause : arrête-toi et explique la situation à l’utilisateur.', 'Pilot paused: stop and explain the situation to the user.') }
  if (r.etape !== p.step) return { next: p, text: tr(`Étape attendue : « ${stepLabel(p.step)} ». Termine-la avant de passer à la suite.`, `Expected step: "${stepLabel(p.step)}". Finish it before moving on.`) }

  const base = { ...p, idleTurns: 0 }
  if (r.statut === 'echec') {
    const text = (n: number) => tr(`Échec ${n}/${MAX_ATTEMPTS} pour « ${stepLabel(p.step)} » : corrige la cause, puis relance l’étape.`, `Failure ${n}/${MAX_ATTEMPTS} on "${stepLabel(p.step)}": fix the cause, then run the step again.`)
    const why = r.resume ? `${tr('échec signalé', 'failure reported')} : ${r.resume}` : tr('échec signalé', 'failure reported')
    return countFailure({ ...base, proof: undefined }, text, tr(`${stepLabel(p.step)} : échec`, `${stepLabel(p.step)}: failure`), why)
  }
  if (!check?.ok) {
    const detail = check?.detail ?? tr('vérification impossible', 'check impossible')
    const text = (n: number) =>
      tr(`Rapport « ${stepLabel(p.step)} ok » refusé (${n}/${MAX_ATTEMPTS}) : le mod ne le constate pas (${detail}). ${refusalHint(p.step)}`, `Report "${stepLabel(p.step)} ok" refused (${n}/${MAX_ATTEMPTS}): the mod does not see it (${detail}). ${refusalHint(p.step)}`)
    return countFailure(base, text, tr(`${stepLabel(p.step)} non validée : ${detail}`, `${stepLabel(p.step)} not validated: ${detail}`), `${tr('rapport refusé', 'report refused')} : ${detail}`)
  }
  const step = after(p, p.step)
  const note = step === 'fini' ? tr('Terminé.', 'Done.') : `${stepLabel(p.step)}${tr(' : OK', ': OK')}`
  const text =
    step === 'fini'
      ? tr(`Pilote terminé${p.isProdAllowed ? ' : la prod est livrée' : ' (prod non autorisée au cadrage)'}. Fais un bilan court à l’utilisateur.`, `Pilot finished${p.isProdAllowed ? ': production is delivered' : ' (production not allowed at scoping)'}. Give the user a short summary.`)
      : tr(`« ${stepLabel(p.step)} » validée. Étape suivante : « ${stepLabel(step)} ». Continue sans poser de question.`, `"${stepLabel(p.step)}" validated. Next step: "${stepLabel(step)}". Carry on without asking questions.`)
  const ci = p.step === 'ci' ? check.evidence : p.ci
  return { next: { ...base, step, attempts: 0, note, proof: undefined, ci, reasons: undefined }, text }
}

const refusalHint = (step: PiloteStep) =>
  step === 'ci'
    ? tr('Attends la fin de la CI (gh run watch), corrige si elle échoue, puis signale à nouveau l’étape CI.', 'Wait for CI to finish (gh run watch), fix it if it fails, then report the CI step again.')
    : step === 'tests'
      ? tr('Lance la commande de test du projet, et son linter s’il en a un (chacune seule, sans pipe ni enchaînement), puis signale à nouveau l’étape.', 'Run the project’s test command, and its linter if it has one (each alone, no pipe or chaining), then report the step again.')
      : tr('Lance la commande de déploiement convenue (seule, sans enchaînement), puis signale à nouveau l’étape.', 'Run the agreed deployment command (alone, no chaining), then report the step again.')

/** Un échec (signalé, ou rapport refusé faute de preuve) : une tentative de plus, pause à MAX_ATTEMPTS. */
const countFailure = (base: Pilote, text: (attempts: number) => string, label: string, why: string): Outcome => {
  const attempts = base.attempts + 1
  const step = stepLabel(base.step)
  const reasons = addReason(base.reasons, why)
  if (attempts >= MAX_ATTEMPTS) {
    const note = tr(`${step} : ${MAX_ATTEMPTS} échecs, pilote en pause.`, `${step}: ${MAX_ATTEMPTS} failures, pilot paused.`)
    return { next: { ...base, attempts, reasons, isPaused: true, note }, text: `${note} ${tr('Arrête-toi et explique la situation à l’utilisateur.', 'Stop and explain the situation to the user.')}` }
  }
  return { next: { ...base, attempts, reasons, note: `${label} ${attempts}/${MAX_ATTEMPTS}` }, text: text(attempts) }
}

const REASONS_MAX = 8
const REASON_MAX = 240

/** Ajoute un motif de refus ou d'échec (copie, borné aux REASONS_MAX derniers) : lu pour l'entrée `failed_pause`. */
export const addReason = (reasons: readonly string[] | undefined, why: string): string[] =>
  [...(reasons ?? []), why.length > REASON_MAX ? `${why.slice(0, REASON_MAX - 1)}…` : why].slice(-REASONS_MAX)

/** Réponse de la personne à la question de lancement posée par le mod à la fin du cadrage. */
export const launchOptions = (): string[] => [
  tr('Oui, jusqu’en prod si la CI est verte (Recommandé)', 'Yes, all the way to production if CI is green (Recommended)'),
  tr('Oui, mais sans la prod', 'Yes, but without production'),
  // AskUserQuestion admet 4 options au plus : « continuer le cadrage » n'a plus la sienne (fermer le dialogue ou écrire un texte libre y revient).
  protectedOptionLabel(),
  tr('Planifier pour plus tard', 'Plan for later'),
]

/** `baseSha` : HEAD au moment du feu vert, point de départ de la différence git du contrat du plan. */
export const applyLaunch = (p: Pilote, answer: string | undefined, baseSha?: string): Outcome => {
  const options = launchOptions()
  const isProtectedAllowed = answer === options[2]
  if (answer === options[0] || answer === options[1] || isProtectedAllowed) {
    const next: Pilote = {
      ...p,
      step: 'tests',
      // L'option « tests et CI modifiables » est le feu vert complet (jusqu'en prod si la CI est verte), protection levée.
      isProdAllowed: answer === options[0] || isProtectedAllowed,
      contract: { ...defaultContract(baseSha), isProtectedAllowed },
      attempts: 0,
      idleTurns: 0,
      isPaused: false,
      proof: undefined,
      ci: undefined,
      reasons: undefined,
      approvedHash: undefined,
      releasedHash: undefined,
      isRated: undefined,
      note: tr('Exécution autonome lancée.', 'Autonomous run started.'),
    }
    return { next, text: `${tr('Lancement validé par l’utilisateur.', 'Launch approved by the user.')}\n${autonomyRule(next)}` }
  }
  if (answer === options[3]) {
    return {
      next: { ...PILOTE_OFF },
      text: tr('L’utilisateur garde ce plan pour plus tard : le mod l’a rangé dans le tableau des chantiers (plan défini). Arrête-toi ici et confirme-le en une phrase.', 'The user is keeping this plan for later: the mod has filed it in the workstream board (plan ready). Stop here and confirm it in one sentence.'),
    }
  }
  const why = answer ? tr(`L’utilisateur a répondu « ${answer} »`, `The user answered "${answer}"`) : tr('La question a été fermée sans réponse', 'The question was closed without an answer')
  return { next: p, text: `${why}${tr(' : le cadrage continue. Complète tes questions, puis rappelle le pilote avec « cadrage_fini ».', ': scoping continues. Complete your questions, then call the pilot again with "cadrage_fini".')}` }
}

/** Fin d'un tour en autonomie : relancer, ou mettre en pause (tour interrompu, trop de tours à vide). */
export const onTurnEnd = (p: Pilote, isAnswer: boolean, hasReported: boolean): { next: Pilote; shouldContinue: boolean } => {
  if (!isAutonomous(p)) return { next: p, shouldContinue: false }
  if (!isAnswer) return { next: { ...p, isPaused: true, note: tr('Tour interrompu : pilote en pause.', 'Turn interrupted: pilot paused.') }, shouldContinue: false }
  const idleTurns = hasReported ? 0 : p.idleTurns + 1
  if (idleTurns > MAX_IDLE_TURNS) {
    return { next: { ...p, idleTurns, isPaused: true, note: tr('Aucun rapport d’étape : pilote en pause.', 'No step report: pilot paused.') }, shouldContinue: false }
  }
  return { next: { ...p, idleTurns }, shouldContinue: true }
}

export const continueMessage = (p: Pilote) =>
  tr(
    `Pilote : poursuis en autonomie l’étape « ${stepLabel(p.step)} », puis signale-la avec l’outil ${PILOTE_TOOL_FULL}.`,
    `Pilot: carry on with the "${stepLabel(p.step)}" step on your own, then report it with the ${PILOTE_TOOL_FULL} tool.`,
  )

// ---- consignes du prompt système ----------------------------------------------------------

/** Consigne de cadrage, ajoutée au premier message de la personne une fois le pilote activé. */
export const cadrageRule = () =>
  tr(
    [
      'Mode PILOTE actif — phase de CADRAGE.',
      'Avant de modifier quoi que ce soit : analyse la demande et le projet (fichiers, scripts de test, CI, commande de déploiement).',
      'Puis pose TOUTES tes questions de décision avec AskUserQuestion (au plus 4 par appel ; plusieurs appels si besoin), chaque fois avec l’option recommandée en premier, suffixée « (Recommandé) », et une description courte fondée sur ce que tu as vu dans le projet.',
      'Couvre au minimum : périmètre et approche, commande des tests locaux, branche ou PR à pousser, commande de déploiement en prod.',
      'DOULEUR ATTENDUE : pour chaque décision, estime la probabilité de devoir la changer × le coût du changement. Ne pose à l’utilisateur que les décisions coûteuses à défaire (schéma de données, API publique, migrations, formats de fichiers, choix d’infrastructure, sécurité) ; tranche seul les autres, sans question.',
      `Quand tu as toutes les réponses, appelle ${PILOTE_TOOL_FULL} avec action « cadrage_fini » et un résumé du plan (étapes et commandes), plus decisions_couteuses : la liste des décisions coûteuses à défaire (une phrase courte chacune ; vide s’il n’y en a pas). Le mod demandera alors le feu vert à l’utilisateur.`,
    ].join('\n'),
    [
      'PILOT mode on — SCOPING phase.',
      'Before changing anything: analyse the request and the project (files, test scripts, CI, deployment command).',
      'Then ask ALL your decision questions with AskUserQuestion (at most 4 per call; several calls if needed), each time with the recommended option first, suffixed "(Recommended)", and a short description based on what you saw in the project.',
      'Cover at least: scope and approach, local test command, branch or PR to push, production deployment command.',
      'EXPECTED PAIN: for each decision, estimate the probability that it will have to change × the cost of changing it. Ask the user only about decisions that are costly to undo (data schema, public API, migrations, file formats, infrastructure choices, security); settle the others yourself, without asking.',
      `Once you have every answer, call ${PILOTE_TOOL_FULL} with action "cadrage_fini" and a summary of the plan (steps and commands), plus decisions_couteuses: the list of the costly-to-undo decisions (one short sentence each; empty if none). The mod will then ask the user for the green light.`,
    ].join('\n'),
  )

/** Ligne de consigne sur le contrat du plan (aucune si pas de contrat ou si la personne a levé la protection). */
const protectedRule = (p: Pilote, isFrench: boolean): string[] =>
  p.contract && !p.contract.isProtectedAllowed
    ? [
        isFrench
          ? `CONTRAT : ne modifie pas ces fichiers (${p.contract.protectedGlobs.join(', ')}). Le mod le contrôle par git et met le pilote en pause sans question.`
          : `CONTRACT: do not modify these files (${p.contract.protectedGlobs.join(', ')}). The mod checks it through git and pauses the pilot without a question.`,
      ]
    : []

const autonomyRule = (p: Pilote) =>
  tr(
    [
      `Mode PILOTE — exécution AUTONOME. Étape en cours : « ${stepLabel(p.step)} ». Prod ${p.isProdAllowed ? 'AUTORISÉE si la CI est verte' : 'NON autorisée'}.`,
      'Ne pose aucune question : AskUserQuestion est refusée. Décide selon les réponses du cadrage.',
      `Enchaîne les étapes et signale chacune avec ${PILOTE_TOOL_FULL} (action « etape », etape tests|ci|prod, statut ok|echec, resume) :`,
      '1. tests : implémente, puis lance les tests locaux (et le linter du projet s’il en a un : chaque commande seule) ;',
      '2. ci : commit, push sur la branche convenue, attends la CI (gh run watch) ; le mod vérifie lui-même qu’elle est verte ;',
      '3. prod : seulement si autorisée, lance la commande de déploiement convenue, puis vérifie le résultat.',
      ...protectedRule(p, true),
      `Échec : corrige et relance (${MAX_ATTEMPTS} tentatives par étape, puis pause). Commandes destructrices (rm -rf, reset --hard, DROP, push --force) refusées.`,
    ].join('\n'),
    [
      `PILOT mode — AUTONOMOUS run. Current step: "${stepLabel(p.step)}". Production ${p.isProdAllowed ? 'ALLOWED if CI is green' : 'NOT allowed'}.`,
      'Ask no questions: AskUserQuestion is refused. Decide based on the scoping answers.',
      `Work through the steps and report each one with ${PILOTE_TOOL_FULL} (action "etape", etape tests|ci|prod, statut ok|echec, resume):`,
      '1. tests: implement, then run the local tests (and the project’s linter if it has one: each command alone);',
      '2. ci: commit, push to the agreed branch, wait for CI (gh run watch); the mod checks for itself that it is green;',
      '3. prod: only if allowed, run the agreed deployment command, then check the result.',
      ...protectedRule(p, false),
      `Failure: fix and retry (${MAX_ATTEMPTS} attempts per step, then pause). Destructive commands (rm -rf, reset --hard, DROP, push --force) are refused.`,
    ].join('\n'),
  )

export const toolDescription = () =>
  tr(
    'Pilote automatique de la session. action « cadrage_fini » : toutes les décisions sont prises, resume = le plan ; ' +
      'le mod demande le feu vert à l’utilisateur. action « etape » : signale la fin d’une étape (etape tests|ci|prod, statut ok|echec, resume). ' +
      'La réponse dit quoi faire ensuite.',
    'The session’s automatic pilot. action "cadrage_fini": every decision is made, resume = the plan; ' +
      'the mod asks the user for the green light. action "etape": reports the end of a step (etape tests|ci|prod, statut ok|echec, resume). ' +
      'The reply says what to do next.',
  )

export const toolSchema = () => ({
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['cadrage_fini', 'etape'] },
    etape: { type: 'string', enum: ['tests', 'ci', 'prod'] },
    statut: { type: 'string', enum: ['ok', 'echec'] },
    resume: { type: 'string', description: tr('Plan (cadrage) ou bilan de l’étape, en quelques lignes.', 'Plan (scoping) or step summary, in a few lines.') },
    decisions_couteuses: {
      type: 'array',
      items: { type: 'string' },
      description: tr('Cadrage seulement : décisions coûteuses à défaire (schéma, API publique, migrations, formats, infrastructure, sécurité).', 'Scoping only: decisions costly to undo (schema, public API, migrations, formats, infrastructure, security).'),
    },
  },
  required: ['action'],
})

// ---- vérification de la CI (par le mod, avec gh) ----------------------------------------

type Run = { databaseId?: number; status?: string; conclusion?: string; headSha?: string; name?: string; workflowName?: string; url?: string }
const CI_TIMEOUT_MS = 20_000
const RUNS_LIMIT = '30'
const RUN_FIELDS = 'databaseId,status,conclusion,headSha,name,workflowName,url'
const failed = (detail: string): Check => ({ ok: false, detail })

/** `owner/repo` du dépôt courant, lu par gh. */
async function repoName($: Dollar): Promise<string | undefined> {
  const r = await $.process.run(['gh', 'repo', 'view', '--json', 'nameWithOwner'], { timeoutMs: CI_TIMEOUT_MS })
  if (r.exitCode !== 0) return undefined
  return (JSON.parse(r.stdout) as { nameWithOwner?: string }).nameWithOwner || undefined
}

/** La CI du commit courant est-elle entièrement verte ? Lu avec `git` et `gh`, jamais sur la parole du modèle. */
export async function ciStatus($: Dollar): Promise<Check> {
  try {
    const sha = (await $.process.run(['git', 'rev-parse', 'HEAD'])).stdout.trim()
    const branch = (await $.process.run(['git', 'branch', '--show-current'])).stdout.trim()
    if (!sha || !branch) return failed(tr('pas de commit ou de branche courante', 'no current commit or branch'))
    const repo = await repoName($)
    if (!repo) return failed(tr('dépôt GitHub introuvable (gh repo view)', 'GitHub repository not found (gh repo view)'))
    const r = await $.process.run(['gh', 'run', 'list', '--commit', sha, '--repo', repo, '--limit', RUNS_LIMIT, '--json', RUN_FIELDS], { timeoutMs: CI_TIMEOUT_MS })
    if (r.exitCode !== 0) return failed(tr(`gh run list a échoué : ${r.stderr.trim().slice(0, 160)}`, `gh run list failed: ${r.stderr.trim().slice(0, 160)}`))
    const runs: unknown = JSON.parse(r.stdout)
    if (!Array.isArray(runs)) return failed(tr('réponse de gh illisible', 'unreadable gh answer'))
    return judgeRuns(runs as Run[], sha, branch, repo, await $.clock.now())
  } catch (err) {
    return failed(tr(`vérification impossible (${String(err).slice(0, 160)})`, `check impossible (${String(err).slice(0, 160)})`))
  }
}

const runName = (x: Run) => x.workflowName || x.name || '?'

/** Verdict sur les exécutions de CI du commit `sha` (pur, testable) : au moins un run `success`, aucun en cours ni rouge. */
export const judgeRuns = (runs: readonly Run[], sha: string, branch: string, repo = '', at = 0): Check => {
  const mine = runs.filter(x => x.headSha === sha)
  const short = sha.slice(0, 7)
  if (mine.length === 0) return failed(tr(`aucune CI pour ${short} sur ${branch} (commit poussé ?)`, `no CI for ${short} on ${branch} (commit pushed?)`))
  const pending = mine.filter(x => x.status !== 'completed')
  if (pending.length > 0) return failed(tr(`CI en cours : ${pending.map(runName).join(', ')}`, `CI running: ${pending.map(runName).join(', ')}`))
  const bad = mine.filter(x => x.conclusion !== 'success' && x.conclusion !== 'skipped' && x.conclusion !== 'neutral')
  if (bad.length > 0) return failed(tr(`CI rouge : ${bad.map(x => `${runName(x)} (${x.conclusion})`).join(', ')}`, `CI red: ${bad.map(x => `${runName(x)} (${x.conclusion})`).join(', ')}`))
  if (!mine.some(x => x.conclusion === 'success')) return failed(tr(`aucun run réussi pour ${short} (tous skipped/neutral)`, `no successful run for ${short} (all skipped/neutral)`))
  const evidence: CiEvidence = {
    sha,
    repo,
    branch,
    at,
    runs: mine.map(x => ({ id: String(x.databaseId ?? ''), workflow: runName(x), url: x.url ?? '', conclusion: x.conclusion ?? '' })),
  }
  return { ok: true, detail: tr(`CI verte pour ${short} (${branch})`, `CI green for ${short} (${branch})`), evidence }
}
