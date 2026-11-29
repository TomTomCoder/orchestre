/**
 * Dessin SVG pur des barres du FIL (bureau, VS Code, mobile), rendu du Web Component `<dot-progress>` :
 * piste claire arrondie, voile dégradé, matrice de points qui scintille (plus dense vers le front),
 * étincelles blanches, badge à halo dont le bord droit suit la progression. L'app interdit les scripts
 * dans ses images : le composant ne peut pas tourner tel quel, son rendu est donc refait en SVG + CSS.
 * Aussi : les bandes des sous-agents (`agentBandSvg`). Aucune dépendance au moteur : testable seul.
 *
 * IMPORTANT : le SVG porte sa largeur et sa hauteur réelles et garde ses proportions. Sans cela, l'app
 * l'étire à toute la hauteur disponible.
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

/** Teintes des bandes de sous-agents (inchangées). */
const FILL: Record<BarStatus, string> = { done: '#1FA34A', running: '#8B6CF6', failed: '#E24B4A' }

/**
 * Barres du FIL : rendu et animations repris du mod `dot-progress` (matrice de points révélée par un
 * masque jusqu'au badge, carrés qui s'illuminent en SMIL, badge à halo flou), avec la courbe du
 * composant `<dot-progress>` calée sur le temps écoulé et une source figée (pas de clignotement).
 */
/** Couleurs du composant (piste sombre, comme la démo). */
const PALETTE: Record<BarStatus | 'track', string> = { running: '#7c5cff', done: '#22c55e', failed: '#ef4444', track: '#26262b' }

/** Largeur par défaut (px) quand l'appelant n'en donne pas. */
const DEFAULT_W = 600
export const BAR_HEIGHT = 26
const VIEW_H = BAR_HEIGHT
/** Matrice : carrés de 3 px au pas de 4,5 px ; 12 % de carrés blancs, 30 % qui s'illuminent. */
const CELL = 3
const STEP = 4.5
const BRIGHT = 0.12
const TWINKLE = 0.3
/** Badge : largeur = texte × 7,9 + 30 (46 avec la coche), texte en 600 12,5 px. */
const BADGE_CHAR_W = 7.9
const BADGE_EXTRA = 30
const BADGE_EXTRA_CHECK = 46
/** Mode auto du composant : 10 + 82 × (1 − e^(−t/6 s)) %. */
const START_RATIO = 0.1
const MAX_RATIO = 0.92
const EASE_MS = 6_000
/** Durée de l'approche animée vers 92 % (≈ 5 constantes de temps). */
const APPROACH_MS = 5 * EASE_MS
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

/** Échappe les caractères réservés du XML (texte et attributs). */
export const escapeXml = (s: string): string =>
  // Les caractères de contrôle (ex. ESC venu d'une sortie de terminal) rendraient le XML invalide.
  s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Part remplie : 100 % fini ; sinon la courbe du mode auto (10 % → 92 %, sans jamais finir seule). */
export const fillRatio = (status: BarStatus, elapsedMs = 0): number =>
  status === 'done'
    ? 1
    : START_RATIO + (MAX_RATIO - START_RATIO) * (1 - Math.exp(-Math.max(0, elapsedMs) / EASE_MS))

/** Bruit déterministe propre à une barre (graine) : même dessin à chaque appel, donc source stable. */
const rnd = (seed: number) => {
  let i = 0
  return () => noise(seed * 7919 + (i += 1))
}
const seedOf = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100_003, 7)

/** Matrice sur toute la piste ; le masque n'en montre que la partie remplie. */
const dotMatrix = (W: number, color: string, seed: number): string => {
  const r = rnd(seed)
  const cols = Math.floor((W - 8) / STEP)
  const rows = Math.floor((VIEW_H - 6) / STEP)
  const ox = (W - (cols * STEP - (STEP - CELL))) / 2
  const oy = (VIEW_H - (rows * STEP - (STEP - CELL))) / 2
  const out: string[] = []
  for (let c = 0; c < cols; c++) {
    const x = ox + c * STEP
    const p = x / W
    const density = 0.42 + 0.5 * p * p
    for (let k = 0; k < rows; k++) {
      if (r() > density) continue
      const y = oy + k * STEP
      const fill = r() < BRIGHT ? '#fff' : color
      const a = (0.25 + 0.75 * p).toFixed(2)
      const head = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${CELL}" height="${CELL}" fill="${fill}" opacity="${a}"`
      if (r() < TWINKLE) {
        // Carré qui s'éteint puis s'illumine (SMIL), chacun à son rythme.
        const dur = (1 + r() * 2.6).toFixed(2)
        const begin = (-r() * 3).toFixed(2)
        out.push(`${head}><animate attributeName="opacity" values="${a};0.05;1;${a}" keyTimes="0;0.45;0.55;1" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/></rect>`)
      } else out.push(`${head}/>`)
    }
  }
  return out.join('')
}

