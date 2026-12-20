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

/** Étapes du pilote : cadrage (questions), puis exécution autonome, l'une après l'autre. */
export type PiloteStep = 'cadrage' | 'tests' | 'ci' | 'prod' | 'fini'

/** Un run de CI relevé par le mod (gh) pour un commit. */
export type CiRun = { id: string; workflow: string; url: string; conclusion: string }

/** Dernier verdict de CI verte constaté par le mod : lu par la mise en prod. */
export type CiEvidence = {
  /** Commit entier vérifié. */
  sha: string
  /** `owner/repo`. */
  repo: string
  branch: string
  runs: CiRun[]
  /** Horodatage du verdict (ms, horloge du mod). */
  at: number
}

/** Preuves relevées par le mod pendant l'étape en cours (remises à zéro à chaque changement d'étape). */
export type PiloteProof = {
  /** Une commande de test reconnue a réussi pendant l'étape tests. */
  tests?: boolean
  /** Une commande de déploiement autorisée a réussi pendant l'étape prod. */
  deploy?: boolean
  /** Une commande de lint reconnue a réussi pendant l'étape tests. */
  lint?: boolean
  /** Commande de déploiement réellement exécutée (bornée) et digest d'artefact lu dans sa sortie. */
  deployCommand?: string
  deployDigest?: string
  /** HEAD au moment de la commande de déploiement. */
  deployHead?: string
}

/** Pilote automatique, propre à la session (non conservé d'une session à l'autre). */
export type Pilote = {
  isOn: boolean
  step: PiloteStep
  /** Arrêté après trop d'échecs, un tour interrompu ou à la demande : plus de relance automatique. */
  isPaused: boolean
  /** Accord donné au cadrage par la personne (question du mod, pas du modèle). */
  isProdAllowed: boolean
  /** Échecs signalés pour l'étape en cours (pause à 3). */
  attempts: number
  /** Tours finis d'affilée sans aucun rapport d'étape (pause au-delà de 2). */
  idleTurns: number
  /** Dernier message du pilote (vérification CI, raison d'une pause...). */
  note?: string
  /** Preuves de l'étape en cours (tests réussis, déploiement réussi). */
  proof?: PiloteProof
  /** Dernier verdict de CI verte (effacé quand le commit change ou au lancement). */
  ci?: CiEvidence
  /** La consigne de cadrage a déjà accompagné un message de la personne. */
  isBriefed?: boolean
  /** Motifs des derniers refus et échecs de l'étape (bornés, remis à zéro avec les tentatives). */
  reasons?: string[]
  /** Hash de l'entrée `approved` du registre, puis de l'entrée `released` une fois la prod livrée. */
  approvedHash?: string
  /** Heure du feu vert (ms) : début de la fenêtre où l'usage des modèles est compté pour la note. */
  approvedAt?: number
  releasedHash?: string
  /** La note humaine de ce chantier a déjà été demandée. */
  isRated?: boolean
  /** Entrée `released` figée mais pas encore écrite dans le registre (écriture ratée) : réessayée au tick suivant. */
  pendingRelease?: Record<string, unknown>
  /** Contrat du plan, fixé au feu vert : fichiers protégés (tests, CI, linter) que l'exécution ne doit pas modifier. */
  contract?: Contract
}

/** Contrat du plan : motifs de fichiers protégés, commit de départ et accord donné au feu vert. */
export type Contract = {
  protectedGlobs: string[]
  /** HEAD au moment du feu vert : la différence git part de lui. */
  baseSha?: string
  /** La personne a choisi l'option « tests et CI modifiables » : plus de contrôle. */
  isProtectedAllowed: boolean
}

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

/** Dernier échange de la session : part de l'entrée servie par le cache (0-100) et heure de fin. */
export type Exchange = { cachePct?: number; at?: number }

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
  tab: 'chantiers' | 'agents' | 'tree' | 'queue' | 'usage' | 'project'
  expanded: string[]
  collapsed: string[]
  confirmKill?: string
  denyFor?: string
}

export type ProjectView = { text: string; mtime: number; error?: string }

// ---- Hiérarchie des agents et chantiers ------------------------------------------------

/** Modèle imposé à un niveau ; `auto` (niveau 2) : haiku, ou sonnet si la tâche est complexe. */
export type LevelModel = 'opus' | 'sonnet' | 'haiku' | 'auto'

/** Réglage des niveaux, choisi depuis l'interface (conservé d'une session à l'autre). */
export type Levels = { isOn: boolean; n1: LevelModel; n2: LevelModel }

/** Ce que le moteur dit de la session : modèle principal et profondeur de délégation permise. */
export type EngineFacts = { mainModel?: string; depth?: number }

export type ChantierStatus = 'a-definir' | 'planifie' | 'en-cours' | 'fini'

/** Un chantier du tableau partagé entre sessions ($.store). */
export type Chantier = {
  id: string
  title: string
  status: ChantierStatus
  plan?: string
  /** Session qui le porte (8 premiers caractères). */
  session?: string
  start?: number
  end?: number
  /** Dernière activité. */
  at: number
}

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
      exchange: Shaped<Exchange>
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
      /** Pilote automatique de la session (cadrage, puis tests locaux → CI → prod en autonomie). */
      pilote: Shaped<Pilote>
      /** Mode autonome de la session : la garde « Motifs sensibles » ne pose plus de question. */
      auto: Shaped<boolean>
      levels: Shaped<Levels>
      facts: Shaped<EngineFacts>
      chantiers: Shaped<Chantier[]>
    }
  }
}
