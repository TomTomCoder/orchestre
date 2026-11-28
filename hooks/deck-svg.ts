/**
 * Dessin SVG pur de la barre d'une ligne du FIL (bureau, VS Code, mobile), calqué sur la vidéo de
 * référence : piste sombre arrondie, remplissage en grain pointillé (clairsemé à gauche, dense près de
 * la pastille), quelques points blancs qui scintillent, pastille ronde au bout du remplissage.
 * Le remplissage avance avec le temps écoulé tant que la tâche tourne, puis passe à 100 % en vert.
 * En cours, le grain scintille et un reflet discret balaie la barre (CSS interne) ; fini ou échec, tout
 * est figé. Aucune dépendance au moteur : testable seul.
 *
 * IMPORTANT : le SVG porte sa largeur et sa hauteur réelles (600 × 24) et garde ses proportions. Sans
 * cela, l'app l'étire à toute la hauteur disponible (barre géante, pastille écrasée).
 */

import { fmtDur } from './deck-lib'

export type BarStatus = 'running' | 'done' | 'failed'
export type BarOptions = {
  status: BarStatus
  label: string
  /** Infobulle au survol (titre et durée). */
  title: string
  /** Temps écoulé depuis le début de la tâche, pour faire avancer le remplissage. */
  elapsedMs?: number
  /** Largeur réelle de la barre en pixels (le SVG est dessiné à cette taille, sans étirement). */
  width?: number
  /** Part remplie imposée (0 à 1), par exemple la part d'agents terminés ; sinon calculée du temps. */
  ratio?: number
}

/** Teintes du remplissage selon l'état. */
// Mesurées sur la vidéo de référence : violet saturé, vert franc ; texte blanc sur toutes les pastilles.
const FILL: Record<BarStatus, string> = { done: '#1FA34A', running: '#8B6CF6', failed: '#E24B4A' }
const PILL_TEXT: Record<BarStatus, string> = { done: '#fff', running: '#fff', failed: '#fff' }

/** Largeur par défaut (px) quand l'appelant n'en donne pas. */
const DEFAULT_W = 600
export const BAR_HEIGHT = 28
const VIEW_H = BAR_HEIGHT
const RADIUS = 14
/** Pastille pleine hauteur, comme la référence. */
const PILL_H = BAR_HEIGHT
const PILL_PAD = 36
const CHAR_W = 8
const PILL_MIN_W = 40
/** Remplissage en cours : part de départ, part maximale, et temps (ms) pour s'en approcher. */
const START_RATIO = 0.18
const MAX_RATIO = 0.94
const EASE_MS = 90_000
/** Points blancs qui scintillent dans le grain. */
const SPARKLES = 7

/** Échappe les caractères réservés du XML (texte et attributs). */
export const escapeXml = (s: string): string =>
  // Les caractères de contrôle (ex. ESC venu d'une sortie de terminal) rendraient le XML invalide.
  s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Part remplie : 100 % fini ; sinon elle avance vite au début puis ralentit, sans jamais finir seule. */
export const fillRatio = (status: BarStatus, elapsedMs = 0): number =>
  status === 'done'
    ? 1
    : START_RATIO + (MAX_RATIO - START_RATIO) * (1 - Math.exp(-Math.max(0, elapsedMs) / EASE_MS))

/**
 * Animations CSS (en cours seulement), aussi discrètes que la vidéo de référence : le grain scintille à
 * peine (deux couches en alternance), les points blancs respirent lentement ; pas de reflet qui balaie.
 */
const ANIMATIONS = `<style>
.g1{animation:tw 1.6s steps(2,end) infinite}
.g2{animation:tw 1.6s steps(2,end) infinite;animation-delay:-.8s}
.sp{animation:sp 2.4s ease-in-out infinite}
@keyframes tw{0%,100%{opacity:.95}50%{opacity:.75}}
@keyframes sp{0%,100%{opacity:.35}50%{opacity:.9}}
</style>`

/** Points blancs sur l'axe de la barre, rares (2 ou 3 sur une barre, comme la vidéo), avant la pastille. */
const SPARK_STEP = 150
const sparkles = (endX: number, live: boolean): string =>
  Array.from({ length: Math.min(SPARKLES, Math.floor((endX - 30) / SPARK_STEP)) }, (_, i) => {
    const delay = live ? ` style="animation-delay:-${(i * 0.9).toFixed(2)}s"` : ''
    return `<circle class="${live ? 'sp' : ''}" cx="${70 + i * SPARK_STEP}" cy="${VIEW_H / 2}" r="1.6" fill="#fff"${delay} opacity="0.8"/>`
  }).join('')

