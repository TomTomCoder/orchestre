import type { RenderElement } from 'claude-code'

import type { Rec } from '../types'
import {
  C,
  buildTree,
  clip,
  dots,
  fmtDur,
  fmtTokens,
  fmtUsd,
  gaugeColor,
  isFinished,
  statusColor,
  statusLabel,
  type Node,
} from './lib'
import type { Actions, Data, T } from './tab-types'
import { levelsBox } from './tabs-chantiers'
import { tr } from './i18n'

const family = (f: Rec['family']) => (f === 'autre' ? tr('Autre', 'Other') : f[0]!.toUpperCase() + f.slice(1))

/** Pastille de statut : fond plein, texte sombre (lisible en thème clair comme sombre). */
export const pill = (t: T, label: string, color: string, key?: string): RenderElement => {
  const { Text } = t

  return (
    <Text key={key} bold size="caption" color="#1A1A1A" backgroundColor={color}>{` ${label} `}</Text>
  )
}

/** Ligne de jauge façon terminal : `contexte  ●●●○○○○○○○  37 %  suffixe`. */
export const gauge = (t: T, label: string, pct: number, suffix = '', key?: string): RenderElement => {
  const { Box, Text } = t

  return (
    <Box key={key ?? `gauge-${label}`} gap={1}>
      <Text dimColor>{label.padEnd(8)}</Text>
      <Text color={gaugeColor(pct)}>{dots(pct)}</Text>
      <Text>{`${Math.round(pct)} %`}</Text>
      {suffix !== '' && <Text dimColor>{suffix}</Text>}
    </Box>
  )
}

const card = (t: T, d: Data, act: Actions, r: Rec): RenderElement => {
  const { Box, Text, Button } = t
  const isOpen = d.ui.expanded.includes(r.id)
  const end = r.endTime ?? d.now
  const live = !isFinished(r.status)

  return (
    <Box
      key={r.id}
      flexDirection="column"
      gap={1}
      borderStyle="round"
      borderColor={live ? statusColor(r.status) : undefined}
      borderDimColor={!live}
      padding={1}
    >
      <Box justifyContent="space-between">
        <Box flexDirection="column">
          <Text bold>{clip(r.name, 36)}</Text>
          <Text dimColor size="caption">{`${r.type} · ${r.model ?? family(r.family)}`}</Text>
        </Box>
        <Box flexDirection="column" alignItems="flex-end">
          {pill(t, statusLabel(r.status), statusColor(r.status))}
          <Text dimColor size="caption">{fmtDur(end - r.startTime)}</Text>
        </Box>
      </Box>
      <Text dimColor wrap="wrap">{isOpen ? r.task : clip(r.task, 90)}</Text>
      <Button key={`more-${r.id}`} plain onPress={() => act.toggle(r.id, 'expanded')}>
        {isOpen ? tr('Replier la tâche', 'Collapse task') : tr('Déplier la tâche', 'Expand task')}
      </Button>
      {gauge(t, tr('contexte', 'context'), r.ctxPct, '', `ctx-${r.id}`)}
      <Box justifyContent="space-between">
        <Text size="caption" dimColor>{`${fmtTokens(r.tokens)} tokens · ${fmtUsd(r.usd)}`}</Text>
        <Text size="caption" dimColor>{`session ${r.session}`}</Text>
      </Box>
      {live &&
        (d.ui.confirmKill === r.id ? (
          <Box gap={1}>
            <Text color={C.red}>{tr('Arrêter cet agent ?', 'Stop this agent?')}</Text>
            <Button key={`kill-yes-${r.id}`} variant="primary" onPress={() => act.kill(r.id)}>{tr('Oui, annuler', 'Yes, cancel')}</Button>
            <Button key={`kill-no-${r.id}`} onPress={() => act.askKill('')}>{tr('Non', 'No')}</Button>
          </Box>
        ) : (
          <Button key={`kill-${r.id}`} onPress={() => act.askKill(r.id)}>{tr('Annuler', 'Cancel')}</Button>
        ))}
    </Box>
  )
}

export const agentsTab = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button } = t
  const doneCount = d.recs.filter(r => isFinished(r.status)).length

  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between" alignItems="center">
        <Text bold size="heading">{`Agents · ${d.recs.length}`}</Text>
        <Button key="purge" onPress={() => act.purge()}>{tr(`Vider les terminés (${doneCount})`, `Clear finished (${doneCount})`)}</Button>
      </Box>
      {d.recs.length === 0 && <Text dimColor>{tr('Aucun agent pour le moment.', 'No agents yet.')}</Text>}
      {d.recs.map(r => card(t, d, act, r))}
    </Box>
  )
}

const node = (t: T, d: Data, act: Actions, n: Node, depth: number, label: string): RenderElement => {
  const { Box, Text, Button } = t
  const isFolded = d.ui.collapsed.includes(n.id)
  const r = n.rec
  const color = r ? statusColor(r.status) : undefined

  return (
    <Box key={n.id} flexDirection="column" paddingLeft={depth * 2}>
      <Box gap={1} alignItems="center">
        {n.children.length > 0 ? (
          <Button key={`fold-${n.id}`} plain onPress={() => act.toggle(n.id, 'collapsed')}>
            {isFolded ? '▸' : '▾'}
          </Button>
        ) : (
          <Text color={color}>●</Text>
        )}
        <Text bold>{label}</Text>
        {r && pill(t, statusLabel(r.status), color ?? C.cyan)}
        {n.children.length > 0 && <Text dimColor size="caption">{`Σ ${fmtTokens(n.tokens)} tok · ${fmtUsd(n.usd)}`}</Text>}
      </Box>
      {!isFolded &&
        n.children.map(c =>
          node(t, d, act, c, depth + 1, `N${depth + 1} · ${family(c.rec?.family ?? 'autre')} · ${clip(c.rec?.name ?? '', 32)}`),
        )}
    </Box>
  )
}

export const treeTab = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text } = t
  const tree = buildTree(d.recs)

  return (
    <Box flexDirection="column" gap={1}>
      {levelsBox(t, d, act)}
      <Text bold size="heading">{tr('Arbre de délégation', 'Delegation tree')}</Text>
      <Box flexDirection="column" borderStyle="round" borderDimColor padding={1}>
        {node(t, d, act, tree, 0, `N0 · ${d.orga.facts.mainModel ?? tr('session principale', 'main session')}`)}
      </Box>
      {d.recs.length === 0 && <Text dimColor>{tr('Aucune délégation.', 'No delegation yet.')}</Text>}
    </Box>
  )
}
