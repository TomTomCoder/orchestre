/**
 * Garde du registre : tant que le pilote est actif ou que le mode autonome est en marche, le modèle ne doit pas
 * réécrire `.orchestre/` (outils d'écriture) ni modifier `.orchestre/releases*` par Bash (redirection, tee,
 * sed -i, rm, mv, cp, truncate, node -e, python -c). La lecture reste permise. Garde propre au registre : elle
 * n'a rien à voir avec les listes de commandes sensibles ou destructrices du pilote.
 */
import { tr } from './i18n'

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const REGISTRE_PATH_RE = /(?:^|[\s'"=/])\.orchestre\/releases/
const ORCHESTRE_DIR_RE = /(?:^|\/)\.orchestre(?:\/|$)/
// `2>&1` et `>/dev/null` n'écrivent nulle part.
const NOISE_RE = /\d*>&\d+|\d*>>?\s*\/dev\/null/g
const WRITING_RE = />|\b(?:tee|rm|mv|cp|truncate)\b|\bsed\s+(?:-\w*i|--in-place)|\bnode\s+(?:-\w*e\b|--eval)|\bpython3?\s+-\w*c\b/

const deny = () =>
  tr(
    'Le registre des mises en prod (.orchestre/) est tenu par le mod : il ne se modifie pas pendant le pilote ou le mode autonome. Lecture seule.',
    'The release register (.orchestre/) is kept by the mod: it cannot be changed during the pilot or autonomous mode. Read-only.',
  )

/** Refus (texte) si l'appel écrirait dans le registre, undefined sinon. */
export const registreWriteDenial = (tool: string, input: Record<string, unknown>): string | undefined => {
  if (WRITE_TOOLS.has(tool)) {
    const path = String(input.file_path ?? input.notebook_path ?? input.path ?? '')
    return ORCHESTRE_DIR_RE.test(path.replace(/\\/g, '/')) ? deny() : undefined
  }
  if (tool !== 'Bash') return undefined
  const command = String(input.command ?? '')
  if (!REGISTRE_PATH_RE.test(command)) return undefined
  return WRITING_RE.test(command.replace(NOISE_RE, ' ')) ? deny() : undefined
}
