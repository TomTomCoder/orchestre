# État du projet — <nom du projet>

Copier ce fichier en `docs/etat-projet.md` à la racine du dépôt. Le panneau « État du projet »
du mod orchestre le relit à chaque modification (ou toutes les 10 s).

Résumé en une ou deux lignes : objectif en cours, prochaine échéance.

<!-- Une entrée par fin de tâche, la plus récente en bas. 3 lignes maximum par entrée.
     Format exact de l'en-tête : ## [AAAA-MM-JJ] [agent] [statut]
     Statuts usuels : terminé, partiel, échec. -->

## [2026-11-28] [api-builder] [terminé]
Fait : endpoint /v1/orders et ses tests (12 verts).
Reste : pagination des listes.
Attention : migration 0042 à appliquer avant déploiement.

## [2026-11-28] [ui-sonnet] [partiel]
Fait : écran de commande, états vide et erreur.
Reste : accessibilité clavier du sélecteur de date.
Attention : dépend de la migration 0042.
