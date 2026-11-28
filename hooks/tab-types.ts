import type { EngineInterface } from 'claude-code'

import type {
  Cap,
  Ctx,
  Deck,
  FeatureKey,
  Features,
  Limit,
  ProjectView,
  Rec,
  Relay,
  Req,
  Sample,
  TurnRow,
  UiState,
} from '../types'

/** Table d'éléments de la surface qui dessine (Box, Text, Button, Input...). */
export type T = ReturnType<EngineInterface['ui']['resolve']>

/** Tout ce que le dessin lit : des valeurs de session, jamais le modèle. Chargé par `load` dans register.tsx. */
export type Data = {
  // ---- panneau /orchestre ----
  recs: Rec[]
  queue: Req[]
  decisions: Req[]
  history: Sample[]
  limits: Limit[]
  cost: number
  ctx: Ctx
  now: number
  ui: UiState
  project: ProjectView
  blink: boolean
  // ---- bandeau au-dessus de la saisie (ex-cockpit) ----
  turns: TurnRow[]
  features: Features
  cap: Cap
  relay: Relay
  deck: Deck
  /** Compteur d'animation : +1 toutes les 500 ms tant que quelque chose bouge. */
  phase: number
  /** Session courante (8 premiers caractères) : le groupe « Agents » ne montre que ses sous-agents. */
  session: string
}

/** Ce que les boutons déclenchent. Implémenté par `actions($)` dans register.tsx. */
export type Actions = {
  // ---- panneau et validations ----
  setTab: (tab: UiState['tab']) => Promise<unknown>
  toggle: (key: string, list: 'expanded' | 'collapsed') => Promise<unknown>
  askKill: (id: string) => Promise<unknown>
  kill: (id: string) => Promise<unknown>
  purge: () => Promise<unknown>
  // ---- bandeau (ex-cockpit) ----
  toggleGear: () => Promise<unknown>
  /** Ouvre ou ferme le groupe « Sessions terminées ». */
  toggleDone: () => Promise<unknown>
  toggleFeature: (key: FeatureKey) => Promise<unknown>
  stepRelayPct: (delta: number) => Promise<unknown>
  /** Ferme des lignes du FIL (tours ou agents) : ajoutées à `deck.dismissed`, en une écriture. */
  dismissRows: (ids: string[]) => Promise<unknown>
  capPick: (text: string) => Promise<unknown>
  capHide: () => Promise<unknown>
  capFold: () => Promise<unknown>
  capSend: () => Promise<unknown>
  setOther: (text: string) => void
  improve: () => Promise<unknown>
  undoDraft: () => Promise<unknown>
  relay: () => Promise<unknown>
}
