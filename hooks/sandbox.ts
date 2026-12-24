/**
 * Bac à sable de Claude Code et autonomie. Les garde-fous du mod (motifs DEPLOY_RE / DESTRUCTIVE_RE) sont des listes,
 * donc contournables : le vrai garde-fou d'une autonomie pleine est le bac à sable de Claude Code. Ce module LIT les
 * réglages `sandbox` (jamais d'écriture) et dit si l'autonomie peut être activée.
 *
 * Ce que la lecture ne confirme pas : `$.settings.read()` rend les réglages fusionnés (type `Record<string, unknown>`),
 * pas l'état réel du moteur. Un bac à sable activé dans les réglages peut être indisponible sur la machine (plateforme
 * non prise en charge, dépendance absente) ; seul `failIfUnavailable: true` le rend bloquant. Un basculement fait en
 * cours de session par la commande `/sandbox` n'est pas relu ici avant le prochain `settings.read`.
 */
import type { EngineInterface } from 'claude-code'

import { tr } from './i18n'

type Dollar = EngineInterface

export type SandboxState = 'active' | 'inactive' | 'unknown'
export type SandboxReport = { readonly state: SandboxState; readonly reasons: readonly string[] }

/** Contrôle d'une demande d'autonomie : `allowed` faux = refus (`message`) ; `warning` = autorisé avec réserve. */
export type AutoCheck = { readonly allowed: boolean; readonly message?: string; readonly warning?: string }

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Pure : classe un objet de réglages (fusionnés). Actif = activé ET contournement hors bac à sable interdit. */
export function classifySandbox(settings: unknown): SandboxReport {
  if (!isRecord(settings)) return { state: 'unknown', reasons: [tr('réglages illisibles', 'settings unreadable')] }
  const raw = settings.sandbox
  if (raw === undefined) return { state: 'inactive', reasons: [tr('sandbox.enabled absent (désactivé par défaut)', 'sandbox.enabled absent (off by default)')] }
  if (!isRecord(raw)) return { state: 'unknown', reasons: [tr('la clé sandbox n’est pas un objet', 'the sandbox key is not an object')] }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return { state: 'unknown', reasons: [tr('sandbox.enabled n’est pas un booléen', 'sandbox.enabled is not a boolean')] }
  if (raw.allowUnsandboxedCommands !== undefined && typeof raw.allowUnsandboxedCommands !== 'boolean') {
    return { state: 'unknown', reasons: [tr('sandbox.allowUnsandboxedCommands n’est pas un booléen', 'sandbox.allowUnsandboxedCommands is not a boolean')] }
  }
  const reasons: string[] = []
  if (raw.enabled !== true) reasons.push(tr('sandbox.enabled n’est pas true', 'sandbox.enabled is not true'))
  // Absent, ce réglage vaut true côté Claude Code : seul un false explicite ferme le contournement.
  if (raw.allowUnsandboxedCommands !== false) reasons.push(tr('sandbox.allowUnsandboxedCommands n’est pas false (commandes hors bac à sable permises)', 'sandbox.allowUnsandboxedCommands is not false (unsandboxed commands allowed)'))
  if (reasons.length > 0) return { state: 'inactive', reasons }
  const soft = raw.failIfUnavailable === true ? [] : [tr('sandbox.failIfUnavailable n’est pas true : sans bac à sable disponible, Claude Code continue sans', 'sandbox.failIfUnavailable is not true: with no sandbox available, Claude Code carries on without')]
  return { state: 'active', reasons: soft }
}

/** Lit les réglages fusionnés puis classe ; une lecture qui échoue donne `unknown` (avertir, ne pas bloquer). */
export async function readSandbox($: Dollar): Promise<SandboxReport> {
  try {
    return classifySandbox(await $.settings.read())
  } catch (err) {
    $.ui.log(`orchestre : réglages sandbox illisibles (${String(err)})`, { to: 'debug' })
    return { state: 'unknown', reasons: [tr('lecture des réglages impossible', 'could not read the settings')] }
  }
}

let isSandboxRequired = false // option du mod `requireSandboxForAuto` (défaut : faux : l'autonomie ne dépend pas du bac à sable)

/** Option `requireSandboxForAuto` : seule la valeur `true` l'active. */
export function setRequireSandbox(value: unknown): void {
  isSandboxRequired = value === true || String(value ?? '').toLowerCase() === 'true'
}

/** Ce que la personne doit changer dans les réglages de Claude Code (le mod ne les modifie jamais). */
function refusalText(reasons: readonly string[]): string {
  return tr(
    `Autonomie refusée : le bac à sable de Claude Code n’est pas actif (${reasons.join(' ; ')}). Les garde-fous du mod sont des listes de motifs contournables. Dans les réglages de Claude Code, mets sandbox.enabled à true et sandbox.allowUnsandboxedCommands à false (commande /sandbox ou settings.json), ou désactive l’option requireSandboxForAuto du mod.`,
    `Autonomy refused: the Claude Code sandbox is not active (${reasons.join('; ')}). The mod's guards are bypassable pattern lists. In Claude Code settings, set sandbox.enabled to true and sandbox.allowUnsandboxedCommands to false (/sandbox command or settings.json), or turn off the mod's requireSandboxForAuto option.`,
  )
}

const unknownWarning = () =>
  tr(
    'Attention : l’état du bac à sable de Claude Code est illisible, l’autonomie est autorisée sans cette protection confirmée.',
    'Warning: the Claude Code sandbox state is unreadable, autonomy is allowed without that protection confirmed.',
  )

/** Contrôle commun au bouton Auto, à l'héritage et au pilote autonome. */
export async function checkSandboxForAuto($: Dollar): Promise<AutoCheck> {
  if (!isSandboxRequired) return { allowed: true }
  const report = await readSandbox($)
  if (report.state === 'inactive') return { allowed: false, message: refusalText(report.reasons) }
  if (report.state === 'unknown') return { allowed: true, warning: unknownWarning() }
  return { allowed: true }
}
