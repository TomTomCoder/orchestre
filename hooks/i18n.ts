/**
 * Langue de l'interface du mod (français ou anglais britannique).
 *
 * `tr(fr, en)` choisit le texte de la langue en cours ; chaque texte est écrit dans les deux langues à
 * l'endroit où il sert, sans table de clés. La langue est fixée au démarrage de la session (`setLang`),
 * d'après l'option « language » du mod : `fr`, `en`, ou `auto` (le réglage `language` de Claude Code,
 * anglais par défaut).
 */
export type Lang = 'fr' | 'en'

let lang: Lang = 'fr'

export const setLang = (next: Lang) => {
  lang = next
}

export const getLang = (): Lang => lang

export const tr = (fr: string, en: string): string => (lang === 'en' ? en : fr)

/** Langue retenue : option du mod, sinon réglage `language` de Claude Code (« french », « français »…), sinon anglais. */
export const pickLang = (option: unknown, claudeLanguage: unknown): Lang => {
  const o = String(option ?? 'auto').toLowerCase()
  if (o === 'fr' || o === 'en') return o
  return /^(fr|fran)/i.test(String(claudeLanguage ?? '').trim()) ? 'fr' : 'en'
}

/** Nombre à la française (virgule) ou à l'anglaise (point). */
export const num = (n: number, digits = 1) => {
  const s = n.toFixed(digits)
  return lang === 'en' ? s : s.replace('.', ',')
}
