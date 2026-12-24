# Autonomie pleine

L'autonomie pleine est l'usage d'Orchestre pour une longue exécution sans surveillance : Claude implémente, lance les tests, attend la CI et déploie si vous l'avez permis, sans vous poser de question en route. Elle combine le pilote, le mode Autonome et des garde-fous que vous réglez vous-même.

## Le principe : la décision humaine avant le départ

Le mod ne cherche pas à deviner à votre place pendant l'exécution. Toutes les décisions sont prises avant le départ, pendant le cadrage :

- **Le feu vert.** Vous validez le plan. Le mod l'inscrit au registre des mises en prod (`.orchestre/releases.jsonl`) avec le contrat ci-dessous.
- **Le contrat du plan.** Il fixe les **chemins protégés** : les tests, la CI et le linter. Claude ne les modifie pas pour faire passer une étape (pas de test supprimé ni affaibli, pas de contrôle de CI désactivé, pas de règle de linter assouplie).
- **Aucune question ensuite.** Une fois le feu vert donné, Claude ne demande plus rien.
- **Pause plutôt que question.** En cas de blocage (trois échecs sur une étape, tour interrompu, plan impossible à tenir), le pilote se met en pause et le dit. Il ne pose pas de question ouverte : vous reprenez avec **▶ Reprendre** quand vous avez décidé.

Plus le cadrage est précis, plus l'exécution peut durer sans vous.

## Le bac à sable exigé

Le mod ne peut pas changer les réglages de Claude Code, et il ne le fait pas. L'autonomie pleine suppose donc que **vous** réglez Claude Code ainsi :

1. **Bac à sable activé** : les commandes Bash s'exécutent dans le bac à sable du système (commande `/sandbox`, ou la clé `sandbox.enabled` des réglages).
2. **Contournement hors du bac interdit** : le modèle ne doit pas pouvoir relancer une commande hors du bac à sable (réglage `allowUnsandboxedCommands` à `false`).

L'option du mod `requireSandboxForAuto` (`false` par défaut) permet d'exiger ce bac à sable pour l'autonomie pleine : une fois à `true`, le bouton Auto, l'héritage par les sous-sessions et le pilote autonome sont refusés tant que le bac à sable n'est pas actif. Elle ne modifie aucun réglage de Claude Code. Sans cette option, l'autonomie fonctionne sans cette protection.

Le bac à sable est le vrai garde-fou : il limite ce que les commandes peuvent écrire et joindre, même si la garde du mod est contournée.

## Plafond de dépense : `budgetUsd`

L'option `budgetUsd` (en dollars, `0` par défaut, donc **désactivée**) fixe un plafond de dépense estimée pour l'exécution :

- à **80 %** du plafond, une alerte vous prévient ;
- à **100 %**, le pilote se met en pause.

C'est une estimation faite à partir de l'usage observé par le mod, pas la facture. Pour rester sous un plafond ferme, surveillez aussi votre console de facturation.

## Par famille de modèle : `/registre`

La commande `/registre` vérifie la chaîne du registre, puis affiche le nombre d'entrées, la dernière mise en prod et la répartition des notes. Elle comporte aussi une section **Par famille de modèle** : la répartition de vos notes (Conforme, À reprendre, Rejeté, Je ne sais pas) selon la famille du modèle qui a travaillé (Opus, Sonnet, Haiku). Elle vous aide à voir quelle famille donne des mises en prod conformes pour quel type de tâche, et à choisir le modèle en conséquence. Il n'y a pas de juge IA : seules vos notes comptent.

## Consigne sur l'effort et la délégation

Le mod ajoute deux rappels à la consigne de la session principale :

- **Déléguer seulement ce qui s'y prête.** Chaque agent supplémentaire consomme des tokens : on ne délègue que si le travail a des morceaux indépendants.
- **Effort constant.** Le niveau `low` convient aux sous-agents et aux tâches simples. Changer l'effort en cours de conversation invalide le cache du prompt : gardez le même niveau pendant toute la session. À noter : `medium` est le niveau par défaut d'Opus 5.5 et de Haiku 5.5.

## Limites connues

- **La garde à motifs est contournable.** Elle lit du texte : une commande cachée dans un script passe. Elle évite les erreurs courantes, pas une intention malveillante. Le bac à sable est le vrai garde-fou.
- **La chaîne de hachage n'est pas une signature.** Elle détecte une ligne modifiée ou retirée au milieu du registre, pas une réécriture complète avec des hachages recalculés, ni le retrait des dernières lignes. L'historique git du projet sert d'ancre.
- **L'effort n'est pas réglable par le mod.** Le hook `agent.spawn` ne fixe que le modèle d'un sous-agent, pas son effort. Le niveau d'effort se règle dans Claude Code (commande `/effort`, option `--effort` ou réglages), et le mod ne peut que le rappeler dans sa consigne.
- **Le plafond `budgetUsd` est une estimation,** et non une coupure garantie au centime.

Voir aussi : [README](../README.fr.md), section « Sécurité et limites ».
