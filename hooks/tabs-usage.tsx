import type { RenderElement } from 'claude-code'

import {
  C,
  clip,
  fmtDate,
  fmtDur,
  fmtTokens,
  fmtUsd,
  parseEtat,
  weeklyBars,
  windowBars,
  type Bar,
} from './lib'
import { gauge, pill } from './tabs-agents'
import type { Data, T } from './tab-types'

const section = (t: T, title: string, key: string, children: RenderElement[]): RenderElement => {
  const { Box, Text } = t

  return (
    <Box key={key} flexDirection="column" gap={1} borderStyle="round" borderDimColor padding={1}>
      <Text bold size="heading">{title}</Text>
      {children}
    </Box>
  )
}

const bars = (t: T, title: string, list: Bar[]): RenderElement =>
  section(t, title, `sec-${title}`, list.map(b => gauge(t, b.label, b.pct, '', `bar-${title}-${b.label}`)))

/** `5 h  ●●●○○○○○○○  37 %  ⟳ 2h28`, comme la ligne « current » de la capture. */
export const windowGauge = (t: T, d: Data, kind: string, title: string): RenderElement => {
  const { Text } = t
  const l = d.limits.find(x => x.kind === kind)
  if (!l) return <Text key={kind} dimColor>{`${title.padEnd(8)} pas de relevé (hors abonnement ?)`}</Text>
  const reset = l.resetsAt
    ? kind === 'five_hour'
      ? `⟳ ${fmtDur(l.resetsAt - d.now)}`
      : `⟳ ${fmtDate(l.resetsAt)}`
    : ''

  return gauge(t, title, l.pct, reset, `win-${kind}`)
}

export const usageTab = (t: T, d: Data): RenderElement => {
  const { Box, Text } = t
  const byModel = (['opus', 'sonnet', 'haiku', 'autre'] as const).map(f => {
    const rs = d.recs.filter(r => r.family === f)
    return { f, tokens: rs.reduce((n, r) => n + r.tokens, 0), usd: rs.reduce((n, r) => n + r.usd, 0) }
  })
  const topAgents = [...d.recs].sort((a, b) => b.usd - a.usd).slice(0, 8)

  return (
    <Box flexDirection="column" gap={1}>
      {section(t, 'Fenêtres', 'sec-windows', [
        windowGauge(t, d, 'five_hour', '5 h'),
        windowGauge(t, d, 'seven_day', 'semaine'),
      ])}
      {bars(t, 'Par semaine (4 semaines glissantes)', weeklyBars(d.history, d.now))}
      {bars(t, 'Par fenêtre de 5 h (12 dernières)', windowBars(d.history, d.now))}
      {section(t, 'Par modèle (sous-agents)', 'sec-model', byModel.map(m => (
        <Text key={`m-${m.f}`}>{`${m.f.padEnd(7)} ${fmtTokens(m.tokens)} tok · ${fmtUsd(m.usd)}`}</Text>
      )))}
      {section(t, 'Par agent', 'sec-agent', topAgents.map(r => (
        <Text key={`a-${r.id}`}>{`${clip(r.name, 28)} · ${fmtTokens(r.tokens)} tok · ${fmtUsd(r.usd)}`}</Text>
      )))}
      <Text dimColor size="caption">{`Session entière : ${fmtUsd(d.cost)} (estimation)`}</Text>
    </Box>
  )
}

export const projectTab = (t: T, d: Data): RenderElement => {
  const { Box, Text } = t
  if (d.project.error) return <Text color={C.yellow}>{d.project.error}</Text>
  const doc = parseEtat(d.project.text)
  const latest = [...doc.entries].sort((a, b) => a.date.localeCompare(b.date)).at(-1)
  const tone = (s: string) => (/termin|ok|fait|done/i.test(s) ? C.green : /échec|echec|fail/i.test(s) ? C.red : C.yellow)

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold size="heading">{doc.title ?? 'État du projet'}</Text>
      <Text dimColor size="caption">
        {`Fichier modifié le ${fmtDate(d.project.mtime)}${latest ? ` · dernière entrée : ${latest.date} par ${latest.agent}` : ''}`}
      </Text>
      {doc.intro.map((l, i) => (
        <Text key={`i-${i}`} dimColor>{l}</Text>
      ))}
      {doc.entries.map((en, i) => (
        <Box key={`e-${i}`} flexDirection="column" gap={1} borderStyle="round" borderDimColor padding={1}>
          <Box gap={1} alignItems="center">
            {pill(t, en.status, tone(en.status), `st-${i}`)}
            <Text bold>{en.agent}</Text>
            <Text dimColor size="caption">{en.date}</Text>
          </Box>
          {en.lines.slice(0, 3).map((l, j) => (
            <Text key={`l-${i}-${j}`}>{l}</Text>
          ))}
        </Box>
      ))}
    </Box>
  )
}
