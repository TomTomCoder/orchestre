export type Status = 'running' | 'waiting' | 'done' | 'failed' | 'killed'

/** Un agent (vivant ou terminé), tel que le tableau de bord le garde. */
export type Rec = {
  id: string
  /** Libellé de la session d'origine. */
  session: string
  parentId?: string
  name: string
  type: string
  model?: string
  family: 'opus' | 'sonnet' | 'haiku' | 'autre'
  task: string
  status: Status
  startTime: number
  endTime?: number
  tokens: number
  usd: number
  ctxPct: number
  /** Dernière activité connue (résumé de progression du moteur). */
  activity?: string
}

// ---- Bandeau (ex-cockpit) -----------------------------------------------------------

export type TurnStatus = 'running' | 'done' | 'failed'

/** Une ligne du FIL : un tour de la conversation (les sous-agents viennent de `recs`). */
export type TurnRow = {
  id: string
  title: string
  /** Complément dim après le titre (« conversation », type d'agent). */
  sub: string
  status: TurnStatus
  start: number
  end?: number
  /** Action en cours (nom de l'outil, résumé de progression). */
  action?: string
  /** Libellé de la session d'origine : les lignes survivent à un changement de session. */
  session: string
}

/** Fonctions activables une à une depuis la roue dentée ⚙. */
export type Features = {
  jauge: boolean
  fil: boolean
  cap: boolean
  relais: boolean
  stylo: boolean
  /** Carte de validation au-dessus de la saisie (les appels sensibles restent retenus : voir README). */
  validations: boolean
  /** Déclenche le relais tout seul au-delà de `relayPct`. */
  autoRelay: boolean
  relayPct: number
}

export type FeatureKey = 'jauge' | 'fil' | 'cap' | 'relais' | 'stylo' | 'validations' | 'autoRelay'

/** Pistes de relance de la carte « Et maintenant, on fait quoi ? ». */
export type Cap = { suggestions: string[]; isHidden: boolean }

export type Relay = { status: 'idle' | 'writing' | 'error'; file?: string; message?: string }

/** État d'affichage du bandeau. */
export type Deck = {
  isGearOpen: boolean
  isCapFolded: boolean
  /** Groupe « Sessions terminées » ouvert (fermé par défaut ; absent dans les anciens états). */
  isDoneOpen?: boolean
  /** Texte d'origine avant « Améliorer le prompt », pour « Annuler ». */
  lastDraft?: string
  /** Lignes du FIL fermées par ✕ (ids de tours ou d'agents). */
  dismissed: string[]
}

/** Remplissage de la fenêtre de contexte de la session. */
export type Ctx = { tokens?: number; window: number; percent?: number }

/** Une demande en attente ou tranchée : approbation d'outil ou question. */
export type Req = {
  id: string
  kind: 'approval' | 'question'
  agentId?: string
  /** Clé de la règle « approuver pour la session ». */
  rule?: string
  agent: string
  tool: string
  summary: string
  questions?: { question: string; options: string[] }[]
  at: number
  status: 'pending' | 'approved' | 'denied' | 'answered'
  reason?: string
  answer?: string
  answers?: Record<string, string>
  decidedAt?: number
  session: string
}

/** Un relevé d'usage toutes les 15 min. */
export type Sample = { at: number; five: number; week: number }

export type Limit = { kind: string; pct: number; resetsAt?: number }

export type UiState = {
  isOpen: boolean
  tab: 'agents' | 'tree' | 'queue' | 'usage' | 'project'
  expanded: string[]
  collapsed: string[]
  confirmKill?: string
  denyFor?: string
}

export type ProjectView = { text: string; mtime: number; error?: string }

declare module 'claude-code' {
  interface PluginState {
    orchestre: {
      recs: Shaped<Rec[]>
      queue: Shaped<Req[]>
      decisions: Shaped<Req[]>
      history: Shaped<Sample[]>
      limits: Shaped<Limit[]>
      cost: Shaped<number>
      ctx: Shaped<Ctx>
      // ---- ex-cockpit : bandeau au-dessus de la saisie ----
      turns: Shaped<TurnRow[]>
      features: Shaped<Features>
      cap: Shaped<Cap>
      relay: Shaped<Relay>
      deck: Shaped<Deck>
      phase: Shaped<number>
      now: Shaped<number>
      ui: Shaped<UiState>
      project: Shaped<ProjectView>
      blink: Shaped<boolean>
    }
  }
}
