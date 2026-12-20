/**
 * CONTRAT DU PLAN : fichiers que l'exécution autonome n'a pas le droit de modifier (tests, CI, linter),
 * sauf accord donné au feu vert. Logique pure (aucun `$`) : les chemins modifiés viennent de git
 * (voir contract-check.ts), jamais des outils du modèle, donc `sed -i` ou `tee` ne contournent rien.
 *
 * Syntaxe des motifs (sous-ensemble de gitignore, sans dépendance) :
 *  - `*`  : n'importe quoi sauf `/` ; `**` : n'importe quoi, `/` compris ; `?` : un caractère hors `/` ;
 *  - motif sans `/` (hors fin) : s'applique à n'importe quelle profondeur (`*.test.*`, `biome.json`) ;
 *  - motif avec `/` au milieu ou au début : ancré à la racine du dépôt (`.github/workflows/`) ;
 *  - `/` final : dossier et tout son contenu (`tests/`).
 */
import type { Contract } from '../types'
import { tr } from './i18n'

export type { Contract }

/** Motifs protégés par défaut : fichiers de test, workflows de CI, configuration du linter. */
export const DEFAULT_PROTECTED_GLOBS: readonly string[] = [
  '*.test.*',
  '*.spec.*',
  '__tests__/',
  'tests/',
  'test/',
  '.github/workflows/',
  '.forgejo/workflows/',
  '.gitlab-ci.yml',
  'eslint.config.*',
  '.eslintrc*',
  'biome.json',
]

/** Nombre de fichiers cités dans un message avant « … ». */
export const LISTED_FILES_MAX = 8

export const defaultContract = (baseSha?: string): Contract => ({
  protectedGlobs: [...DEFAULT_PROTECTED_GLOBS],
  baseSha,
  isProtectedAllowed: false,
})

// ---- motifs ------------------------------------------------------------------------------

const REGEX_SPECIALS = /[.+^${}()|[\]\\]/

/** Un caractère littéral, échappé pour une expression régulière. */
const literal = (char: string): string => (REGEX_SPECIALS.test(char) ? `\\${char}` : char)

/** Corps d'un motif (sans `/` final) traduit en expression régulière. */
const translate = (body: string): string => {
  let out = ''
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!
    if (char === '*' && body[i + 1] === '*') {
      const isDirectoryWildcard = body[i + 2] === '/'
      out += isDirectoryWildcard ? '(?:.*/)?' : '.*'
      i += isDirectoryWildcard ? 2 : 1
    } else if (char === '*') out += '[^/]*'
    else if (char === '?') out += '[^/]'
    else out += literal(char)
  }
  return out
}

/** Expression régulière d'un motif (insensible à la casse : les disques macOS et Windows le sont). */
export const globToRegExp = (glob: string): RegExp => {
  const isDirectory = glob.endsWith('/')
  const body = glob.replace(/^\/+/, '').replace(/\/+$/, '')
  const isAnchored = glob.startsWith('/') || body.includes('/')
  const prefix = isAnchored ? '^' : '^(?:.*/)?'
  const suffix = isDirectory ? '/.*$' : '(?:/.*)?$'
  return new RegExp(`${prefix}${translate(body)}${suffix}`, 'i')
}

/** Chemin relatif normalisé : séparateurs `/`, sans `./` initial. */
export const normalizePath = (path: string): string => path.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')

export const matchesProtected = (path: string, globs: readonly string[]): boolean => {
  const clean = normalizePath(path)
  return clean !== '' && globs.some(glob => globToRegExp(glob).test(clean))
}

/** Chemins modifiés qui tombent sous le contrat ; vide si l'accord a été donné au feu vert. Sans doublon, ordre conservé. */
export const protectedChanges = (changedPaths: readonly string[], contract: Contract): string[] => {
  if (contract.isProtectedAllowed) return []
  const hits = changedPaths.map(normalizePath).filter(path => matchesProtected(path, contract.protectedGlobs))
  return [...new Set(hits)]
}

// ---- lecture de la sortie de git ---------------------------------------------------------------

const PORCELAIN_STATUS_WIDTH = 3
const RENAME_ARROW = ' -> '

/** Chemin tel qu'écrit par git : guillemets ôtés si le nom en demandait. */
const unquote = (path: string): string => (path.length >= 2 && path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1).replace(/\\(["\\])/g, '$1') : path)

/** Noms lus dans `git diff --name-only` : un chemin par ligne. */
export const parseNameOnly = (stdout: string): string[] => stdout.split('\n').map(l => unquote(l.trim())).filter(l => l !== '')

/** Chemins lus dans `git status --porcelain` : « XY chemin » ; une copie ou un renommage compte pour ses deux chemins. */
export const parsePorcelain = (stdout: string): string[] =>
  stdout
    .split('\n')
    .filter(line => line.trim() !== '')
    .flatMap(line => line.slice(PORCELAIN_STATUS_WIDTH).split(RENAME_ARROW))
    .map(unquote)
    .filter(path => path !== '')

// ---- textes ------------------------------------------------------------------------------------

/** Libellé de l'option du feu vert qui lève la protection (comparé tel quel à la réponse de la personne). */
export const protectedOptionLabel = (): string => tr('Feu vert · tests et CI modifiables', 'Green light · tests and CI editable')

/** Contrat montré en clair dans la question du feu vert. */
export const contractSection = (contract: Contract): string =>
  [
    tr('Contrat du plan (contrôlé par le mod, par différence git, pas par la parole du modèle) :', 'Plan contract (checked by the mod through a git diff, not on the model’s word):'),
    `  ${tr('fichiers protégés', 'protected files')} : ${contract.protectedGlobs.join(', ')}`,
    `  ${tr(
      'toute modification met le pilote en pause, sans question, aux étapes tests, CI et prod ; seule l’option « ' + protectedOptionLabel() + ' » (comme le feu vert complet, jusqu’en prod si la CI est verte) la permet.',
      'any change pauses the pilot, without a question, at the tests, CI and production steps; only the "' + protectedOptionLabel() + '" option (like the full green light, up to production if CI is green) allows it.',
    )}`,
  ].join('\n')

/** Phrase de pause : la liste des fichiers modifiés (bornée). */
export const violationNote = (files: readonly string[]): string => {
  const shown = files.slice(0, LISTED_FILES_MAX).join(', ')
  const more = files.length > LISTED_FILES_MAX ? ` … (+${files.length - LISTED_FILES_MAX})` : ''
  return tr(
    `Contrat du plan violé : fichier(s) protégé(s) modifié(s) sans accord au feu vert (${shown}${more}). Pilote en pause.`,
    `Plan contract violated: protected file(s) changed without agreement at the green light (${shown}${more}). Pilot paused.`,
  )
}
