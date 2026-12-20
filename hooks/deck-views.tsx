/**
 * Dessin du bandeau (ex-cockpit) au-dessus de la saisie : carte CAP (pistes de relance), FIL des tâches
 * animé, JAUGE de contexte, barre d'outils et rangée de réglages de la roue dentée.
 *
 * Appelé par `band` (views.tsx). Ne fait que DESSINER : tout ce qu'il lit vient de `d` (Data), tout ce
 * que les boutons déclenchent passe par `act` (Actions). Les clés (`key`) des boutons sont utilisées par
 * les tests : ne les renommez pas.
 * Règles de rendu : un `Button` ne contient que des chaînes et des `Text` (jamais de `Box`), sinon tout le
 * bandeau est rejeté ; un `Text` ne porte pas de `key` (on l'enveloppe dans une `Box` à clé si besoin).
 * Les animations (grain, pastille qui balaie, flash vert) viennent de `d.phase`.
 */
import type { RenderElement } from 'claude-code'

import { fmtHours } from './autonomie'
import { autonomyOf } from './tabs-chantiers'
import type { FeatureKey, TurnRow } from '../types'
import { BAND_H, BAR_HEIGHT, COUNTER_S, agentBandSvg, barSvg } from './deck-svg'
import {
  COL,
  actionLabel,
  turnTitle,
  RELAY_STEP,
  VISIBLE_ROWS,
  clip,
  fmtDur,
  fmtAgo,
  fmtRemaining,
  fmtTokFr,
  gaugeColor,
  isFinished,
  pillColor,
  pillLabel,
  rowFromRec,
  track,
} from './deck-lib'
import type { Actions, Data, T } from './tab-types'
import { getLang, num, tr } from './i18n'

/** Largeur réservée à tout ce qui n'est pas la piste dans une ligne du FIL. */
const ROW_FIXED_WIDTH = 64
const MIN_TRACK = 12
export const FALLBACK_COLUMNS = 80
const CAP_TEXT_MAX = 110
/** Colonnes retirées à la largeur du séparateur (bordure + marges de la carte). */
const SEPARATOR_MARGIN = 6

/** Pastilles du pied de page : clé de la fonction, libellé affiché. */
const chips = (): { key: FeatureKey; label: string }[] => [
  { key: 'jauge', label: tr('Jauge', 'Gauge') },
  { key: 'fil', label: tr('Fil', 'Feed') },
  { key: 'cap', label: tr('Cap', 'Next') },
  { key: 'relais', label: tr('Relais', 'Handover') },
  { key: 'stylo', label: tr('Stylo', 'Pen') },
  // Pas de pastille « Validations » : les validations passent par la carte de question native de
  // l'app, qui s'affiche toujours (on ne coupe pas un garde-fou depuis le pied de page).
]


// ---- CAP -----------------------------------------------------------------------

/**
 * Une tuile pleine largeur : cadre arrondi discret, libellé à gauche, numéro encadré à droite.
 * Le cadre est une Box ; le Button, lui, ne contient que du texte. Au survol, le cadre passe au violet.
 */
const option = (t: T, key: string, n: number, label: string, run: () => Promise<unknown>): RenderElement => {
  const { Box, Text, Button } = t
  return (
    <Box key={`opt-${key}`} borderStyle="round" borderDimColor paddingX={1} alignItems="center" hover={{ borderColor: COL.violet }}>
      <Button key={key} plain hotkey={String(n)} onPress={() => void run()}>
        {label}
      </Button>
      <Box flexGrow={1} />
      <Text dimColor>{`[${n}]`}</Text>
    </Box>
  )
}

