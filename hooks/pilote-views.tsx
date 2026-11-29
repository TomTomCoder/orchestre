/**
 * Ligne du PILOTE en tête du bandeau : Cadrage ─ Tests locaux ─ CI ─ Prod, avec l'étape en cours,
 * les tentatives, le dernier message, Pause / Reprendre et ✕ (désactiver). Rien quand le pilote est éteint.
 */
import type { RenderElement } from 'claude-code'

import { COL } from './deck-lib'
import { MAX_ATTEMPTS, steps } from './pilote-lib'
import type { Actions, Data, T } from './tab-types'
import { tr } from './i18n'

const NOTE_MAX = 60

export const piloteRow = (t: T, d: Data, act: Actions): RenderElement | null => {
  const { Box, Text, Button } = t
  const p = d.pilote
  if (!p.isOn) return null
  const current = p.step === 'fini' ? steps().length : steps().findIndex(s => s.id === p.step)
  const glyph = (i: number) =>
    i < current
      ? { char: '✓', color: COL.green }
      : i === current
        ? p.isPaused
          ? { char: '⏸', color: COL.yellow }
          : { char: '●', color: COL.violet }
        : { char: '○', color: undefined }
  const isProdOff = p.step !== 'cadrage' && !p.isProdAllowed

  return (
    <Box key="pilote" gap={1} alignItems="center" flexWrap="wrap">
      <Text bold>{tr('Pilote', 'Pilot')}</Text>
      {steps().map((s, i) => {
        const g = glyph(i)
        const label = s.id === 'prod' && isProdOff ? tr('Prod (non autorisée)', 'Production (not allowed)') : s.label
        return (
          <Box key={`pilote-${s.id}`} gap={1}>
            {g.color ? <Text color={g.color}>{g.char}</Text> : <Text dimColor>{g.char}</Text>}
            {i === current ? <Text bold>{label}</Text> : <Text dimColor>{label}</Text>}
            {i < steps().length - 1 && <Text dimColor>─</Text>}
          </Box>
        )
      })}
      {p.attempts > 0 && <Text color={COL.yellow}>{tr(`tentative ${p.attempts}/${MAX_ATTEMPTS}`, `attempt ${p.attempts}/${MAX_ATTEMPTS}`)}</Text>}
      <Box flexGrow={1} />
      {p.note && (
        <Text dimColor wrap="truncate">
          {p.note.length > NOTE_MAX ? `${p.note.slice(0, NOTE_MAX - 1)}…` : p.note}
        </Text>
      )}
      {p.step !== 'fini' && (
        <Button key="pilote-pause" plain onPress={() => void act.pausePilote()}>
          {p.isPaused ? tr('▶ Reprendre', '▶ Resume') : '⏸ Pause'}
        </Button>
      )}
      <Button key="pilote-off" plain onPress={() => void act.togglePilote()}>
        ✕
      </Button>
    </Box>
  )
}