/** Grain pixel pseudo-aléatoire (stable) sur une tuile de 24 × 24 : plus proche du bruit de la vidéo qu'une grille. */
const GRAIN_TILE = 24
/** Bruit déterministe dans [0, 1) (hachage sinus classique) : même grain à chaque dessin. */
const noise = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453
  return s - Math.floor(s)
}
/** Vidéo de référence : grille régulière de points carrés (pas de 3 px), certains éteints, luminosité variable. */
const GRAIN_STEP = 3
const grainTile = (color: string): string =>
  Array.from({ length: (GRAIN_TILE / GRAIN_STEP) ** 2 }, (_, i) => {
    const n = noise(i + 500)
    if (n < 0.25) return ''
    const x = (i % (GRAIN_TILE / GRAIN_STEP)) * GRAIN_STEP
    const y = Math.floor(i / (GRAIN_TILE / GRAIN_STEP)) * GRAIN_STEP
    return `<rect x="${x}" y="${y}" width="2" height="2" fill="${color}" opacity="${(0.3 + n * 0.7).toFixed(2)}"/>`
  }).join('')

export type AgentBandOptions = {
  status: BarStatus
  name: string
  model: string
  /** Action en cours (« Lecture »), affichée en violet ; absente une fois fini. */
  action?: string
  time: string
  width: number
  /**
   * En cours : temps écoulé (ms) au moment du dessin. La durée affichée avance alors seule en CSS
   * (COUNTER_S secondes), pour que l'appelant garde la même source sans la redessiner chaque seconde.
   */
  liveFromMs?: number
}

/** Secondes couvertes par le compteur CSS d'une bande ; l'appelant redessine au-delà. */
export const COUNTER_S = 300
const COUNTER_STYLE =
  '<style>.ct{opacity:0;animation:ct 1s linear}.ct.last{animation-fill-mode:forwards}@keyframes ct{from,to{opacity:1}}</style>'

/** Une durée par seconde, chacune visible pendant sa seconde (CSS), à partir de `fromMs`. */
const liveCounter = (x: number, y: number, fromMs: number, font: string): string =>
  COUNTER_STYLE +
  Array.from({ length: COUNTER_S }, (_, i) => {
    const cls = i === COUNTER_S - 1 ? 'ct last' : 'ct'
    return `<text class="${cls}" style="animation-delay:${i}s" x="${x}" y="${y}" fill="#fff" fill-opacity=".75" text-anchor="end" ${font}>${fmtDur(fromMs + i * 1000)}</text>`
  }).join('')

/** Hauteur de la ligne d'agent (pas vertical) ; la bande teintée, plus fine, y est centrée (référence : 18 sur 24). */
export const BAND_H = 24
const BAND_RECT_H = 18
// Gras 13 px : estimation large, pour ne jamais chevaucher l'action.
const BAND_CHAR_W = 7.8
const BAND_FONT = `font-size="13" font-family="-apple-system,BlinkMacSystemFont,sans-serif" dominant-baseline="central"`

/** Largeur (px) réservée avant la bande : icône de robot et numéro, sous le début de la barre du groupe. */
const BAND_LEAD = 48
const ROBOT_COLOR = '#9a9a9a'

/** Icône de robot au trait (14 × 13), comme l'exemple : tête arrondie, antenne, deux yeux, bouche. */
const robotIcon = (x: number, y: number): string =>
  `<g transform="translate(${x},${y})" fill="none" stroke="${ROBOT_COLOR}" stroke-width="1.3" stroke-linecap="round">` +
  `<rect x="1" y="4" width="12" height="9" rx="2.2"/><line x1="7" y1="1.8" x2="7" y2="4"/>` +
  `<circle cx="7" cy="1.3" r="1" fill="${ROBOT_COLOR}" stroke="none"/>` +
  `<circle cx="4.6" cy="7.8" r="1.1" fill="${ROBOT_COLOR}" stroke="none"/><circle cx="9.4" cy="7.8" r="1.1" fill="${ROBOT_COLOR}" stroke="none"/>` +
  `<line x1="4.8" y1="10.8" x2="9.2" y2="10.8"/></g>`