/** Carte « Et maintenant, on fait quoi ? » : une tuile par piste, Autre + saisie, Passer / Envoyer. */
export const capCard = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button, Input } = t
  const folded = d.deck.isCapFolded

  return (
    <Box key="cap" flexDirection="column" gap={1} borderStyle="round" borderDimColor padding={1}>
      <Box key="cap-head" gap={1} alignItems="center">
        <Box flexGrow={1}>
          <Text bold>{tr('Et maintenant, on fait quoi ?', 'What now?')}</Text>
        </Box>
        <Button key="cap-fold" plain onPress={() => void act.capFold()}>
          {folded ? '˅' : '˄'}
        </Button>
        <Button key="cap-close" plain onPress={() => void act.capHide()}>
          ✕
        </Button>
      </Box>
      {!folded && (
        <Box key="cap-body" flexDirection="column" gap={1}>
          {d.cap.suggestions.map((s, i) =>
            option(t, `cap-${i + 1}`, i + 1, clip(s, CAP_TEXT_MAX), () => act.capPick(s)),
          )}
          <Box key="opt-cap-other" flexDirection="column" borderStyle="round" borderDimColor paddingX={1} hover={{ borderColor: COL.violet }}>
            <Box>
              <Text>{tr('Autre', 'Other')}</Text>
              <Box flexGrow={1} />
              <Text dimColor>{`[${d.cap.suggestions.length + 1}]`}</Text>
            </Box>
            <Input
              key="cap-other"
              placeholder={tr('Tapez votre propre réponse ici', 'Type your own answer here')}
              onInput={v => act.setOther(v)}
              onSubmit={v => {
                act.setOther(v)
                void act.capSend()
              }}
            />
          </Box>
          <Box key="cap-actions" gap={1} justifyContent="flex-end">
            <Button key="cap-skip" onPress={() => void act.capHide()}>
              {tr('Passer', 'Skip')}
            </Button>
            <Button key="cap-send" variant="primary" onPress={() => void act.capSend()}>
              {tr('Envoyer', 'Send')}
            </Button>
          </Box>
        </Box>
      )}
    </Box>
  )
}

// ---- FIL -----------------------------------------------------------------------

const GLYPH: Record<TurnRow['status'], { char: string; color: string }> = {
  running: { char: '●', color: COL.violet },
  done: { char: '✓', color: COL.green },
  failed: { char: '✕', color: COL.red },
}

const PERCENT: Record<TurnRow['status'], string> = { running: '…', done: '100%', failed: '—' }

/** En cours d'abord, puis les plus récemment finis. */
const sortRows = (rows: readonly TurnRow[]): TurnRow[] =>
  [...rows].sort((a, b) => {
    const aDone = isFinished(a.status) ? 1 : 0
    const bDone = isFinished(b.status) ? 1 : 0
    return aDone - bDone || (b.end ?? b.start) - (a.end ?? a.start)
  })

/** Tours de la conversation, titres nettoyés (les anciens tours système gardaient leur balise brute). */
export const turnSource = (d: Data): TurnRow[] => {
  const dismissed = new Set(d.deck.dismissed)
  return sortRows(
    d.turns.filter(r => !dismissed.has(r.id)).map(r => ({ ...r, title: turnTitle(r.title) || tr('Tâche', 'Task') })),
  )
}

/**
 * Sous-agents de CETTE conversation, vus comme des lignes (sans ceux fermés par ✕). Les agents des
 * autres sessions restent dans le panneau /orchestre : ici ils noyaient les agents en cours.
 */
export const agentSource = (d: Data): TurnRow[] => {
  const dismissed = new Set(d.deck.dismissed)
  return sortRows(d.recs.filter(r => r.session === d.session).map(rowFromRec).filter(r => !dismissed.has(r.id)))
}

/** Toutes les lignes (tours + agents), pour qui en a besoin d'un coup. */
export const filSource = (d: Data): TurnRow[] => sortRows([...turnSource(d), ...agentSource(d)])

/** Largeur fixe (en cellules) du bloc titre, pour que toutes les barres commencent au même endroit. */
const TITLE_WIDTH = 34
/** Cellules prises par le reste de la ligne (pourcentage, ✕, marges), et largeur moyenne d'une cellule. */
const ROW_REST_CELLS = 14
const CELL_PX = 7.2
const BAR_MIN_PX = 160
const BAR_MAX_PX = 900

