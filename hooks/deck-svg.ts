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
const FILL: Record<BarStatus, string> = { done: '#1D9E75', running: '#7F77DD', failed: '#E24B4A' }

/** Largeur par défaut (px) quand l'appelant n'en donne pas. */
const DEFAULT_W = 600
export const BAR_HEIGHT = 24
const VIEW_H = BAR_HEIGHT
const RADIUS = 12
const PILL_H = 20
const PILL_PAD = 16
const CHAR_W = 7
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

/** Animations CSS (en cours seulement) : grain qui scintille, points blancs, reflet qui balaie. */
const animations = (w: number) => `<style>
.g1{animation:tw 1.2s steps(2,end) infinite}
.g2{animation:tw 1.2s steps(2,end) infinite;animation-delay:-.6s}
.sp{animation:sp 1.6s ease-in-out infinite;opacity:0}
.sw{animation:sw 2.2s linear infinite}
@keyframes tw{0%,100%{opacity:.9}50%{opacity:.45}}
@keyframes sp{0%,100%{opacity:0}50%{opacity:.95}}
@keyframes sw{from{transform:translateX(-120px)}to{transform:translateX(${w}px)}}
</style>`

/** Points blancs à des places stables (même place d'un dessin à l'autre), dans la zone remplie. */
const sparkles = (fillW: number, live: boolean): string =>
  Array.from({ length: SPARKLES }, (_, i) => {
    const x = Math.round(((i * 0.618034 * 997) % 1) * Math.max(20, fillW - 40)) + 10
    const y = 6 + ((i * 7) % 3) * 6
    const delay = live ? ` style="animation-delay:-${(i * 0.37).toFixed(2)}s"` : ''
    return `<circle class="${live ? 'sp' : ''}" cx="${x}" cy="${y}" r="1.4" fill="#fff"${delay} opacity="${live ? 0 : 0.55}"/>`
  }).join('')

/** Grain pixel pseudo-aléatoire (stable) sur une tuile de 24 × 24 : plus proche du bruit de la vidéo qu'une grille. */
const GRAIN_TILE = 24
const GRAIN_DOTS = 90
/** Bruit déterministe dans [0, 1) (hachage sinus classique) : même grain à chaque dessin. */
const noise = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453
  return s - Math.floor(s)
}
const grainTile = (color: string): string =>
  Array.from({ length: GRAIN_DOTS }, (_, i) => {
    const x = Math.floor(noise(i * 2) * 12) * 2
    const y = Math.floor(noise(i * 2 + 1) * 12) * 2
    const o = (0.35 + noise(i + 500) * 0.6).toFixed(2)
    return `<rect x="${x}" y="${y}" width="1.6" height="1.6" fill="${color}" opacity="${o}"/>`
  }).join('')

export type AgentBandOptions = {
  status: BarStatus
  name: string
  model: string
  /** Action en cours (« Lecture »), affichée en violet ; absente une fois fini. */
  action?: string
  time: string
  width: number
}

const BAND_H = 22
// Gras 12,5 px : un peu plus large que la pastille, pour ne jamais chevaucher l'action.
const BAND_CHAR_W = 7.6
const BAND_FONT = `font-size="12.5" font-family="-apple-system,BlinkMacSystemFont,sans-serif" dominant-baseline="central"`

/** Sous-ligne d'un agent : bande arrondie teintée, point, nom en gras, (modèle), action, durée à droite. */
export const agentBandSvg = (o: AgentBandOptions): string => {
  const W = Math.max(120, Math.round(o.width))
  const color = FILL[o.status]
  const right = `${o.action ? `${o.action}   ` : ''}${o.time}`
  // Place restante pour « nom (modèle) », en caractères, coupée par « … ».
  const room = Math.max(4, Math.floor((W - 34 - right.length * BAND_CHAR_W) / BAND_CHAR_W))
  const name = o.name.length > room ? `${o.name.slice(0, room - 1)}…` : o.name
  const model = name.length + 3 >= room ? '' : clipChars(`(${o.model})`, room - name.length - 1)
  const y = BAND_H / 2
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${BAND_H}" viewBox="0 0 ${W} ${BAND_H}">` +
    `<title>${escapeXml(`${o.name} (${o.model}) · ${o.time}`)}</title>` +
    `<rect width="${W}" height="${BAND_H}" rx="${BAND_H / 2}" fill="${color}" fill-opacity="0.2"/>` +
    // En cours : léger grain sur la moitié droite, comme les bandes de l'exemple.
    (o.status === 'running'
      ? `<defs><pattern id="bg-${W}" width="${GRAIN_TILE}" height="${GRAIN_TILE}" patternUnits="userSpaceOnUse">${grainTile(color)}</pattern>` +
        `<linearGradient id="bf-${W}" x1="0" x2="1"><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".6"/></linearGradient>` +
        `<mask id="bm-${W}"><rect width="${W}" height="${BAND_H}" rx="${BAND_H / 2}" fill="url(#bf-${W})"/></mask></defs>` +
        `<rect width="${W}" height="${BAND_H}" fill="url(#bg-${W})" mask="url(#bm-${W})"/>`
      : '') +
    `<circle cx="14" cy="${y}" r="3.5" fill="${color}"/>` +
    `<text x="26" y="${y}" fill="#fff" ${BAND_FONT}><tspan font-weight="600">${escapeXml(name)}</tspan>` +
    (model ? `<tspan fill="#fff" fill-opacity=".55"> ${escapeXml(model)}</tspan>` : '') +
    `</text>` +
    (o.action
      ? `<text x="${W - 14 - (o.time.length + 3) * CHAR_W}" y="${y}" fill="${FILL.running}" text-anchor="end" ${BAND_FONT}>${escapeXml(o.action)}</text>`
      : '') +
    `<text x="${W - 14}" y="${y}" fill="#fff" fill-opacity=".75" text-anchor="end" ${BAND_FONT}>${escapeXml(o.time)}</text>` +
    `</svg>`
  )
}

