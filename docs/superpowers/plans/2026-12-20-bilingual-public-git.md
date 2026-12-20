# Documentation bilingue et publication Git propre

## Spécification

- Fournir `README.md` en anglais et `README.fr.md` en français, avec des liens réciproques. Conserver les mêmes informations d’installation, configuration, permissions, confidentialité, compatibilité et licence.
- Préférer deux fichiers à un README doublé : chaque langue reste lisible et le README npm/GitHub principal devient anglais.
- Inclure le README français dans les futures archives et adapter le contrat de distribution, sans republier ni modifier la version npm `0.1.0` déjà immuable.
- Renforcer `.gitignore` pour les fichiers système, secrets locaux et artefacts d’agents/validation. Retirer les deux anciens briefs `.superpowers` du snapshot public, sans effacer les fichiers locaux.
- Publier le snapshot courant vérifié, comprenant les modifications autorisées de cette session et les adaptations TUI préexistantes, sans altérer leur comportement.
- La destination est `https://github.com/tblion/opencode-battery-status`. Conserver son unique commit d’initialisation public comme base du nouveau snapshot : aucun historique local ancien ne doit devenir son ancêtre, aucun push forcé ni envoi de tags.
- Le dépôt local est en SHA1 et le distant en SHA256, incompatibles pour un fetch direct. Utiliser un dépôt ordinaire indépendant SHA256 hors du dossier courant, sans worktree Git ni remplacement du `.git` existant.
- Conserver la branche, l’index et l’historique locaux existants. Le commit public sera créé dans le nouveau dépôt SHA256, avec une attribution d’auteur autorisée et une adresse GitHub no-reply, jamais l’adresse privée de la configuration locale. Les futurs `pull`/`push` ordinaires se feront dans ce nouveau dossier.

## Plan

1. Revue indépendante de ce périmètre et des risques Git avant les éditions.
2. Créer les deux README et leurs liens, mettre à jour `.gitignore`, `package.json` et le test de contenu distribué.
3. Réconcilier le test d’installation native npm en cours et mettre à jour `docs/publication.md` avec les preuves exactes.
4. Vérifier les exemples et liens des deux langues, les exclusions Git et l’absence de données personnelles non autorisées dans le snapshot. Exécuter les tests, les deux typechecks et le contrôle de paquet.
5. Initialiser le dépôt indépendant SHA256, y récupérer uniquement `main`, vérifier le parent public, puis copier la liste explicite des fichiers publics inspectés (jamais `.git` ni les artefacts). Vérifier l’arbre et créer un commit normal ayant pour seul parent le commit public existant. Auditer les métadonnées de tous les ancêtres destinés au push, puis pousser explicitement vers `main`, sans force et avec `--no-follow-tags`. Si le distant a avancé, réévaluer avant tout nouveau push.
6. Vérifier que le SHA distant, les fichiers bilingues et les exclusions correspondent au snapshot approuvé. Ne pas publier de nouvelle version npm.

## Validations

- Le contrat d’archive inclut les deux README, tous les exports et aucune donnée locale.
- Les fichiers `.env`, `.npmrc`, `.DS_Store`, journaux npm, `.superpowers/` et profils de validation ne sont pas ajoutés au snapshot.
- Les branches locales préexistantes conservent leurs identifiants de commits.
- Aucun commit de l’ancien historique local ne figure dans les ancêtres du commit poussé.
- Les notices GPL et la confidentialité ne sont pas affaiblies par la traduction. L’affichage Desktop ne devient pas « validé » par la seule publication.