/**
 * Largeur en pixels de la barre SVG, déduite de la largeur de la zone (en cellules). La barre est
 * dessinée à cette taille exacte : sans taille, l'app lui donnait la hauteur par défaut d'un cadre
 * (150 px), d'où les grands espaces entre les lignes.
 */
const barPx = (columns: number) =>
  Math.max(BAR_MIN_PX, Math.min(BAR_MAX_PX, Math.round((columns - TITLE_WIDTH - ROW_REST_CELLS) * CELL_PX)))

/**
 * Sources déjà dessinées des barres en cours, par ligne : la même source est rendue à chaque
 * rafraîchissement (toutes les 2 s). Une source qui change fait recharger l'image, qui clignote ;
 * la progression vient de l'animation CSS de la barre, pas d'un nouveau dessin.
 */
const stableBars = new Map<string, string>()
const MAX_STABLE_BARS = 100
const stableBar = (key: string, draw: () => string): string => {
  const hit = stableBars.get(key)
  if (hit !== undefined) return hit
  // ponytail: on vide tout au-delà de 100 barres, une LRU si un jour il en tourne autant à la fois.
  if (stableBars.size >= MAX_STABLE_BARS) stableBars.clear()
  const source = draw()
  stableBars.set(key, source)
  return source
}

/** La barre SVG (bureau, VS Code, mobile), à taille fixe ; matrice animée en SMIL dans un cadre interactif. */
const svgBar = (t: T, status: TurnRow['status'], label: string, title: string, columns: number, extra: { elapsedMs?: number; ratio?: number; rowId?: string }): RenderElement | null => {
  if (!('Svg' in t)) return null
  const { Svg } = t
  const width = barPx(columns)
  const { rowId, ...bar } = extra
  const draw = () => barSvg({ status, label, title, width, ...bar })
  // Figée par ligne, état, libellé, titre et largeur (l'un d'eux qui change redessine) : une ligne finie
  // ne redessine plus son SVG à chaque rafraîchissement.
  const source = rowId ? stableBar(`${rowId}|${status}|${label}|${title}|${width}`, draw) : draw()
  const alt = `${title}${tr(' : ', ': ')}${label}`
  // Cadre interactif dans tous les états : les animations SMIL de la matrice n'y tournent que là.
  return <Svg source={source} alt={alt} width={width} height={BAR_HEIGHT} isInteractive />
}

/**
 * La barre d'une ligne.
 * - Terminal (police à chasse fixe) : piste de grain texte, la pastille balaie la barre (`d.phase`).
 * - Bureau, VS Code, mobile : dessin SVG (matrice de points, badge qui suit le front, animations SMIL).
 */
const filBar = (t: T, d: Data, r: TurnRow, columns: number, isTerminal: boolean): RenderElement => {
  const { Box, Text } = t
  const label = pillLabel(r, d.now)
  const isLive = r.status === 'running'
  const svg = isTerminal
    ? null
    : // En cours : pas de durée dans l'infobulle, elle changerait la source à chaque rafraîchissement.
      svgBar(t, r.status, label, isLive ? r.title : `${r.title} · ${fmtDur((r.end ?? d.now) - r.start)}`, columns, {
        elapsedMs: (r.end ?? d.now) - r.start,
        rowId: r.id,
      })
  if (svg) return <Box flexGrow={1}>{svg}</Box>
  const color = pillColor(r, d.phase, d.now)
  const trackW = Math.max(MIN_TRACK, columns - ROW_FIXED_WIDTH)
  const { before, after } = track(trackW, label.length + 2, r.status, d.phase)
  const glyph = GLYPH[r.status]

  return (
    <Box flexGrow={1}>
      <Text mono color={glyph.color} dimColor>
        {before}
      </Text>
      <Text mono bold backgroundColor={color} color={isLive || r.status === 'failed' ? COL.white : COL.ink}>
        {` ${label} `}
      </Text>
      <Text mono color={glyph.color} dimColor>
        {after}
      </Text>
    </Box>
  )
}