const clipChars = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 2))}…)` : s)

/** Barre complète : `<svg ... width="W" height="24">…</svg>`, dessinée à sa taille réelle. */
export const barSvg = (o: BarOptions): string => {
  const VIEW_W = Math.max(120, Math.round(o.width ?? DEFAULT_W))
  const ANIMATIONS = animations(VIEW_W)
  const live = o.status === 'running'
  const color = FILL[o.status]
  const ratio = o.ratio === undefined ? fillRatio(o.status, o.elapsedMs) : Math.max(0, Math.min(1, o.ratio))
  const pillW = Math.min(VIEW_W, Math.max(PILL_MIN_W, Math.round(PILL_PAD + o.label.length * CHAR_W)))
  // Le remplissage couvre au moins la pastille, pour qu'elle reste posée sur le grain.
  const fillW = Math.max(pillW, Math.round(VIEW_W * ratio))
  const pillX = Math.max(0, Math.min(VIEW_W - pillW, fillW - pillW))
  const pillY = (VIEW_H - PILL_H) / 2
  // Ids propres à chaque barre : si l'app insère plusieurs SVG dans la même page, des ids communs
  // feraient prendre à toutes les barres le masque (donc la largeur) de la première.
  const id = `${o.status}-${VIEW_W}-${fillW}`

  const grain = (cls: string, opacity: number) =>
    `<rect class="${cls}" width="${fillW}" height="${VIEW_H}" fill="url(#dots-${id})" mask="url(#fade-${id})" opacity="${opacity}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${VIEW_W}" height="${VIEW_H}" viewBox="0 0 ${VIEW_W} ${VIEW_H}">` +
    `<title>${escapeXml(o.title)}</title>` +
    (live ? ANIMATIONS : '') +
    `<defs>` +
    `<pattern id="dots-${id}" width="${GRAIN_TILE}" height="${GRAIN_TILE}" patternUnits="userSpaceOnUse">` +
    grainTile(color) +
    `</pattern>` +
    `<linearGradient id="ramp-${id}" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/>` +
    `<stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient>` +
    `<mask id="fade-${id}"><rect width="${fillW}" height="${VIEW_H}" fill="url(#ramp-${id})"/></mask>` +
    `<linearGradient id="shine-${id}" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/>` +
    `<stop offset=".5" stop-color="#fff" stop-opacity=".18"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<clipPath id="fill-${id}"><rect width="${fillW}" height="${VIEW_H}" rx="${RADIUS}"/></clipPath>` +
    `</defs>` +
    `<rect width="${VIEW_W}" height="${VIEW_H}" rx="${RADIUS}" fill="#8a8a8a" fill-opacity="0.16"/>` +
    `<g clip-path="url(#fill-${id})">` +
    `<rect width="${fillW}" height="${VIEW_H}" fill="${color}" fill-opacity="0.16"/>` +
    (live ? grain('g1', 0.9) + grain('g2', 0.45) : grain('', 0.8)) +
    sparkles(fillW, live) +
    (live ? `<rect class="sw" width="120" height="${VIEW_H}" fill="url(#shine-${id})"/>` : '') +
    `</g>` +
    `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${PILL_H}" rx="${PILL_H / 2}" fill="${color}"/>` +
    `<text x="${pillX + pillW / 2}" y="${VIEW_H / 2}" fill="#fff" font-size="12" font-family="-apple-system,BlinkMacSystemFont,sans-serif" ` +
    `font-weight="600" text-anchor="middle" dominant-baseline="central">${escapeXml(o.label)}</text>` +
    `</svg>`
  )
}
