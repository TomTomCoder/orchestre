import type { EngineInterface, RenderElement, RenderInput } from 'claude-code'

import type { UiState } from '../types'
import { C, isFinished } from './lib'
import { agentsTab, treeTab } from './tabs-agents'
import { FALLBACK_COLUMNS, capCard, chipsRow, filRows, gearRow, jaugeRow, toolsRow } from './deck-views'
import { piloteRow } from './pilote-views'
import { queueTab } from './tabs-queue'
import { autonomyOf, chantiersTab } from './tabs-chantiers'
import { fmtHours } from './autonomie'
import { projectTab, usageTab, windowGauge } from './tabs-usage'
import type { Actions, Data, T } from './tab-types'
import { tr } from './i18n'

export type { Actions } from './tab-types'

type Dollar = EngineInterface

const tabs = (): { id: UiState['tab']; label: string }[] => [
  { id: 'chantiers', label: tr('Chantiers', 'Workstreams') },
  { id: 'agents', label: 'Agents' },
  { id: 'tree', label: tr('Délégation', 'Delegation') },
  { id: 'queue', label: tr('Validations', 'Approvals') },
  { id: 'usage', label: 'Usage' },
  { id: 'project', label: tr('Projet', 'Project') },
]

/**
 * Bandeau au-dessus de la saisie (appelé par register.tsx). En haut, la seule carte possible est la carte
 * CAP (pistes de relance, si `features.cap`) ; les validations passent par la question native de l'app
 * (`$.ui.ask`), pas par une carte du mod. Puis la carte principale : FIL, barre d'outils et, roue ouverte,
 * les réglages.
 */
export function band($: Dollar, e: RenderInput, d: Data, act: Actions): RenderElement {
  const t = $.ui.resolve(e) as T
  const { Box } = t
  const columns = e.viewport?.columns ?? FALLBACK_COLUMNS
  const showCap = d.features.cap && !d.cap.isHidden && d.cap.suggestions.length > 0
  const top = showCap ? capCard(t, d, act) : null
  const isTerminal = e.surface === 'terminal'
  // Bureau : les boutons pleins sont plus hauts qu'une ligne de texte et débordaient sur la ligne du
  // dessus (« Sessions terminées ») ; une ligne d'air au-dessus et entre les rangées de boutons les sépare.
  const air = isTerminal ? 0 : 1

  return (
    <Box flexDirection="column">
      {top}
      {/* Compacte comme l'exemple : pas d'espace vertical entre les lignes (chaque barre fait 24 px). */}
      <Box key="main" flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
        {piloteRow(t, d, act)}
        {d.features.fil && filRows(t, d, act, columns, isTerminal)}
        <Box key="buttons" flexDirection="column" marginTop={air} gap={air}>
          {toolsRow(t, d, act)}
          {d.deck.isGearOpen && gearRow(t, d, act)}
        </Box>
      </Box>
    </Box>
  )
}

/** Ligne d'usage sous la saisie (si la jauge est active), puis la ligne d'aide de l'app, conservée telle quelle. */
export function hint($: Dollar, e: RenderInput, d: Data, engineLine: RenderElement): RenderElement {
  const t = $.ui.resolve(e) as T
  const { Box } = t

  return (
    <Box flexDirection="column">
      {d.features.jauge && jaugeRow(t, d)}
      {engineLine}
    </Box>
  )
}

/** Pied de page : pastilles de fonctions et ⚙, puis le sélecteur de modèle de l'app. */
export function modes($: Dollar, e: RenderInput, d: Data, act: Actions, engineModes: RenderElement): RenderElement {
  const t = $.ui.resolve(e) as T
  const { Box } = t

  return (
    <Box gap={1} alignItems="center">
      {chipsRow(t, d, act)}
      {engineModes}
    </Box>
  )
}

/** Panneau latéral : en-tête façon terminal (comptes + jauges ●○), onglets, contenu. */
export function pane($: Dollar, e: RenderInput, d: Data, act: Actions): RenderElement {
  const t = $.ui.resolve(e) as T
  const { Box, Text, Button } = t
  const asks = d.queue.filter(r => r.status === 'pending').length
  const count = (s: string) => d.recs.filter(r => r.status === s).length
  const auto = autonomyOf(d)
  const body =
    d.ui.tab === 'chantiers'
      ? chantiersTab(t, d, act)
      : d.ui.tab === 'agents'
      ? agentsTab(t, d, act)
      : d.ui.tab === 'tree'
        ? treeTab(t, d, act)
        : d.ui.tab === 'queue'
          ? queueTab(t, d)
          : d.ui.tab === 'usage'
            ? usageTab(t, d)
            : projectTab(t, d)

  return (
    <Box flexDirection="column" paddingX={1} gap={1}>
      <Box flexDirection="column">
        <Text bold size="title">Orchestre</Text>
        <Box gap={2}>
          <Text color={C.cyan}>{`● ${count('running')} ${tr('en cours', 'running')}`}</Text>
          <Text color={C.yellow}>{`● ${count('waiting')} ${tr('en attente', 'waiting')}`}</Text>
          <Text color={C.green}>{`● ${d.recs.filter(r => isFinished(r.status)).length} ${tr('terminés', 'done')}`}</Text>
        </Box>
      </Box>
      <Box flexDirection="column">
        {windowGauge(t, d, 'five_hour', 'current')}
        {windowGauge(t, d, 'seven_day', 'weekly')}
        <Text dimColor size="caption">{tr('Coûts estimés, hors facturation.', 'Estimated costs, not the bill.')}</Text>
        <Text size="caption">{auto.hours > 0 ? `${tr('Autonomie : ', 'Autonomy: ')}${fmtHours(auto.hours)} (${auto.why})` : tr('Autonomie : 0 h (garde active)', 'Autonomy: 0 h (guard on)')}</Text>
      </Box>
      <Box gap={1} flexWrap="wrap">
        {tabs().map(tab => (
          <Button
            key={`tab-${tab.id}`}
            variant={d.ui.tab === tab.id ? 'primary' : 'secondary'}
            onPress={() => act.setTab(tab.id)}
          >
            {tab.id === 'queue' && asks > 0 ? `${tab.label} · ${asks}` : tab.label}
          </Button>
        ))}
      </Box>
      {body}
    </Box>
  )
}