/** Une ligne du FIL : glyphe, titre (largeur fixe), barre, pourcentage, durée au survol, ✕. */
const filRow = (t: T, d: Data, act: Actions, r: TurnRow, columns: number, isTerminal: boolean): RenderElement => {
  const { Box, Text, Button } = t
  const scope = `row-${r.id}`
  const glyph = GLYPH[r.status]

  return (
    <Box key={scope} gap={1} alignItems="center" hover={{ scope }}>
      <Box width={TITLE_WIDTH} flexShrink={0} gap={1}>
        <Text color={glyph.color}>{glyph.char}</Text>
        <Text wrap="truncate">{r.title}</Text>
        <Text dimColor wrap="truncate">{`· ${r.sub}`}</Text>
      </Box>
      {filBar(t, d, r, columns, isTerminal)}
      {percentCell(t, PERCENT[r.status])}
      <Box display="none" hover={{ scope, display: 'flex' }}>
        <Text dimColor>{`⏱ ${fmtDur((r.end ?? d.now) - r.start)}`}</Text>
      </Box>
      <Button key={`x-${r.id}`} plain onPress={() => void act.dismissRows([r.id])}>
        ✕
      </Button>
    </Box>
  )
}

/** Pourcentage aligné à droite dans une colonne fixe, puis l'air avant ✕ (comme la référence). */
const percentCell = (t: T, text: string): RenderElement => {
  const { Box, Text } = t
  return (
    <Box width={9} flexShrink={0}>
      <Box width={5} justifyContent="flex-end">
        <Text dimColor>{text}</Text>
      </Box>
    </Box>
  )
}

/** Nombre maximal de sous-agents listés sous la ligne « Agents ». */
const MAX_AGENT_LINES = 4

/**
 * Une sous-ligne d'agent, comme l'exemple : `▣ 1  ● nom (modèle)      Read   07s` sur une bande
 * teintée (violet en cours, vert fini). Clé `row-${id}` : la ligne de l'agent.
 */
const agentLine = (t: T, d: Data, a: TurnRow, i: number, columns: number, isTerminal: boolean): RenderElement => {
  const { Box, Text } = t
  const glyph = GLYPH[a.status]
  const tint = a.status === 'running' ? '#8B6CF633' : a.status === 'done' ? '#2FB45E33' : '#E24B4A33'
  // Enfants JSX directs (pas de tableau) : un Text ne porte pas de clé.
  const textBand = (
    <Box flexGrow={1} gap={1} paddingX={isTerminal ? 0 : 1} backgroundColor={isTerminal ? undefined : tint}>
      <Text color={glyph.color}>{glyph.char}</Text>
      <Text bold wrap="truncate">{a.title}</Text>
      <Text dimColor wrap="truncate">{`(${a.sub})`}</Text>
      <Box flexGrow={1} />
      {a.status === 'running' && <Text color={COL.violet}>{actionLabel(a.action || 'Agent')}</Text>}
      <Text dimColor>{fmtDur((a.end ?? d.now) - a.start)}</Text>
    </Box>
  )

  // Bureau : un SVG de la largeur de la barre, sous elle : robot + numéro, puis la bande arrondie.
  const svg = isTerminal ? null : agentBand(t, d, a, i, columns)
  if (svg) {
    return (
      <Box key={`row-${a.id}`} gap={1} alignItems="center">
        <Box width={TITLE_WIDTH} flexShrink={0} />
        {svg}
      </Box>
    )
  }

  return (
    <Box key={`row-${a.id}`} gap={1} alignItems="center">
      <Box width={TITLE_WIDTH} flexShrink={0} justifyContent="flex-end">
        <Text dimColor>{`▣ ${i + 1}`}</Text>
      </Box>
      {textBand}
    </Box>
  )
}

