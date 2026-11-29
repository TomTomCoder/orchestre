# Orchestre

Un mod pour Claude Code qui réunit deux choses :

- un **panneau `/orchestre`** : le poste de pilotage de vos agents (qui travaille, combien ça consomme, quelles validations attendent) ;
- un **bandeau** juste au-dessus du champ de saisie (fil d'avancement, pistes de relance, relais, amélioration du prompt, validations), une **ligne d'usage** sous la saisie et des **pastilles** dans le pied de page, à côté du modèle, pour activer ou couper chaque fonction.

Tout l'affichage et les compteurs sont calculés par le code du mod, sans passer par le modèle.

## Le panneau `/orchestre`

`/orchestre` l'ouvre ou le ferme. Cinq onglets :

- **Agents** : une carte par agent (statut, durée, jauge de contexte, tokens, coût) et un bouton Annuler avec confirmation.
- **Délégation** : l'arbre session principale → sous-agents d'orchestration → sous-agents d'exécution, repliable, avec les sommes.
- **Validations** : les appels sensibles en attente (en lecture seule : « Répondez dans la question affichée au-dessus de la saisie ») et l'historique des décisions.
- **Usage** : fenêtres de 5 h et hebdomadaire, historique sur 4 semaines, répartition par modèle et par agent.
- **Projet** : le fichier `docs/etat-projet.md` (le modèle `docs/etat-projet.modele.md` donne son format ; une consigne ajoutée au prompt système demande à chaque agent de le mettre à jour en fin de tâche).

## Le bandeau au-dessus de la saisie

En haut, au plus **la carte CAP** (si la fonction est active). Dessous, la carte principale avec le fil (si « Fil » est actif) et les boutons. Les sessions terminées ou bloquées sont regroupées sous « Sessions terminées », fermé par défaut ; le groupe « Agents » ne montre que les sous-agents de la conversation courante. La jauge n'y est plus : elle passe sous la saisie.

**Validations** : quand un appel sensible est retenu (par exemple `git push`), le mod pose la question dans la **carte de question native de l'app** (tuiles numérotées, « Autre », Passer / Envoyer), au-dessus de la saisie : Approuver, Approuver pour la session, Refuser, Trop risqué. Un texte tapé dans « Autre » refuse l'appel et sert de motif à l'agent. Cette attente n'a **pas de limite de temps**. Pourquoi : un crochet n'a que 10 s de budget et le temps passé à attendre sa propre promesse compte ; seule l'attente d'un appel `$` (ici `$.ui.ask`) arrête l'horloge, car une personne répond à son rythme. Le mod ne dessine donc plus de carte de validation (la carte CAP est la seule carte du haut) et n'intercepte plus `AskUserQuestion`, dont le dialogue natif s'affiche directement.

**JAUGE** : une ligne d'usage **sous la boîte de saisie** (contexte avec son pourcentage, limite des 5 heures, usage des 7 jours, coût estimé), au-dessus de la ligne d'aide. Vert jusqu'à 40 %, orange au-delà de 40 %, rouge au-delà de 60 %. Sur le terminal, la ligne d'aide n'accepte qu'un texte gris en fin de ligne : la jauge y est donc un simple texte, sans couleur.

**FIL** : une barre par tour de conversation et par sous-agent, avec l'outil en cours. Sur le bureau, ce sont des **barres SVG animées** (grain pointillé qui scintille, pastille qui balaie, passage au vert à la fin) ; sur le terminal, des barres en texte. À la fin, la barre devient verte, affiche « ✓ ». Sur le bureau, la souris sur une ligne affiche le temps écoulé. Les lignes sont conservées d'une session à l'autre (7 jours, 30 au plus) ; « ✕ » retire une ligne.

**CAP** : après chaque réponse, une carte « Et maintenant, on fait quoi ? » propose 4 pistes fixes (résumé, prochaine étape, analyse des sessions, analyse avec questions pour avancer en autonomie).
- Cliquer sur une piste, ou taper **1** à **4**, l'envoie à Claude tout de suite.
- La croix cache la carte ; la flèche la replie.
- **Autre** (touche **5**) : un champ libre, puis **Envoyer** (ou Entrée). **Passer** ferme la carte sans rien envoyer.

**RELAIS** : prépare un changement de conversation sans perdre le fil.
- Bouton « ⇄ Passer le relais » (ou commande `/relais`).
- Claude écrit un fichier `RELAIS-AAAAMMJJ-HHMM.md` (objectif, ce qui est fait, état, prochaines étapes).
- Si le fichier existe, la conversation est vidée (`/clear`) et un message de reprise est préparé dans le champ de saisie : il ne reste qu'à l'envoyer.
- Si le fichier n'existe pas, rien n'est vidé et un message d'erreur s'affiche.
- Option « Relais auto » : le relais part tout seul quand le contexte atteint le seuil choisi (40 % par défaut).

**STYLO** : bouton « ✎ Améliorer le prompt ». Il réécrit votre texte en sections (Objectif, Contexte, Contraintes, Méthode, Résultat attendu) et remet le résultat dans la saisie. « ↩ Annuler » rétablit votre texte.

**PILOTE** : une session en deux temps, activée par session (pastille « Pilote », `/pilote`, ou `/pilote <tâche>` qui active et envoie la tâche ; éteint par défaut).
- **Cadrage** : à votre premier message, Claude analyse le projet et pose toutes ses questions de décision d'un coup, l'option recommandée en premier. Quand il a tout, il présente son plan et **le mod** (pas le modèle) vous demande le feu vert : « jusqu'en prod si la CI est verte », « sans la prod », ou « continuer le cadrage ».
- **Autonomie** : plus aucune question (AskUserQuestion refusée, appels sensibles passés sans demander). Claude enchaîne **tests locaux → CI → prod** et signale chaque étape ; le mod le relance tout seul à la fin de chaque tour.
- **Garde-fous** : l'étape CI n'est validée que si **le mod constate lui-même** (avec `gh run list`) que la CI du commit courant est verte. Un déploiement (`npm run deploy`, `vercel --prod`, `kubectl apply`, migrations…) n'est accepté qu'à l'étape prod, prod autorisée et CI verte revérifiée. Les commandes destructrices (`rm -rf`, `reset --hard`, `DROP`, `push --force`) sont refusées.
- **Pause** : 3 échecs sur une même étape, un tour interrompu (Échap) ou 3 tours sans rapport mettent le pilote en pause ; « ▶ Reprendre » relance l'étape en cours, ✕ éteint le pilote.

**Pastilles du pied de page** : « Cap », « Fil », « Jauge », « Relais » et « Stylo » s'affichent à côté du modèle ; cliquer sur l'une active ou coupe la fonction (mémorisé). « Pilote » s'y ajoute, mais vaut pour la session seulement. **⚙** ouvre, dans le bandeau, la rangée des réglages avancés : relais automatique et seuil (− et +, de 10 % à 90 %, par pas de 5). Vos choix sont mémorisés.

Il n'y a pas de pastille « Validations » : hors mode autonome, les appels sensibles restent retenus et validés par la question native.

**AUTONOME** : la pastille « Autonome » (pied de page, ou « Passer en autonome » dans l'onglet Chantiers) coupe la garde « Motifs sensibles » pour la session : plus aucune approbation demandée. Seule la personne peut l'activer (aucun outil du modèle n'y touche). Restent refusées : les commandes destructrices, et les déploiements hors de l'étape prod du pilote. La pastille affiche l'autonomie estimée.

**NIVEAUX D'AGENTS** (onglet « Délégation ») : niveau 0, la session principale, planifie et délègue ; niveau 1, un sous-agent d'orchestration par chantier (Sonnet par défaut) ; niveau 2, des sous-sous-agents d'exécution (Auto : Haiku, Sonnet si la tâche est complexe). Le mod impose le modèle à chaque lancement d'agent ; cliquer sur le modèle d'un niveau le change (mémorisé). Le niveau 2 exige `"CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH": "2"` dans `env` ; le volet le signale s'il manque. Le modèle du niveau 0 se choisit dans le sélecteur de l'app.

**CHANTIERS** (onglet par défaut du volet) : sessions en cours d'implémentation (toutes les sessions où le mod tourne, marquées inactives après 30 min), prochains chantiers au plan défini (« Planifier pour plus tard » au feu vert du pilote, puis « ▶ Lancer ici »), prochains chantiers au plan à définir (champ « Nouveau chantier », puis « Cadrer ici »). En tête : l'**autonomie estimée** en heures, la plus courte entre le quota (5 h ou 7 j, au rythme de consommation récent) et la fin estimée du chantier en cours (durée moyenne des chantiers terminés) ; 0 h tant que la garde peut demander.

## Ce qui coûte des tokens

- **Le relais**, au clic (ou au seuil automatique) : Claude doit rédiger le fichier de passation.
- **Le pilote** : c'est Claude qui cadre et travaille ; chaque relance automatique est un message de plus.
- **Tout le reste est gratuit** : panneau, jauge, fil, pistes du CAP, amélioration du prompt, validations sont calculés localement. Envoyer une piste du CAP est un message normal, comme si vous l'aviez tapé.

## Installation

Le dépôt est privé : il faut y avoir accès sur GitHub, et que votre machine ait déjà un identifiant git pour github.com (une clé SSH, ou `gh auth login` puis `gh auth setup-git`). L'installation n'en demande jamais.

À l'invite d'une session Claude Code dans un terminal :

```
/plugin install orchestre --marketplace TomTomCoder/orchestre
```

Répondez `y` pour ajouter la marketplace, puis choisissez la portée (utilisateur en premier, avec Entrée).

Depuis un shell :

```bash
claude plugin install orchestre --marketplace TomTomCoder/orchestre
```

Dans l'application de bureau, où `/plugin` ne fonctionne pas : cliquez sur + à côté de la saisie, puis Plugins, Add marketplace avec `TomTomCoder/orchestre`, puis Add plugin.

### Depuis un dossier local (développement)

Ajoutez le dossier du mod à `CLAUDE_CODE_PLUGIN_DIRS` dans `~/.claude/settings.json`, puis redémarrez Claude Code :

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "~/.claude/mods/orchestre"
  }
}
```

## Où modifier les réglages dans le code

| Ce que vous voulez changer | Où |
|---|---|
| Motifs d'appels sensibles (`sensitivePatterns`, option du mod) | expressions séparées par `;`, testées sur `Outil: commande`. Par défaut : `git push`, `rm -r/-f`, `reset --hard`, `DROP TABLE\|DATABASE`, migrations, déploiements (`deploy`, `kubectl apply`, `terraform apply`, `vercel --prod`), redirections d'écriture, `sed -i`, `tee` |
| Arbre, seuils de contexte du panneau, formats, état du projet | `hooks/lib.ts` |
| Seuils orange et rouge de la jauge | `ORANGE_PCT` (40) et `RED_PCT` (60) dans `hooks/deck-lib.ts` |
| Réglages par défaut du bandeau, plage du relais | `DEFAULT_FEATURES`, `RELAY_MIN`, `RELAY_MAX`, `RELAY_STEP` |
| Couleurs | `COL` |
| Lignes du FIL, durée de conservation | `VISIBLE_ROWS`, `MAX_ROWS`, `KEEP_MS` |
| Pistes de la carte CAP, réécriture du prompt | `CAP_TRACKS`, `improvePrompt` |
| Texte du relais et message de reprise | `handoffPrompt`, `resumeMessage` |

Le dessin est dans `hooks/views.tsx` (panneau, ligne d'usage, pastilles), `hooks/deck-views.tsx` (bandeau) et `hooks/deck-svg.ts` (barres SVG du FIL), le moteur dans `hooks/register.tsx`.

## Vérifier que tout fonctionne

```
claude plugin test <dossier du mod>
```

Tests : `hooks/orchestre.test.tsx` (panneau, validations, persistance), `hooks/deck.test.tsx` (bandeau), `hooks/edge.test.tsx` (cas limites) et `hooks/pilote.test.tsx` (pilote automatique). Il faut Claude Code 2.1.331 ou plus : une version plus ancienne refuse ce mod.

## Limites

**Panneau et validations**
- **Usage** : `$.session.usage()` ne fournit les fenêtres 5 h et hebdo que sur abonnement, en pourcentage entier, avec leur heure de réinitialisation. Le moteur ne garde aucun historique : l'histogramme est construit par le mod (un relevé toutes les 15 min) et ne couvre que les périodes où Claude Code tournait avec le mod chargé. Il montre les 12 dernières fenêtres de 5 h et 4 semaines glissantes.
- **Répartition par modèle et par agent** : elle ne couvre que les sous-agents. La consommation propre de la session principale n'est pas ventilée ; seul son coût total est connu. Les tokens comptés sont entrée + sortie + écriture de cache. Les coûts sont des estimations, pas la facture.
- **Tâche confiée** : le moteur ne donne pas le prompt d'un agent ; le mod le capte au lancement. Un agent lancé avant le chargement du mod n'affiche que sa description.
- **Validations** : le mod retient l'appel mais ne peut pas supprimer la demande de permission native de Claude Code, qui peut encore s'afficher après « Approuver ». La détection repose sur des motifs de texte : ce n'est pas une frontière de sécurité (une commande masquée dans un script passe). Si la question est fermée sans réponse (ou en mode `-p`, sans personne), l'appel est refusé (« Question fermée sans réponse »).
- **Questions des agents** (`AskUserQuestion`) : non interceptées, le dialogue natif s'affiche directement.
- **Annulation** : via `TaskStop`, seulement pour les agents de la session courante ; le moteur peut refuser d'arrêter un agent au premier plan (toast).
- **Persistance** : le stockage appartient au mod, pas au projet : agents terminés, décisions et lignes du FIL de tous les projets se retrouvent ensemble, avec leur session d'origine. Rien de secret n'y est écrit.
- **Sons** : coupés depuis la 0.2.2 ; pour les rétablir, remettre `$.audio.play` dans `ding` (`hooks/register.tsx`).
- **État du projet** : cherché à la racine de la session, pas forcément à la racine git ; relu toutes les 10 s (pas de surveillance de fichier).

**Bandeau**
- Les pistes du CAP et le STYLO suivent des règles locales : moins fins qu'un modèle, mais prévisibles et gratuits.
- Le relais dépend du modèle pour écrire le fichier : s'il ne l'écrit pas, rien n'est vidé et il faut réessayer.
- Sous la saisie, le terminal n'affiche qu'un texte gris en fin de ligne (pas de couleur, pas de pastille cliquable) ; les pastilles du pied de page et la ligne colorée existent sur le bureau, VS Code et mobile selon ce que la surface accepte.
- « Cache lu » et « dernier échange » ne sont pas fournis par l'API : ils ne sont pas affichés.
- Les animations SVG du FIL n'existent que sur le bureau, VS Code et mobile ; le terminal reste en texte.
- Le temps au survol n'existe pas sur le terminal (pas de souris).
- Les animations en texte (terminal) tournent à environ 2 images par seconde (redessin toutes les 500 ms) ; celles en SVG tournent à la cadence de l'écran.
- Les lignes du FIL d'une autre session sont marquées « interrompu » : on ne sait pas ce qu'elles sont devenues.

Validé avec `claude plugin validate` et `claude plugin test` en 2.1.331.

## Licence

MIT, voir `LICENSE`.