/**
 * Sous-ligne d'un agent, de la largeur de la barre du groupe : icône de robot et numéro, puis la bande
 * arrondie teintée (point, nom en gras, (modèle), action en violet, durée à droite).
 */
export const agentBandSvg = (o: AgentBandOptions & { index?: number }): string => {
  const full = Math.max(120, Math.round(o.width))
  const lead = o.index === undefined ? 0 : BAND_LEAD
  const W = full - lead
  const color = FILL[o.status]
  const right = `${o.action ? `${o.action}   ` : ''}${o.time}`
  // Place restante pour « nom (modèle) », en caractères, coupée par « … ».
  const room = Math.max(4, Math.floor((W - 30 - right.length * BAND_CHAR_W) / BAND_CHAR_W))
  const name = o.name.length > room ? `${o.name.slice(0, room - 1)}…` : o.name
  const model = name.length + 3 >= room ? '' : clipChars(`(${o.model})`, room - name.length - 1)
  const y = BAND_H / 2
  const top = (BAND_H - BAND_RECT_H) / 2
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${full}" height="${BAND_H}" viewBox="0 0 ${full} ${BAND_H}">` +
    `<title>${escapeXml(o.liveFromMs === undefined ? `${o.name} (${o.model}) · ${o.time}` : `${o.name} (${o.model})`)}</title>` +
    (o.index === undefined
      ? ''
      : robotIcon(2, (BAND_H - 13) / 2) +
        `<text x="22" y="${y}" fill="${ROBOT_COLOR}" ${BAND_FONT}>${o.index}</text>`) +
    `<g transform="translate(${lead},0)">` +
    `<rect y="${top}" width="${W}" height="${BAND_RECT_H}" rx="${BAND_RECT_H / 2}" fill="${color}" fill-opacity="0.2"/>` +
    // En cours : léger grain sur la moitié droite, comme les bandes de l'exemple.
    (o.status === 'running'
      ? `<defs><pattern id="bg-${W}" width="${GRAIN_TILE}" height="${GRAIN_TILE}" patternUnits="userSpaceOnUse">${grainTile(color)}</pattern>` +
        `<linearGradient id="bf-${W}" x1="0" x2="1"><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".6"/></linearGradient>` +
        `<mask id="bm-${W}"><rect y="${top}" width="${W}" height="${BAND_RECT_H}" rx="${BAND_RECT_H / 2}" fill="url(#bf-${W})"/></mask></defs>` +
        `<rect width="${W}" height="${BAND_H}" fill="url(#bg-${W})" mask="url(#bm-${W})"/>`
      : '') +
    `<circle cx="11" cy="${y}" r="3.4" fill="${color}"/>` +
    `<text x="23" y="${y}" fill="#fff" ${BAND_FONT}><tspan font-weight="600" dominant-baseline="central">${escapeXml(name)}</tspan>` +
    (model ? `<tspan fill="#fff" fill-opacity=".55" dominant-baseline="central"> ${escapeXml(model)}</tspan>` : '') +
    `</text>` +
    (o.action
      ? `<text x="${W - 12 - (o.time.length + 3) * BAND_CHAR_W}" y="${y}" fill="#A08BFA" text-anchor="end" ${BAND_FONT}>${escapeXml(o.action)}</text>`
      : '') +
    (o.liveFromMs === undefined
      ? `<text x="${W - 12}" y="${y}" fill="#fff" fill-opacity=".75" text-anchor="end" ${BAND_FONT}>${escapeXml(o.time)}</text>`
      : liveCounter(W - 12, y, o.liveFromMs, BAND_FONT)) +
    `</g></svg>`
  )
}