const agentBand = (t: T, d: Data, a: TurnRow, i: number, columns: number): RenderElement | null => {
  if (!('Svg' in t)) return null
  const { Svg } = t
  const elapsed = (a.end ?? d.now) - a.start
  const time = fmtDur(elapsed)
  const isLive = a.status === 'running'
  // Nom brut de l'outil (« Read »), comme l'exemple ; seulement un vrai outil : le libellé générique « Sous-agent » mangeait la place du modèle.
  const action = isLive && a.action && a.action !== 'Agent' ? a.action : undefined
  const width = barPx(columns)
  const draw = () =>
    agentBandSvg({ status: a.status, name: a.title, model: a.sub, action, time, width, index: i + 1, ...(isLive ? { liveFromMs: elapsed } : {}) })
  // En cours : même source tant que l'outil, la place et la tranche de COUNTER_S secondes ne changent pas ;
  // la durée avance en CSS dans l'image (une nouvelle source la ferait recharger).
  const source = isLive
    ? stableBar(`band|${a.id}|${i}|${action ?? ''}|${width}|${Math.floor(elapsed / (COUNTER_S * 1000))}`, draw)
    : draw()
  const sep = tr(' : ', ': ')
  const alt = isLive ? `Agent ${i + 1}${sep}${a.title} (${a.sub})` : `Agent ${i + 1}${sep}${a.title} (${a.sub}) · ${time}`
  return <Svg source={source} alt={alt} width={width} height={BAND_H} />
}

/**
 * Ligne de groupe « Agents » : une barre dont la pastille dit « 2 en cours » (ou « 3 terminés »),
 * remplie de la part d'agents finis, puis les sous-agents en dessous.
 */
const agentsGroup = (t: T, d: Data, act: Actions, agents: TurnRow[], columns: number, isTerminal: boolean): RenderElement[] => {
  const { Box, Text, Button } = t
  const running = agents.filter(a => a.status === 'running').length
  const done = agents.length - running
  const status: TurnRow['status'] = running > 0 ? 'running' : agents.every(a => a.status === 'failed') ? 'failed' : 'done'
  const label = running > 0 ? `${running} ${tr('en cours', 'running')}` : `${done} ${tr('terminés', 'done')}`
  const ratio = agents.length > 0 ? done / agents.length : 0
  const pct = `${Math.round(ratio * 100)}%`
  const glyph = GLYPH[status]
  const head: TurnRow = { id: 'agents', title: 'Agents', sub: '', status, start: 0, action: label, session: '' }
  const svg = isTerminal ? null : svgBar(t, status, label, 'Agents', columns, { ratio })

  return [
    <Box key="row-agents" gap={1} alignItems="center">
      <Box width={TITLE_WIDTH} flexShrink={0} gap={1}>
        <Text color={glyph.color}>{glyph.char}</Text>
        <Text>Agents</Text>
      </Box>
      {svg ? <Box flexGrow={1}>{svg}</Box> : filBar(t, d, head, columns, true)}
      {percentCell(t, pct)}
      <Button key="x-agents" plain onPress={() => void act.dismissRows(agents.map(a => a.id))}>
        ✕
      </Button>
    </Box>,
    ...agents.slice(0, MAX_AGENT_LINES).map((a, i) => agentLine(t, d, a, i, columns, isTerminal)),
    ...(agents.length > MAX_AGENT_LINES
      ? [
          <Box key="agents-more" paddingLeft={TITLE_WIDTH + 1}>
            <Text dimColor>{tr(`+ ${agents.length - MAX_AGENT_LINES} autres agents`, `+ ${agents.length - MAX_AGENT_LINES} more agents`)}</Text>
          </Box>,
        ]
      : []),
  ]
}

/**
 * Ligne repliable « Terminées » : regroupe les tours finis ou bloqués (et le groupe Agents quand plus
 * aucun agent ne tourne). Fermée par défaut ; ▸ / ▾ l'ouvre ou la ferme, ✕ les ferme toutes.
 */