/** Position du badge (bord droit au front de progression, borné à la piste). */
const badgeLeft = (ratio: number, W: number, bw: number) => Math.max(0, Math.min(W - bw, ratio * W - bw))

/**
 * Approche animée (SMIL, valeurs échantillonnées sur la courbe du composant) du badge et du bord du
 * masque, du premier dessin jusqu'à la fin de l'approche ; figée ensuite (`fill="freeze"`).
 */
const FRAMES = 12
const approach = (fromMs: number, durS: number, W: number, bw: number) => {
  const lefts = Array.from({ length: FRAMES + 1 }, (_, i) => badgeLeft(fillRatio('running', fromMs + (i / FRAMES) * durS * 1000), W, bw))
  const times = lefts.map((_, i) => (i / FRAMES).toFixed(3)).join(';')
  const timing = `keyTimes="${times}" dur="${durS}s" fill="freeze"`
  return {
    badge: `<animateTransform attributeName="transform" type="translate" values="${lefts.map(l => `${l.toFixed(1)} 0`).join(';')}" ${timing}/>`,
    edge: (attr: string) => `<animate attributeName="${attr}" values="${lefts.map(l => (l + bw / 2).toFixed(1)).join(';')}" ${timing}/>`,
  }
}

/**
 * Barre complète : `<svg ... width="W" height="26">…</svg>`, à sa taille réelle. À dessiner dans un cadre
 * interactif (`isInteractive`) : les animations SMIL n'y tournent que là.
 *
 * En cours (sans `ratio`) : le badge et le masque suivent la courbe du composant à partir du temps écoulé
 * au premier dessin. L'appelant garde la même source d'un rafraîchissement à l'autre (voir `stableBar`) :
 * une source qui change fait recharger l'image, qui clignote. Terminé : piste pleine, coche et durée.
 */
export const barSvg = (o: BarOptions): string => {
  const W = Math.max(120, Math.round(o.width ?? DEFAULT_W))
  const H = VIEW_H
  const color = PALETTE[o.status]
  const isDone = o.status === 'done'
  const isFull = o.status !== 'running'
  const text = isDone ? o.label.replace(/^✓\s*/, '') : o.label
  const bw = Math.min(W, Math.round(text.length * BADGE_CHAR_W + (isDone ? BADGE_EXTRA_CHECK : BADGE_EXTRA)))
  const ratio = o.ratio === undefined ? fillRatio(o.status, o.elapsedMs) : Math.max(0, Math.min(1, o.ratio))
  const left = isFull ? W - bw : badgeLeft(ratio, W, bw)
  const edge = isFull ? W : left + bw / 2
  const moving = o.status === 'running' && o.ratio === undefined
  const anim = moving ? approach(o.elapsedMs ?? 0, Math.max(1, Math.round((APPROACH_MS - (o.elapsedMs ?? 0)) / 1000)), W, bw) : undefined
  const uid = `${o.status}${W}${Math.round(edge)}`
  const check = isDone
    ? `<path d="M14 ${H / 2}l3.5 3.5 7-7.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
    : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<title>${escapeXml(o.title)}</title>` +
    `<defs>` +
    `<linearGradient id="g${uid}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${edge}">${anim ? anim.edge('x2') : ''}` +
    `<stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="1" stop-color="#fff" stop-opacity="1"/></linearGradient>` +
    `<mask id="m${uid}"><rect height="${H}" rx="${H / 2}" fill="url(#g${uid})" width="${edge}">${anim ? anim.edge('width') : ''}</rect></mask>` +
    `<clipPath id="c${uid}"><rect width="${W}" height="${H}" rx="${H / 2}"/></clipPath>` +
    `<filter id="s${uid}" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="4"/></filter>` +
    `</defs>` +
    `<rect width="${W}" height="${H}" rx="${H / 2}" fill="${PALETTE.track}"/>` +
    `<g clip-path="url(#c${uid})" mask="url(#m${uid})">` +
    `<rect width="${W}" height="${H}" fill="${color}" opacity="0.28"/>` +
    dotMatrix(W, color, seedOf(`${o.title}|${o.status}`)) +
    `</g>` +
    `<g transform="translate(${left.toFixed(1)} 0)">${anim ? anim.badge : ''}` +
    `<rect width="${bw}" height="${H}" rx="${H / 2}" fill="${color}" opacity="0.55" filter="url(#s${uid})"/>` +
    `<rect width="${bw}" height="${H}" rx="${H / 2}" fill="${color}"/>` +
    check +
    `<text x="${isDone ? 30 : 14}" y="${H / 2 + 4.3}" font-family="system-ui,-apple-system,Segoe UI,Inter,sans-serif" font-size="12.5" font-weight="600" fill="#fff">${escapeXml(text)}</text>` +
    `</g></svg>`
  )
}
