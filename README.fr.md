# Orchestre

[English](README.md) · **Français**

**Le poste de pilotage de vos agents dans Claude Code.** Orchestre est un mod pour Claude Code. Il montre en direct ce que font la session et ses sous-agents. Il organise le travail en niveaux d'agents, avec le bon modèle à chaque niveau. Il peut aussi mener une tâche de bout en bout en autonomie : cadrage, tests, CI, puis mise en prod, avec des garde-fous que le modèle ne peut pas contourner.

![Le FIL : une barre par tour et par sous-agent, au-dessus de la saisie](docs/images/fil.svg)

L'affichage, les compteurs, les validations et les garde-fous sont calculés par le code du mod, sans passer par le modèle. Ils ne consomment donc pas de tokens. Le mod fonctionne dans l'application de bureau de Claude Code, dans VS Code, sur mobile et dans le terminal, où l'affichage est en texte.

## Sommaire

- [Ce que fait Orchestre](#ce-que-fait-orchestre)
- [Comment ça marche](#comment-ça-marche)
- [Installation](#installation)
- [Tutoriel : prise en main en 10 minutes](#tutoriel--prise-en-main-en-10-minutes)
- [Référence](#référence)
- [Observabilité avec OpenTelemetry](#observabilité-avec-opentelemetry)
- [Ce qui coûte des tokens](#ce-qui-coûte-des-tokens)
- [Sécurité et limites](#sécurité-et-limites)
- [Développement](#développement)

## Ce que fait Orchestre

| Fonction | En bref |
|---|---|
| **FIL** | Une barre animée par tour de conversation et par sous-agent, avec l'outil en cours, la durée et le pourcentage. |
| **JAUGE** | Une ligne sous la saisie : contexte utilisé, limite des 5 heures, usage des 7 jours, coût estimé. |
| **CAP** | Après chaque réponse, une carte « Et maintenant, on fait quoi ? » qui propose 4 suites en un clic. |
| **PILOTE** | Cadrage par questions, feu vert demandé par le mod, puis tests locaux, CI et prod en autonomie. |
| **AUTONOME** | Un bouton qui coupe les demandes d'approbation pour la session, en gardant les refus de sécurité. |
| **NIVEAUX** | Session principale (Opus), un orchestrateur par chantier (Sonnet), des exécutants (Haiku, ou Sonnet si la tâche est complexe). |
| **CHANTIERS** | Un tableau partagé entre vos sessions : chantiers en cours, prochains chantiers avec un plan, chantiers à cadrer. Il estime aussi le temps pendant lequel Claude peut avancer seul. |
| **RELAIS** | Passe le travail à une conversation neuve sans perdre le fil, avant que le contexte sature. |
| **STYLO** | Réécrit votre prompt en sections claires (objectif, contexte, contraintes…). |
| **VALIDATIONS** | Retient les commandes sensibles (`git push`, `rm -rf`, migrations, déploiements…) et vous demande votre accord. |

## Comment ça marche

Orchestre est un **mod** : un module de code que Claude Code charge et qui se branche sur ses événements. Il est appelé au début et à la fin de chaque tour, à chaque appel d'outil, au lancement d'un sous-agent, à l'affichage d'un élément de l'interface…

```
 Vous ──► Claude Code ──► événements ──► Orchestre (hooks/register.tsx)
                                            │
             ┌──────────────────────────────┼──────────────────────────────┐
             ▼                              ▼                              ▼
     Dessin de l'interface         Décisions locales               État conservé
     bandeau, volet, jauge,        garde des commandes,            tours, agents, usage,
     barres SVG animées            modèle par niveau,              chantiers partagés
                                   étapes du pilote, CI (gh)       entre sessions
```

- **Rien ne passe par le modèle pour l'affichage.** Les barres, la jauge et le volet sont dessinés à partir de ce que Claude Code fournit au mod : usage, liste des agents, outils appelés.
- **Le mod décide, pas le modèle.** Le choix du modèle de chaque sous-agent, le refus d'une commande destructrice et la question de feu vert du pilote sont du code. Le modèle ne peut pas les contourner en le demandant.
- **La CI est vérifiée par le mod lui-même**, avec `gh run list`, jamais sur la parole du modèle.

## Installation

### Prérequis

- **Claude Code 2.1.331 ou plus récent.** Une version plus ancienne refuse le mod.
- **Pour le pilote :** `git` et la [CLI GitHub](https://cli.github.com/) (`gh`), connectée avec `gh auth login`. Ils servent à vérifier la CI.

### Option 1 : depuis la marketplace GitHub (recommandé)

Dans une session Claude Code ouverte dans un terminal :

```
/plugin install orchestre --marketplace TomTomCoder/orchestre
```

Répondez `y` pour ajouter la marketplace, puis choisissez la portée « utilisateur » avec Entrée.

Ou depuis un shell :

```bash
claude plugin install orchestre --marketplace TomTomCoder/orchestre
```

**Dans l'application de bureau**, où `/plugin` n'est pas disponible :
1. Cliquez sur **+** à côté de la saisie, puis **Plugins**.
2. Choisissez **Add marketplace** et saisissez `TomTomCoder/orchestre`.
3. Choisissez **Add plugin**, puis **orchestre**.

Pour les mises à jour : `/plugin update`.

### Option 2 : depuis un dossier (zip ou clone)

1. Récupérez le code dans `~/.claude/mods/orchestre` :
   ```bash
   git clone https://github.com/TomTomCoder/orchestre ~/.claude/mods/orchestre
   ```
2. Déclarez le dossier dans `~/.claude/settings.json`, dans le bloc `env`. Si `CLAUDE_CODE_PLUGIN_DIRS` existe déjà, ajoutez ce dossier à sa valeur au lieu de la remplacer :
   ```json
   {
     "env": {
       "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/orchestre"
     }
   }
   ```
3. Relancez Claude Code.

### Réglage conseillé : autoriser le niveau 2 d'agents

Par défaut, un sous-agent ne peut pas lancer ses propres sous-agents. Pour profiter des trois niveaux, ajoutez cette ligne dans le bloc `env` de `~/.claude/settings.json`, puis relancez Claude Code :

```json
"CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "2"
```

L'onglet « Délégation » du volet vous le rappelle si le réglage manque.

### Choisir la langue

L'interface existe en français et en anglais. Elle suit le réglage `language` de Claude Code, et passe en anglais s'il est absent. Pour forcer le français, réglez l'option **Langue / Language** du mod sur `fr` (dans les réglages du plugin).

### Vérifier l'installation

Ouvrez une session et envoyez un message. Le **FIL** apparaît au-dessus de la saisie, avec une barre pour votre tour, et la **jauge** s'affiche dessous. Tapez `/orchestre` : le volet s'ouvre sur l'onglet « Chantiers ».

## Tutoriel : prise en main en 10 minutes

### 1. Suivre le travail avec le FIL

Envoyez une demande à Claude. Une barre apparaît pour votre tour :

![Les états d'une barre : en cours, terminée, en échec](docs/images/etats-barres.svg)

- **En cours :** le badge violet affiche l'outil utilisé (« Commande », « Lecture »…) et avance avec le temps. La matrice de points s'illumine derrière lui.
- **Terminée :** le badge passe au vert, avec une coche et la durée. 100 % s'affiche à côté.
- **Échec ou interruption :** le badge passe au rouge.
- **Sous-agents :** chaque sous-agent a sa bande sous la barre du tour, avec son modèle, son action et son temps.
- **Survol et fermeture :** sur le bureau, la souris sur une ligne affiche le temps écoulé. La croix ✕ retire une ligne.

Les tours finis se rangent dans « Sessions terminées », replié par défaut.

### 2. Garder un œil sur la consommation avec la JAUGE

Sous la saisie, une ligne affiche :
- le contexte utilisé et son pourcentage ;
- le temps et l'usage restants sur la fenêtre de 5 heures ;
- l'usage sur 7 jours ;
- le coût estimé au prix de l'API ;
- la part du cache relue et l'heure du dernier échange.

Elle est verte jusqu'à 40 %, orange au-delà, rouge au-delà de 60 %.

### 3. Enchaîner avec la carte CAP

Après chaque réponse, la carte « Et maintenant, on fait quoi ? » propose :

1. Résume ce qui vient d'être fait en quelques lignes
2. Quelle est la prochaine étape logique ?
3. Analyse toutes les sessions et sous-sessions
4. Analyse toutes les sessions et sous-sessions, et pose-moi des questions progressivement pour chaque session afin de décider et te permettre d'avancer en autonomie

Un clic, ou les touches **1** à **4**, envoie la piste. **Autre** (touche **5**) permet de taper votre propre suite. La croix ferme la carte et la flèche la replie.

### 4. Confier une tâche au PILOTE

Tapez `/pilote` suivi de la tâche, par exemple :

```
/pilote Ajoute un export CSV des factures avec ses tests
```

![Le pilote : cadrage, feu vert, puis tests, CI et prod en autonomie](docs/images/pilote.svg)

1. **Cadrage.** Claude analyse le projet et pose toutes ses questions d'un coup : périmètre, commande de tests, branche, déploiement. L'option recommandée vient en premier.
2. **Feu vert.** Quand le plan est prêt, c'est **le mod**, pas le modèle, qui vous demande comment continuer :
   - « jusqu'en prod si la CI est verte » ;
   - « sans la prod » ;
   - « continuer le cadrage » ;
   - « planifier pour plus tard », qui range le plan dans l'onglet Chantiers.
3. **Exécution autonome.** Claude implémente, lance les tests, pousse, attend la CI, puis déploie si vous l'avez autorisé. Il ne pose plus de question et signale chaque étape. Le mod le relance tout seul à la fin de chaque tour.

**Douleur attendue.** Au cadrage, Claude pèse chaque décision (probabilité de devoir la changer × coût du changement). Il ne vous interroge que sur celles qui sont coûteuses à défaire (schéma de données, API publique, migrations, formats de fichiers, infrastructure, sécurité) et tranche seul les autres. Ces décisions figurent dans une section à part de la question du feu vert.

**Linter.** Si le projet a un linter (script `lint` dans `package.json`, config eslint, biome, ruff ou golangci, ou `Cargo.toml` pour clippy), « tests ok » n'est accepté qu'après une commande de test ET une commande de lint réussies. Chaque commande doit être lancée seule ou après `cd … &&` (le `cd` doit rester dans le projet). Seules des variables inoffensives peuvent la précéder (`CI`, `NODE_ENV`, `FORCE_COLOR`, `TZ`, `LANG`, `RUST_BACKTRACE`… ; jamais `PATH`, `NODE_OPTIONS`, `LD_*`, `DYLD_*`), et les options qui n'exécutent rien (`--passWithNoTests`, `--version`, `--help`, `--collect-only`, `--no-run`, `--listTests`, `--exit-zero`…) ne comptent pas. clippy n'est exigé que si `cargo clippy --version` fonctionne. Les formes de monorepo (`pnpm -r lint`, `turbo run lint`, `nx lint`…) sont reconnues. Toute modification de fichier pendant l'étape tests annule les preuves de test et de lint déjà retenues.

**Registre des mises en prod.** Au feu vert, puis quand « prod ok » est accepté, le mod ajoute une ligne à `.orchestre/releases.jsonl` dans le projet (ajout seul, chaque ligne chaînée à la précédente par SHA-256). L'entrée `released` contient la preuve de CI complète, la commande de déploiement réellement exécutée, l'environnement visé (`production`, `staging`… déduit de la commande, sinon `unknown`) et le digest d'artefact si la commande a affiché un `sha256:…`. Une entrée `failed_pause` garde les raisons de l'arrêt après 3 échecs. `/registre` vérifie la chaîne puis affiche le nombre d'entrées, la dernière livraison et la répartition des notes, ou la première ligne corrompue. Si le fichier ne peut pas être écrit, un toast le dit et le pilote continue. Seul `.orchestre/releases.jsonl` est ignoré quand le mod vérifie que l'arbre de travail est propre. C'est la dernière commande de déploiement réussie qui est enregistrée (un `--dry-run`, `--help`, `--version` ou une migration n'est jamais enregistré comme la livraison). Les secrets sont masqués avant l'écriture (`--token=…`, `--password …`, `VAR=valeur`, `Bearer …`, `Authorization: …`, `user:mdp@` dans une URL). Si la chaîne est déjà cassée, rien n'est ajouté et un toast nomme la ligne en défaut. Si l'écriture de `released` échoue, l'entrée est gardée et réessayée toutes les quelques secondes ; la note n'est demandée qu'une fois l'entrée écrite.

Tant que le pilote est actif ou que le mode autonome tourne, le modèle ne peut pas écrire dans `.orchestre/` (Write, Edit, NotebookEdit) ni modifier `.orchestre/releases*` par Bash (redirections, `tee`, `sed -i`, `rm`, `mv`, `cp`, `truncate`, `node -e`, `python -c`) ; la lecture reste permise. La chaîne détecte les altérations accidentelles ; ce n'est pas une signature.

**Votre note.** Après une livraison (et quand vous cliquez « Terminé » sur le chantier de la session), le mod demande une note : Conforme, À retravailler, Rejeté ou Je ne sais pas (fermez le dialogue pour ignorer). Elle est enregistrée comme entrée `evaluation`. Il n'y a pas de juge IA.

Une rangée « Pilote » en haut du bandeau montre l'étape en cours. Le pilote se met en pause après 3 échecs sur une étape, après un tour interrompu (Échap) ou après 3 tours sans rapport. « ▶ Reprendre » relance l'étape en cours, et ✕ éteint le pilote.

### 5. Travailler sans interruption avec le mode AUTONOME

Hors pilote, certaines commandes demandent votre accord, par exemple `git push`. Cliquez sur la pastille **Autonome** en bas, à côté du sélecteur de modèle : plus aucune approbation ne vous est demandée pour cette session.

- **Restent refusés :** les commandes destructrices (`rm -rf`, `git reset --hard`, `DROP TABLE`, `push --force`…) et les déploiements, qui ne passent que par l'étape prod du pilote.
- **Qui peut l'activer :** seulement vous. Aucun outil du modèle ne peut toucher ce bouton.
- **Estimation :** la pastille affiche le temps pendant lequel Claude peut avancer seul, par exemple « Autonome ≈ 2,5 h ».

**Autonomie pleine.** Pour les longues exécutions sans surveillance, le pilote s'appuie sur une décision humaine prise avant le départ (le feu vert et le contrat du plan), sur un bac à sable que vous activez dans les réglages de Claude Code, et sur un plafond de dépense facultatif (`budgetUsd`). Voir [Autonomie pleine](docs/autonomie-pleine.md).

### 6. Organiser les agents en NIVEAUX

![Les niveaux d'agents : Opus planifie, un Sonnet par chantier, des exécutants Haiku ou Sonnet](docs/images/niveaux.svg)

- **Niveau 0 :** la session principale planifie et délègue un sous-agent par chantier. Son modèle se choisit dans le sélecteur de l'app (Opus conseillé).
- **Niveau 1 :** un orchestrateur par chantier, Sonnet par défaut. Il découpe son chantier en tâches unitaires.
- **Niveau 2 :** des exécutants. En mode Auto, c'est Haiku pour une tâche simple, Sonnet pour une tâche complexe (refactorisation, migration, sécurité, consigne longue…).

Le mod **impose** le modèle au lancement de chaque agent. Dans le volet, onglet **Délégation**, cliquez sur le modèle d'un niveau pour le changer. Ce choix est mémorisé. L'arbre affiche N0, N1 et N2 devant chaque agent. Pour arrêter un agent, utilisez le bouton **Annuler** de sa carte, dans l'onglet **Agents**.

### 7. Planifier avec les CHANTIERS

Tapez `/orchestre` pour ouvrir le volet. L'onglet **Chantiers** est partagé entre toutes vos sessions où le mod tourne :

- **En cours d'implémentation :** chaque session apparaît dès son premier message. Elle est marquée inactive après 30 minutes sans activité. « ✓ Terminé » la range.
- **Prochaines, plan défini :** les plans mis de côté au feu vert du pilote. « ▶ Lancer ici » les reprend dans la session courante.
- **Prochaines, plan à définir :** ajoutez une idée dans le champ « Nouveau chantier… ». « Cadrer ici » lance son cadrage avec le pilote.

**L'autonomie estimée** s'affiche en tête de l'onglet. Elle prend la plus courte de deux durées : le temps avant d'atteindre votre quota (5 h ou 7 jours, au rythme de consommation récent) et la fin estimée du chantier en cours (d'après la durée moyenne de vos chantiers terminés). Elle vaut 0 h tant que la garde peut vous demander une approbation.

### 8. Changer de conversation avec le RELAIS

Quand le contexte se remplit, cliquez sur **⇄ Passer le relais**, ou tapez `/relais`.

1. Claude écrit un fichier de passation `RELAIS-AAAAMMJJ-HHMM.md` : objectif, ce qui est fait, état, prochaines étapes.
2. La conversation est vidée.
3. Un message de reprise est préparé dans la saisie : il ne reste qu'à l'envoyer.

L'option **Relais auto** (⚙) déclenche le relais toute seule au-delà d'un seuil de contexte, 40 % par défaut.

### 9. Mieux formuler avec le STYLO

Écrivez votre demande, puis cliquez sur **✎ Améliorer le prompt** : le texte est réécrit en sections (Objectif, Contexte, Contraintes, Méthode, Résultat attendu). **↩ Annuler** rétablit votre texte.

## Référence

### Commandes

| Commande | Effet |
|---|---|
| `/orchestre` | Ouvre ou ferme le volet. |
| `/pilote` | Active ou désactive le pilote pour la session. |
| `/pilote <tâche>` | Active le pilote et envoie la tâche en cadrage. |
| `/registre` | Vérifie le registre des mises en prod (`.orchestre/releases.jsonl`) : chaîne, dernière livraison, notes. |
| `/relais` | Passe le relais à une nouvelle conversation. |

### Pastilles du pied de page

**Autonome** et **Pilote** valent pour la session en cours. **Jauge**, **Fil**, **Cap**, **Relais** et **Stylo** activent ou coupent chaque fonction, et ce choix est mémorisé. **⚙** ouvre les réglages avancés : relais automatique et son seuil (de 10 % à 90 %).

### Onglets du volet

| Onglet | Contenu |
|---|---|
| **Chantiers** | Sessions en cours, prochains chantiers, autonomie estimée. |
| **Agents** | Une carte par agent : statut, durée, contexte, tokens, coût, bouton Annuler. |
| **Délégation** | Réglage des niveaux et arbre des agents (N0, N1, N2). |
| **Validations** | Demandes en attente et historique des décisions. |
| **Usage** | Fenêtres de 5 h et de 7 jours, historique sur 4 semaines, répartition par modèle. |
| **Projet** | Le fichier `docs/etat-projet.md`, que chaque agent met à jour en fin de tâche (modèle dans `docs/etat-projet.modele.md`). |

### Options du mod

**Langue / Language** (`language`) : `auto` (par défaut : réglage `language` de Claude Code, anglais sinon), `fr` ou `en`.

**Motifs sensibles** (`sensitivePatterns`) liste les commandes que la garde retient. Ce sont des expressions régulières séparées par `;`, testées sur `Outil: commande`. Par défaut, elle couvre :
- `git push`, `rm -r` et `rm -f`, `git reset --hard`, `DROP TABLE` et `DROP DATABASE` ;
- les migrations ;
- les déploiements (`deploy`, `kubectl apply`, `terraform apply`, `vercel --prod`…) ;
- les redirections d'écriture, `sed -i` et `tee`.

Vider l'option désactive la garde pour toutes les sessions.

**Règle état du projet** (`projectStateRule`, activée par défaut) : demande à la session principale, jamais aux sous-agents, de mettre à jour `docs/etat-projet.md` en fin de tâche. Désactivez-la pour supprimer ce rappel.

**Confirmer avant la prod** (`confirmBeforeProd`, désactivée par défaut) : juste avant une commande de déploiement du pilote, demande votre confirmation. La question montre la commande exacte, le HEAD, la CI verte et `git diff --stat` depuis la dernière livraison enregistrée (ou les 20 derniers commits). Un refus bloque la commande. Elle s'applique aussi en mode autonome.

## Observabilité avec OpenTelemetry

Claude Code exporte lui-même ses métriques via OpenTelemetry. Pour l'activer, ajoutez les variables dans le bloc `env` de `~/.claude/settings.json` :

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "http://localhost:4317"
  }
}
```

- **Protocole :** réglez `OTEL_EXPORTER_OTLP_PROTOCOL` selon votre collecteur (`grpc`, `http/json` ou `http/protobuf`). Un point d'entrée gRPC comme le port 4317 demande `grpc`.
- **Où le régler :** Claude Code ignore ces variables dans le `.claude/settings.json` d'un dépôt. Utilisez vos réglages utilisateur ou votre shell.
- **Métriques utiles :** `claude_code.cost.usage` (USD) et `claude_code.token.usage` (tokens) portent toutes deux un attribut `model`. `claude_code.session.count` compte les sessions démarrées ; elle n'a pas d'attribut `model`.
- **Un collecteur est nécessaire** (Grafana, Datadog, Honeycomb…). Sans lui, Orchestre continue d'afficher son estimation locale.

Source : [surveillance de Claude Code](https://code.claude.com/docs/en/monitoring-usage).

## Ce qui coûte des tokens

- **Le relais :** Claude rédige le fichier de passation.
- **Le pilote :** Claude cadre et travaille, et chaque relance automatique est un message.
- **Une piste du CAP :** c'est un message normal, comme si vous l'aviez tapé.
- **Tout le reste est gratuit,** car calculé localement : FIL, jauge, volet, chantiers, estimation, validations, STYLO.

## Sécurité et limites

- **La garde n'est pas une frontière de sécurité.** Elle repose sur des motifs de texte : une commande cachée dans un script passe. Elle évite les erreurs courantes, pas une intention malveillante.
- **Mode Autonome et pilote :** les commandes destructrices sont refusées, et un déploiement n'est accepté qu'à l'étape prod, avec une CI constatée verte par le mod.
- **Usage et coûts :** ce sont des estimations, pas la facture. Les fenêtres de 5 h et de 7 jours ne sont fournies que sur abonnement. L'historique ne couvre que les périodes où le mod tournait.
- **Estimation d'autonomie :** elle est grossière. Sans historique, le mod suppose 20 points de quota par heure et 1 h par chantier.
- **Tableau des chantiers :** il est partagé entre sessions sans verrou. Deux écritures dans la même seconde peuvent perdre une mise à jour, qui revient au tour suivant.
- **Registre des mises en prod :** il détecte une ligne modifiée ou retirée au milieu du fichier, pas une réécriture de toute la chaîne avec des hash recalculés, ni le retrait des dernières lignes. Ce n'est pas une signature : l'historique git du projet sert d'ancre. Le fichier est relu en entier à chaque écriture (limite de 4 Mio). **Sessions simultanées :** `$.fs` n'offre pas de création exclusive, donc il n'y a pas de verrou. Deux sessions du même projet qui écrivent au même instant peuvent perdre une ligne : le mod relit après l'écriture et recommence jusqu'à 3 fois, ce qui réduit le risque sans le supprimer. La garde Bash lit du texte : une commande qui cite seulement le registre à côté d'un `>` est refusée aussi.
- **Barres animées :** elles existent sur le bureau, VS Code et mobile. Le terminal affiche des barres en texte.
- **Sons :** ils sont coupés.

## Développement

```bash
git clone https://github.com/TomTomCoder/orchestre
claude plugin validate orchestre
claude plugin test orchestre
```

| Fichier | Rôle |
|---|---|
| `hooks/register.tsx` | Le moteur : événements, garde, pilote, relais, état. |
| `hooks/orga.ts`, `hooks/autonomie.ts` | Mode autonome, niveaux d'agents, chantiers, estimation d'autonomie. |
| `hooks/pilote-lib.ts` | Étapes du pilote, classement des commandes, vérification de la CI. |
| `hooks/registre.ts`, `hooks/pilote-registre.ts` | Registre des mises en prod : chaîne de hash, vérification, entrées écrites par le pilote. |
| `hooks/qualite.ts` | Détection du linter, note humaine, confirmation avant la prod. |
| `hooks/deck-views.tsx`, `hooks/deck-svg.ts` | Bandeau, FIL et barres SVG animées. |
| `hooks/views.tsx`, `hooks/tabs-*.tsx` | Volet `/orchestre` et ses onglets. |
| `hooks/*.test.tsx` | Tests (186), lancés par `claude plugin test`. |

Les contributions sont bienvenues : ouvrez une issue ou une pull request.

Notes de conception : [Identité par agent](docs/agent-identity.md) (non implémentée, en anglais).

## Licence

MIT, voir [LICENSE](LICENSE).
