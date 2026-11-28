import type { RenderElement } from 'claude-code'

import type { Req } from '../types'
import { C, clip, fmtDate, fmtDur, oldestFirst } from './lib'
import { pill } from './tabs-agents'
import type { Data, T } from './tab-types'

/** Mention affichée sous les demandes en attente : la décision se prend dans la question native. */
export const ANSWER_HINT = 'Répondez dans la question affichée au-dessus de la saisie'

/** Une demande en attente, en lecture seule : la réponse passe par la question native de l'app (`$.ui.ask`). */
const item = (t: T, d: Data, r: Req): RenderElement => {
  const { Box, Text } = t

  return (
    <Box key={r.id} flexDirection="column" gap={1} borderStyle="round" borderColor={C.yellow} padding={1}>
      <Box justifyContent="space-between" alignItems="center">
        <Box gap={1} alignItems="center">
          {pill(t, 'approbation', C.yellow)}
          <Text bold>{r.tool}</Text>
        </Box>
        <Text dimColor size="caption">{`${r.agent} · depuis ${fmtDur(d.now - r.at)}`}</Text>
      </Box>
      <Box borderStyle="round" borderDimColor paddingX={1}>
        <Text mono wrap="wrap">{r.summary}</Text>
      </Box>
      <Text dimColor size="caption">{ANSWER_HINT}</Text>
    </Box>
  )
}

/** Onglet Validations : demandes en attente (lecture seule), puis historique des décisions. */
export const queueTab = (t: T, d: Data): RenderElement => {
  const { Box, Text } = t
  const pending = oldestFirst(d.queue.filter(r => r.status === 'pending'))

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold size="heading">{`Validations en attente · ${pending.length}`}</Text>
      {pending.length === 0 && <Text dimColor>Rien en attente.</Text>}
      {pending.map(r => item(t, d, r))}
      <Text bold size="heading">Décisions récentes</Text>
      {d.decisions.slice(0, 10).map(r => (
        <Box key={`dec-${r.id}`} gap={1} alignItems="center">
          {pill(t, r.status === 'approved' || r.status === 'answered' ? 'ok' : 'refusé', r.status === 'approved' || r.status === 'answered' ? C.green : C.red)}
          <Text size="caption" dimColor>
            {`${fmtDate(r.decidedAt ?? r.at)} · ${r.agent} · ${r.tool}${r.reason ? ` · ${clip(r.reason, 40)}` : ''} · ${r.session}`}
          </Text>
        </Box>
      ))}
    </Box>
  )
}
