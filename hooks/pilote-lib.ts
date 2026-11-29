/**
 * PILOTE : une session passe par un CADRAGE (Claude pose toutes ses questions d'un coup, avec une option
 * recommandée), puis travaille seule : tests locaux → CI → prod, l'une après l'autre.
 *
 * Ce fichier ne garde aucun état : transitions pures, consignes du prompt système, classement des
 * commandes, et la vérification de la CI (gh), faite par le mod lui-même et non sur la parole du modèle.
 * L'état vit dans l'atome `pilote` de register.tsx.
 */
import type { EngineInterface } from 'claude-code'

import type { Pilote, PiloteStep } from '../types'

type Dollar = EngineInterface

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
export const STEPS: { id: PiloteStep; label: string }[] = [
  { id: 'cadrage', label: 'Cadrage' },
  { id: 'tests', label: 'Tests locaux' },
  { id: 'ci', label: 'CI' },
  { id: 'prod', label: 'Prod' },
]

export const stepLabel = (s: PiloteStep) => STEPS.find(x => x.id === s)?.label ?? 'Terminé'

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
export const applyReport = (p: Pilote, r: Report, ci?: { ok: boolean; detail: string }): Outcome => {
  if (!p.isOn) return { next: p, text: 'Pilote inactif : rien à signaler.' }
  if (p.step === 'cadrage') return { next: p, text: 'Cadrage en cours : appelle d’abord le pilote avec action « cadrage_fini ».' }
  if (p.step === 'fini') return { next: p, text: 'Pilote terminé : plus rien à faire.' }
  if (r.etape !== p.step) return { next: p, text: `Étape attendue : « ${stepLabel(p.step)} ». Termine-la avant de passer à la suite.` }

  const base = { ...p, idleTurns: 0 }
  if (r.statut === 'echec') {
    const attempts = p.attempts + 1
    if (attempts >= MAX_ATTEMPTS) {
      const note = `${stepLabel(p.step)} : ${MAX_ATTEMPTS} échecs, pilote en pause.`
      return { next: { ...base, attempts, isPaused: true, note }, text: `${note} Arrête-toi et explique la situation à l’utilisateur.` }
    }
    return {
      next: { ...base, attempts, note: `${stepLabel(p.step)} : échec ${attempts}/${MAX_ATTEMPTS}` },
      text: `Échec ${attempts}/${MAX_ATTEMPTS} pour « ${stepLabel(p.step)} » : corrige la cause, puis relance l’étape.`,
    }
  }
  if (p.step === 'ci' && !ci?.ok) {
    const detail = ci?.detail ?? 'vérification impossible'
    return {
      next: { ...base, note: `CI non validée : ${detail}` },
      text: `Le mod ne constate pas de CI verte (${detail}). Attends la fin de la CI (gh run watch), corrige si elle échoue, puis signale à nouveau l’étape CI.`,
    }
  }
  const step = after(p, p.step)
  const note = step === 'fini' ? 'Terminé.' : `${stepLabel(p.step)} : OK`
  const text =
    step === 'fini'
      ? `Pilote terminé${p.isProdAllowed ? ' : la prod est livrée' : ' (prod non autorisée au cadrage)'}. Fais un bilan court à l’utilisateur.`
      : `« ${stepLabel(p.step)} » validée. Étape suivante : « ${stepLabel(step)} ». Continue sans poser de question.`
  return { next: { ...base, step, attempts: 0, note }, text }
}

/** Réponse de la personne à la question de lancement posée par le mod à la fin du cadrage. */
export const LAUNCH_OPTIONS = [
  'Oui, jusqu’en prod si la CI est verte (Recommandé)',
  'Oui, mais sans la prod',
  'Non, continuer le cadrage',
  'Planifier pour plus tard',
] as const

export const applyLaunch = (p: Pilote, answer: string | undefined): Outcome => {
  if (answer === LAUNCH_OPTIONS[0] || answer === LAUNCH_OPTIONS[1]) {
    const next: Pilote = {
      ...p,
      step: 'tests',
      isProdAllowed: answer === LAUNCH_OPTIONS[0],
      attempts: 0,
      idleTurns: 0,
      isPaused: false,
      note: 'Exécution autonome lancée.',
    }
    return { next, text: `Lancement validé par l’utilisateur.\n${autonomyRule(next)}` }
  }
  if (answer === LAUNCH_OPTIONS[3]) {
    return {
      next: { ...PILOTE_OFF },
      text: 'L’utilisateur garde ce plan pour plus tard : le mod l’a rangé dans le tableau des chantiers (plan défini). Arrête-toi ici et confirme-le en une phrase.',
    }
  }
  const why = answer ? `L’utilisateur a répondu « ${answer} »` : 'La question a été fermée sans réponse'
  return { next: p, text: `${why} : le cadrage continue. Complète tes questions, puis rappelle le pilote avec « cadrage_fini ».` }
}

/** Fin d'un tour en autonomie : relancer, ou mettre en pause (tour interrompu, trop de tours à vide). */
export const onTurnEnd = (p: Pilote, isAnswer: boolean, hasReported: boolean): { next: Pilote; shouldContinue: boolean } => {
  if (!isAutonomous(p)) return { next: p, shouldContinue: false }
  if (!isAnswer) return { next: { ...p, isPaused: true, note: 'Tour interrompu : pilote en pause.' }, shouldContinue: false }
  const idleTurns = hasReported ? 0 : p.idleTurns + 1
  if (idleTurns > MAX_IDLE_TURNS) {
    return { next: { ...p, idleTurns, isPaused: true, note: 'Aucun rapport d’étape : pilote en pause.' }, shouldContinue: false }
  }
  return { next: { ...p, idleTurns }, shouldContinue: true }
}

