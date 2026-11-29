/**
 * Onglet « Chantiers » du volet : sessions en cours d'implémentation, prochains chantiers au plan défini,
 * prochains chantiers au plan à définir ; estimation d'autonomie et bouton du mode autonome.
 * Onglet « Délégation » : réglage des niveaux d'agents (au-dessus de l'arbre, dans tabs-agents.tsx).
 */
import type { RenderElement } from 'claude-code'

import type { Chantier, LevelModel } from '../types'
import { modelLabel, STALE_MS, autonomyHours, byStatus, fmtHours } from './autonomie'
import { COL, fmtAgo } from './deck-lib'
import { clip } from './lib'
import { isAutonomous } from './pilote-lib'
import type { Actions, Data, T } from './tab-types'
import { tr } from './i18n'

const PLAN_MAX = 140
const DEPTH_FOR_LEVEL2 = 2

/** Autonomie estimée de la session (mode autonome ou pilote en exécution). */
export const autonomyOf = (d: Data) =>
  autonomyHours({
    isAuto: d.orga.auto || isAutonomous(d.pilote),
    limits: d.limits,
    history: d.history,
    chantiers: d.orga.chantiers,
    current: d.orga.chantiers.find(c => c.id === d.orga.self),
    now: d.now,
  })

const item = (t: T, d: Data, act: Actions, c: Chantier): RenderElement => {
  const { Box, Text, Button } = t
  const isStale = c.status === 'en-cours' && d.now - c.at > STALE_MS
  const isSelf = c.id === d.orga.self
  const where = c.session ? `session ${c.session}${isSelf ? tr(' (celle-ci)', ' (this one)') : ''} · ` : ''

  return (
    <Box key={`ch-${c.id}`} flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
      <Box gap={1} alignItems="center">
        <Text bold wrap="truncate">{clip(c.title, 60)}</Text>
        <Box flexGrow={1} />
        {c.status === 'planifie' && (
          <Button key={`ch-go-${c.id}`} variant="primary" onPress={() => void act.launchChantier(c.id)}>
            {tr('▶ Lancer ici', '▶ Start here')}
          </Button>
        )}
        {c.status === 'a-definir' && (
          <Button key={`ch-plan-${c.id}`} onPress={() => void act.launchChantier(c.id)}>
            {tr('Cadrer ici', 'Scope here')}
          </Button>
        )}
        {c.status === 'en-cours' && (
          <Button key={`ch-done-${c.id}`} plain onPress={() => void act.setChantier(c.id, 'fini')}>
            {tr('✓ Terminé', '✓ Done')}
          </Button>
        )}
        <Button key={`ch-del-${c.id}`} plain onPress={() => void act.removeChantier(c.id)}>
          ✕
        </Button>
      </Box>
      <Text dimColor size="caption">{`${where}${isStale ? tr('inactive · ', 'inactive · ') : ''}${fmtAgo(d.now - c.at)}`}</Text>
      {c.plan && c.status !== 'en-cours' && <Text dimColor wrap="wrap">{clip(c.plan, PLAN_MAX)}</Text>}
    </Box>
  )
}

const group = (t: T, d: Data, act: Actions, key: string, title: string, list: Chantier[], empty: string): RenderElement => {
  const { Box, Text } = t

  return (
    <Box key={key} flexDirection="column" gap={1}>
      <Text bold size="heading">{`${title} · ${list.length}`}</Text>
      {list.length === 0 ? <Text dimColor>{empty}</Text> : list.map(c => item(t, d, act, c))}
    </Box>
  )
}