const clipChars = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 2))}…)` : s)

/** Durée (s) de la glissade CSS d'une barre en cours, de sa place au premier dessin jusqu'à MAX_RATIO. */
const DRIFT_S = Math.round((EASE_MS * 2) / 1000)

/**
 * Barre complète : `<svg ... width="W" height="28">…</svg>`, dessinée à sa taille réelle.
 *
 * En cours (sans `ratio`) : la pastille et le remplissage avancent par une animation CSS (glissade vers
 * MAX_RATIO), pas en redessinant. L'appelant garde la même source d'un rafraîchissement à l'autre
 * (voir `stableBar` dans deck-views) : une source qui change fait recharger l'image, qui clignote.
 */
export const barSvg = (o: BarOptions): string => {
  const VIEW_W = Math.max(120, Math.round(o.width ?? DEFAULT_W))
  const live = o.status === 'running'
  const color = FILL[o.status]
  const ratio = o.ratio === undefined ? fillRatio(o.status, o.elapsedMs) : Math.max(0, Math.min(1, o.ratio))
  const pillW = Math.min(VIEW_W, Math.max(PILL_MIN_W, Math.round(PILL_PAD + o.label.length * CHAR_W)))
  // Pastille centrée sur la progression (bornée à la barre) ; le grain s'arrête sous son milieu.
  const pillX = Math.max(0, Math.min(VIEW_W - pillW, Math.round(VIEW_W * ratio - pillW / 2)))
  const fillW = Math.round(pillX + pillW / 2)
  const pillY = (VIEW_H - PILL_H) / 2
  // Distance de glissade : jusqu'à MAX_RATIO, sans que la pastille sorte de la barre.
  const maxX = Math.max(pillX, Math.min(VIEW_W - pillW, Math.round(VIEW_W * MAX_RATIO - pillW / 2)))
  const dx = live && o.ratio === undefined ? maxX - pillX : 0
  // Le remplissage part de -dx pour couvrir le début de la barre même une fois glissé de dx.
  const fillX = -dx
  const fillLen = fillW + dx
  // Ids propres à chaque barre : si l'app insère plusieurs SVG dans la même page, des ids communs
  // feraient prendre à toutes les barres le masque (donc la largeur) de la première.
  const id = `${o.status}-${VIEW_W}-${fillW}`
  const drift = dx > 0 ? ' class="dr"' : ''

  const grain = (cls: string, opacity: number) =>
    `<rect class="${cls}" x="${fillX}" width="${fillLen}" height="${VIEW_H}" fill="url(#dots-${id})" mask="url(#fade-${id})" opacity="${opacity}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${VIEW_W}" height="${VIEW_H}" viewBox="0 0 ${VIEW_W} ${VIEW_H}">` +
    `<title>${escapeXml(o.title)}</title>` +
    (live ? ANIMATIONS : '') +
    (dx > 0 ? `<style>.dr{animation:dr ${DRIFT_S}s cubic-bezier(.2,.6,.3,1) forwards}@keyframes dr{to{transform:translateX(${dx}px)}}</style>` : '') +
    `<defs>` +
    `<pattern id="dots-${id}" width="${GRAIN_TILE}" height="${GRAIN_TILE}" patternUnits="userSpaceOnUse">` +
    grainTile(color) +
    `</pattern>` +
    // Vidéo : presque noir à gauche (blocs épars), grille dense et vive juste avant la pastille.
    `<linearGradient id="ramp-${id}" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity=".1"/>` +
    `<stop offset=".6" stop-color="#fff" stop-opacity=".4"/><stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient>` +
    `<mask id="fade-${id}"><rect x="${fillX}" width="${fillLen}" height="${VIEW_H}" fill="url(#ramp-${id})"/></mask>` +
    `<clipPath id="fill-${id}"><rect x="${fillX}" width="${fillLen}" height="${VIEW_H}" rx="${RADIUS}"/></clipPath>` +
    `<clipPath id="track-${id}"><rect width="${VIEW_W}" height="${VIEW_H}" rx="${RADIUS}"/></clipPath>` +
    `</defs>` +
    `<rect width="${VIEW_W}" height="${VIEW_H}" rx="${RADIUS}" fill="#8a8a8a" fill-opacity="0.16"/>` +
    `<g clip-path="url(#track-${id})"><g${drift}><g clip-path="url(#fill-${id})">` +
    `<rect x="${fillX}" width="${fillLen}" height="${VIEW_H}" fill="${color}" fill-opacity="0.08"/>` +
    (live ? grain('g1', 1) + grain('g2', 0.5) : grain('', 1)) +
    sparkles(pillX, live) +
    `</g></g></g>` +
    `<g${drift}>` +
    `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${PILL_H}" rx="${PILL_H / 2}" fill="${color}"/>` +
    `<text x="${pillX + pillW / 2}" y="${VIEW_H / 2}" fill="${PILL_TEXT[o.status]}" font-size="14" font-family="-apple-system,BlinkMacSystemFont,sans-serif" ` +
    `font-weight="600" text-anchor="middle" dominant-baseline="central">${escapeXml(o.label)}</text>` +
    `</g></svg>`
  )
}