const doneNest = (t: T, d: Data, act: Actions, rows: TurnRow[], agentIds: string[], inner: RenderElement[]): RenderElement[] => {
  const { Box, Text, Button } = t
  const isOpen = d.deck.isDoneOpen === true
  const failed = rows.filter(r => r.status === 'failed').length
  const count = rows.length + (agentIds.length > 0 ? 1 : 0)
  const n = (k: number, word: string) => `${k} ${word}${k > 1 && getLang() === 'fr' ? 's' : ''}`
  const doneWord = tr('terminée', 'finished')
  const sub = failed > 0 ? `${n(count - failed, doneWord)} · ${n(failed, tr('bloquée', 'stuck'))}` : n(count, doneWord)

  return [
    <Box key="row-done-nest" gap={1} alignItems="center">
      <Button key="done-nest" plain onPress={() => void act.toggleDone()}>
        {`${isOpen ? '▾' : '▸'} ${tr('Sessions terminées', 'Finished sessions')}`}
      </Button>
      <Text dimColor>{`· ${sub}`}</Text>
      <Box flexGrow={1} />
      <Button key="x-done" plain onPress={() => void act.dismissRows([...rows.map(r => r.id), ...agentIds])}>
        ✕
      </Button>
    </Box>,
    ...(isOpen ? [<Box key="done-body" flexDirection="column" paddingLeft={2}>{inner}</Box>] : []),
  ]
}

/**
 * Le FIL : les tours en cours, la ligne « Agents » si un agent tourne, puis le groupe repliable des
 * sessions terminées ou bloquées ; au plus VISIBLE_ROWS tours.
 */
/** Marge (ms) pour qu'un agent lancé juste avant le plus ancien agent en cours compte dans le même lot. */
const BATCH_SLACK_MS = 30_000

export const filRows = (t: T, d: Data, act: Actions, columns: number, isTerminal = true): RenderElement[] => {
  const turns = turnSource(d).slice(0, VISIBLE_ROWS)
  const agents = agentSource(d)
  const live = turns.filter(r => r.status === 'running')
  const finished = turns.filter(r => r.status !== 'running')
  const agentsLive = agents.some(a => a.status === 'running')
  // En cours : seulement le lot actuel (lancés autour du plus ancien agent en cours), comme l'exemple ;
  // les agents finis plus tôt sont masqués le temps que le lot tourne, puis tout passe dans « Sessions terminées ».
  const batchStart = Math.min(...agents.filter(a => a.status === 'running').map(a => a.start))
  const batch = agentsLive ? agents.filter(a => a.status === 'running' || a.start >= batchStart - BATCH_SLACK_MS) : agents
  const agentRows = batch.length > 0 ? agentsGroup(t, d, act, batch, columns, isTerminal) : []
  const nested = [...(agentsLive ? [] : agentRows), ...finished.map(r => filRow(t, d, act, r, columns, isTerminal))]
  const hasNest = finished.length > 0 || (!agentsLive && agents.length > 0)

  const sections: RenderElement[][] = [
    ...live.map(r => [filRow(t, d, act, r, columns, isTerminal)]),
    ...(agentsLive ? [agentRows] : []),
    ...(hasNest ? [doneNest(t, d, act, finished, agentsLive ? [] : agents.map(a => a.id), nested)] : []),
  ]
  return sections.flatMap((s, i) => (i === 0 ? s : [...separator(t, columns, isTerminal, i), ...s]))
}

/** Hauteur (px) du séparateur : la ligne de 1 px au milieu donne l'air entre les groupes, comme l'exemple. */
const SEP_H = 17

/**
 * Fine ligne entre deux groupes du FIL (bureau seulement : le moteur n'a pas de bordure d'un seul côté).
 * Dessinée plus large que la carte et coupée par la Box, pour aller d'un bord à l'autre.
 */
const separator = (t: T, columns: number, isTerminal: boolean, i: number): RenderElement[] => {
  if (isTerminal || !('Svg' in t)) return []
  const { Box, Svg } = t
  // Largeur d'une ligne : titre + barre + pourcentage et ✕, suit la largeur des barres.
  const w = Math.round((TITLE_WIDTH + ROW_REST_CELLS) * CELL_PX) + barPx(columns)
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${SEP_H}" viewBox="0 0 ${w} ${SEP_H}">` +
    `<rect y="${(SEP_H - 1) / 2}" width="${w}" height="1" fill="#8a8a8a" fill-opacity=".22"/></svg>`
  return [
    <Box key={`sep-${i}`} overflow="hidden">
      <Svg source={source} alt="" width={w} height={SEP_H} />
    </Box>,
  ]
}