export const chantiersTab = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button, Input } = t
  const list = d.orga.chantiers
  const a = autonomyOf(d)
  const isAuto = d.orga.auto

  return (
    <Box flexDirection="column" gap={1}>
      <Box key="autonomie" flexDirection="column" borderStyle="round" borderColor={isAuto ? COL.violet : undefined} borderDimColor={!isAuto} padding={1}>
        <Box gap={1} alignItems="center">
          <Text bold>{`${tr('Autonomie estimée', 'Estimated autonomy')}${tr(' : ', ': ')}${a.hours > 0 ? fmtHours(a.hours) : '0 h'}`}</Text>
          <Box flexGrow={1} />
          {isAuto ? (
            <Button key="auto-toggle" variant="primary" onPress={() => void act.toggleAuto()}>{tr('Autonome', 'Autonomous')}</Button>
          ) : (
            <Button key="auto-toggle" onPress={() => void act.toggleAuto()}>{tr('Passer en autonome', 'Go autonomous')}</Button>
          )}
        </Box>
        <Text dimColor size="caption">{`${tr('Limite : ', 'Limit: ')}${a.why}.`}</Text>
        {isAuto && <Text dimColor size="caption">{tr('Garde coupée pour cette session ; commandes destructrices refusées, déploiement seulement par le pilote.', 'Guard off for this session; destructive commands refused, deployment only through the pilot.')}</Text>}
      </Box>
      {group(t, d, act, 'g-run', tr('En cours d’implémentation', 'In progress'), byStatus(list, 'en-cours'), tr('Aucune session en cours.', 'No session in progress.'))}
      {group(t, d, act, 'g-plan', tr('Prochaines · plan défini', 'Upcoming · plan ready'), byStatus(list, 'planifie'), tr('Aucun plan en attente. « Planifier pour plus tard » au feu vert du pilote en range un ici.', 'No plan waiting. “Plan for later” at the pilot’s green light files one here.'))}
      {group(t, d, act, 'g-todo', tr('Prochaines · plan à définir', 'Upcoming · plan to scope'), byStatus(list, 'a-definir'), tr('Rien à cadrer.', 'Nothing to scope.'))}
      <Input key="ch-new" placeholder={tr('Nouveau chantier…', 'New workstream…')} onSubmit={v => void act.addChantier(v)} />
      <Text dimColor size="caption">{`${tr('Terminés : ', 'Done: ')}${byStatus(list, 'fini').length}`}</Text>
    </Box>
  )
}

/** Réglage des niveaux, en tête de l'onglet « Délégation ». */
export const levelsBox = (t: T, d: Data, act: Actions): RenderElement => {
  const { Box, Text, Button } = t
  const { levels, facts } = d.orga
  const depth = facts.depth
  const row = (n: 1 | 2, label: string, m: LevelModel) => (
    <Box key={`lvl-${n}`} gap={1} alignItems="center">
      <Text>{label}</Text>
      <Box flexGrow={1} />
      <Button key={`lvl-${n}-model`} onPress={() => void act.cycleLevel(n)}>{modelLabel(m)}</Button>
    </Box>
  )

  return (
    <Box key="levels" flexDirection="column" gap={1} borderStyle="round" borderDimColor padding={1}>
      <Box gap={1} alignItems="center">
        <Text bold>{tr('Niveaux d’agents', 'Agent levels')}</Text>
        <Box flexGrow={1} />
        {levels.isOn ? (
          <Button key="lvl-toggle" variant="primary" onPress={() => void act.toggleLevels()}>{tr('Actifs', 'On')}</Button>
        ) : (
          <Button key="lvl-toggle" plain dimColor onPress={() => void act.toggleLevels()}>{tr('Inactifs', 'Off')}</Button>
        )}
      </Box>
      <Box gap={1}>
        <Text>{tr('Niveau 0 · session principale', 'Level 0 · main session')}</Text>
        <Box flexGrow={1} />
        <Text dimColor>{facts.mainModel ?? tr('modèle inconnu', 'unknown model')}</Text>
      </Box>
      {row(1, tr('Niveau 1 · orchestration (un par chantier)', 'Level 1 · orchestration (one per workstream)'), levels.n1)}
      {row(2, tr('Niveau 2 · exécution (tâches unitaires)', 'Level 2 · execution (individual tasks)'), levels.n2)}
      {facts.mainModel && !/opus/i.test(facts.mainModel) && (
        <Text color={COL.yellow} size="caption">{tr('Le niveau 0 devrait tourner sur Opus : choisis-le dans le sélecteur de modèle de l’app.', 'Level 0 should run on Opus: pick it in the app’s model picker.')}</Text>
      )}
      {depth !== undefined && depth < DEPTH_FOR_LEVEL2 && (
        <Text color={COL.yellow} size="caption">
          {tr(`Profondeur permise : ${depth}. Pour le niveau 2, ajoute "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "2" dans env de ~/.claude/settings.json, puis relance.`, `Allowed depth: ${depth}. For level 2, add "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "2" to env in ~/.claude/settings.json, then restart.`)}
        </Text>
      )}
    </Box>
  )
}