export const continueMessage = (p: Pilote) =>
  `Pilote : poursuis en autonomie l’étape « ${stepLabel(p.step)} », puis signale-la avec l’outil ${PILOTE_TOOL_FULL}.`

// ---- consignes du prompt système ----------------------------------------------------------

/** Consigne de cadrage, ajoutée au premier message de la personne une fois le pilote activé. */
export const CADRAGE_RULE = [
  'Mode PILOTE actif — phase de CADRAGE.',
  'Avant de modifier quoi que ce soit : analyse la demande et le projet (fichiers, scripts de test, CI, commande de déploiement).',
  'Puis pose TOUTES tes questions de décision avec AskUserQuestion (au plus 4 par appel ; plusieurs appels si besoin), chaque fois avec l’option recommandée en premier, suffixée « (Recommandé) », et une description courte fondée sur ce que tu as vu dans le projet.',
  'Couvre au minimum : périmètre et approche, commande des tests locaux, branche ou PR à pousser, commande de déploiement en prod.',
  `Quand tu as toutes les réponses, appelle ${PILOTE_TOOL_FULL} avec action « cadrage_fini » et un résumé du plan (étapes et commandes). Le mod demandera alors le feu vert à l’utilisateur.`,
].join('\n')

const autonomyRule = (p: Pilote) =>
  [
    `Mode PILOTE — exécution AUTONOME. Étape en cours : « ${stepLabel(p.step)} ». Prod ${p.isProdAllowed ? 'AUTORISÉE si la CI est verte' : 'NON autorisée'}.`,
    'Ne pose aucune question : AskUserQuestion est refusée. Décide selon les réponses du cadrage.',
    `Enchaîne les étapes et signale chacune avec ${PILOTE_TOOL_FULL} (action « etape », etape tests|ci|prod, statut ok|echec, resume) :`,
    '1. tests : implémente, puis lance les tests locaux ;',
    '2. ci : commit, push sur la branche convenue, attends la CI (gh run watch) ; le mod vérifie lui-même qu’elle est verte ;',
    '3. prod : seulement si autorisée, lance la commande de déploiement convenue, puis vérifie le résultat.',
    `Échec : corrige et relance (${MAX_ATTEMPTS} tentatives par étape, puis pause). Commandes destructrices (rm -rf, reset --hard, DROP, push --force) refusées.`,
  ].join('\n')


export const TOOL_DESCRIPTION =
  'Pilote automatique de la session. action « cadrage_fini » : toutes les décisions sont prises, resume = le plan ; ' +
  'le mod demande le feu vert à l’utilisateur. action « etape » : signale la fin d’une étape (etape tests|ci|prod, statut ok|echec, resume). ' +
  'La réponse dit quoi faire ensuite.'

export const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['cadrage_fini', 'etape'] },
    etape: { type: 'string', enum: ['tests', 'ci', 'prod'] },
    statut: { type: 'string', enum: ['ok', 'echec'] },
    resume: { type: 'string', description: 'Plan (cadrage) ou bilan de l’étape, en quelques lignes.' },
  },
  required: ['action'],
}

// ---- vérification de la CI (par le mod, avec gh) ----------------------------------------

type Run = { status?: string; conclusion?: string; headSha?: string; name?: string }
const CI_TIMEOUT_MS = 20_000
const RUNS_LIMIT = '20'

/** La CI du commit courant est-elle entièrement verte ? Lu avec `git` et `gh`, jamais sur la parole du modèle. */
export async function ciStatus($: Dollar): Promise<{ ok: boolean; detail: string }> {
  try {
    const sha = (await $.process.run(['git', 'rev-parse', 'HEAD'])).stdout.trim()
    const branch = (await $.process.run(['git', 'branch', '--show-current'])).stdout.trim()
    if (!sha || !branch) return { ok: false, detail: 'pas de commit ou de branche courante' }
    const r = await $.process.run(
      ['gh', 'run', 'list', '--branch', branch, '--limit', RUNS_LIMIT, '--json', 'status,conclusion,headSha,name'],
      { timeoutMs: CI_TIMEOUT_MS },
    )
    if (r.exitCode !== 0) return { ok: false, detail: `gh run list a échoué : ${r.stderr.trim().slice(0, 160)}` }
    return judgeRuns(JSON.parse(r.stdout) as Run[], sha, branch)
  } catch (err) {
    return { ok: false, detail: `vérification impossible (${String(err).slice(0, 160)})` }
  }
}

/** Verdict sur les exécutions de CI du commit `sha` (pur, testable). */
export const judgeRuns = (runs: readonly Run[], sha: string, branch: string): { ok: boolean; detail: string } => {
  const mine = runs.filter(x => x.headSha === sha)
  const short = sha.slice(0, 7)
  if (mine.length === 0) return { ok: false, detail: `aucune CI pour ${short} sur ${branch} (commit poussé ?)` }
  const pending = mine.filter(x => x.status !== 'completed')
  if (pending.length > 0) return { ok: false, detail: `CI en cours : ${pending.map(x => x.name ?? '?').join(', ')}` }
  const bad = mine.filter(x => x.conclusion !== 'success' && x.conclusion !== 'skipped' && x.conclusion !== 'neutral')
  if (bad.length > 0) return { ok: false, detail: `CI rouge : ${bad.map(x => `${x.name ?? '?'} (${x.conclusion})`).join(', ')}` }
  return { ok: true, detail: `CI verte pour ${short} (${branch})` }
}