// ---- JAUGE ---------------------------------------------------------------------

const DAY_MS = 86_400_000

/**
 * Délai avant la réinitialisation de la fenêtre 7 j : « dans 3 h 38 » / « dans 38 min » sous 24 h,
 * sinon la date (« réinit. sam. 21:59 »).
 */
const fmtWeekReset = (resetsAt: number, now: number): string => {
  const ms = resetsAt - now
  if (ms > DAY_MS) {
    const dt = new Date(resetsAt)
    const locale = tr('fr-FR', 'en-GB')
    const day = dt.toLocaleDateString(locale, { weekday: 'short' })
    const time = dt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
    return `${tr('réinit.', 'resets')} ${day} ${time}`
  }
  const m = Math.max(0, Math.round(ms / 60_000))
  const left = m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`
  return `${tr('dans', 'in')} ${left}`
}

/** Les morceaux de la ligne d'usage : contexte (avec sa couleur), 5 h, 7 j, coût. */
const jaugeParts = (d: Data) => {
  const tokens = d.ctx.tokens ?? 0
  const win = d.ctx.window
  const pct = d.ctx.percent ?? (win > 0 ? (tokens / win) * 100 : 0)
  const five = d.limits.find(l => l.kind === 'five_hour')
  const week = d.limits.find(l => l.kind === 'seven_day')
  return {
    pct,
    ctx: win > 0 ? `${tr('Contexte', 'Context')} ${fmtTokFr(tokens)} / ${fmtTokFr(win)} (${Math.round(pct)} %)` : `${tr('Contexte', 'Context')} ${Math.round(pct)} %`,
    five: five ? `5 h${five.resetsAt ? `${tr(' : ', ': ')}${fmtRemaining(five.resetsAt - d.now)}` : ''} · ${Math.round(five.pct)} %` : undefined,
    week: week
      ? `${tr('7 j', '7 d')} ${Math.round(week.pct)} %${week.resetsAt ? ` (${fmtWeekReset(week.resetsAt, d.now)})` : ''}`
      : undefined,
    cost: tr(`≈ ${num(d.cost, 2)} $ (prix API)`, `≈ $${num(d.cost, 2)} (API prices)`),
    cache: d.exchange?.cachePct === undefined ? undefined : tr(`cache lu ${d.exchange.cachePct} %`, `cache reused ${d.exchange.cachePct}%`),
    last: d.exchange?.at === undefined ? undefined : `${tr('dernier échange', 'last exchange')} ${fmtAgo(d.now - d.exchange.at)}`,
  }
}

/**
 * Ligne d'usage, comme la vidéo de référence : contexte coloré · 5 h · 7 j · coût et cache lu en gris
 * (la fin est coupée si la place manque), puis « · dernier échange il y a 1 s » en gris dessous.
 */
export const jaugeRow = (t: T, d: Data): RenderElement => {
  const { Box, Text } = t
  const p = jaugeParts(d)
  const rest = [p.five, p.week].filter(Boolean).map(x => ` · ${x}`).join('')
  const grey = [p.cost, p.cache].filter(Boolean).map(x => ` · ${x}`).join('')

  return (
    <Box key="jauge" flexDirection="column">
      <Box flexDirection="row">
        <Text color={gaugeColor(p.pct)} wrap="truncate">
          {p.ctx}
        </Text>
        <Text wrap="truncate">{rest}</Text>
        <Text dimColor wrap="truncate">{grey}</Text>
      </Box>
      {p.last && <Text dimColor wrap="truncate">{` · ${p.last}`}</Text>}
    </Box>
  )
}

/**
 * La même jauge en une ligne de texte, pour le terminal : sa ligne d'aide sous la saisie n'accepte
 * qu'un texte ajouté en fin de ligne (`tail`), dessiné en gris.
 */
export const jaugeText = (d: Data): string => {
  const p = jaugeParts(d)
  return [p.ctx, p.five, p.week, p.cost, p.cache, p.last].filter(Boolean).join(' · ')
}

// ---- Barre d'outils et roue dentée ----------------------------------------------

/** Stylo, annuler, relais et message d'erreur du relais. */
export const toolsRow = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button } = t
  const f = d.features

  return (
    <Box key="tools" gap={1}>
      {f.stylo && (
        <Button key="stylo" onPress={() => void act.improve()}>
          {tr('✎ Améliorer le prompt', '✎ Improve the prompt')}
        </Button>
      )}
      {d.deck.lastDraft && (
        <Button key="undo" plain onPress={() => void act.undoDraft()}>
          {tr('↩ Annuler', '↩ Undo')}
        </Button>
      )}
      {f.relais && (
        <Button key="relais" onPress={() => void act.relay()}>
          {d.relay.status === 'writing' ? tr('⇄ Relais en cours…', '⇄ Handing over…') : tr('⇄ Passer le relais', '⇄ Hand over')}
        </Button>
      )}
      {f.relais && f.autoRelay && <Text dimColor>{`auto ≥ ${f.relayPct} %`}</Text>}
      {d.relay.status === 'error' && <Text color={COL.yellow}>{d.relay.message ?? ''}</Text>}
    </Box>
  )
}

/** Pastilles du pied de page : une par fonction (active = mise en avant), puis ⚙ qui ouvre les réglages. */
export const chipsRow = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Button } = t
  const f = d.features

  return (
    <Box key="chips" gap={1} alignItems="center">
      {/* Autonome et Pilote d'abord : le pied de page coupe la fin de la rangée quand elle est trop longue. */}
      {/* Pilote : propre à la session (pas un réglage mémorisé), d'où un bouton à part. */}
      {d.pilote.isOn ? (
        <Button key="chip-pilote" variant="primary" onPress={() => void act.togglePilote()}>
          {tr('Pilote', 'Pilot')}
        </Button>
      ) : (
        <Button key="chip-pilote" plain dimColor onPress={() => void act.togglePilote()}>
          {tr('Pilote', 'Pilot')}
        </Button>
      )}
      {/* Mode autonome : propre à la session, déclenché par la personne seulement. */}
      {d.orga.auto ? (
        <Button key="chip-auto" variant="primary" onPress={() => void act.toggleAuto()}>
          {`${tr('Autonome', 'Autonomous')} ${fmtHours(autonomyOf(d).hours)}`}
        </Button>
      ) : (
        <Button key="chip-auto" plain dimColor onPress={() => void act.toggleAuto()}>
          {tr('Autonome', 'Autonomous')}
        </Button>
      )}
      {chips().map(({ key, label }) =>
        // N'écrire que les propriétés posées : l'app refuse `plain` présent avec une autre valeur que `true`.
        f[key] ? (
          <Button key={`chip-${key}`} variant="primary" onPress={() => void act.toggleFeature(key)}>
            {label}
          </Button>
        ) : (
          <Button key={`chip-${key}`} plain dimColor onPress={() => void act.toggleFeature(key)}>
            {label}
          </Button>
        ),
      )}
      <Button key="chip-gear" plain onPress={() => void act.toggleGear()}>
        ⚙
      </Button>
    </Box>
  )
}

/** Réglages avancés : relais automatique et seuil. */
export const gearRow = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button } = t
  const f = d.features

  return (
    <Box key="gear-row" gap={1} flexWrap="wrap">
      <Button key="set-autoRelay" plain onPress={() => void act.toggleFeature('autoRelay')}>
        {`${f.autoRelay ? '●' : '○'} ${tr('Relais auto', 'Auto handover')}`}
      </Button>
      <Text dimColor>{tr('Seuil', 'Threshold')}</Text>
      <Button key="relay-minus" plain onPress={() => void act.stepRelayPct(-RELAY_STEP)}>
        −
      </Button>
      <Text>{`${f.relayPct} %`}</Text>
      <Button key="relay-plus" plain onPress={() => void act.stepRelayPct(RELAY_STEP)}>
        +
      </Button>
    </Box>
  )
}
