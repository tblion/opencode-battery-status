# Publication npm publique et installation simple — plan d’implémentation

> **Pour les agents d’exécution :** utiliser le sous-skill `executing-plans` ou `subagent-driven-development` et traiter les étapes dans l’ordre.

**Objectif :** rendre Battery Guard installable depuis `opencode.json` par son nom de paquet, avec une archive npm publique propre et reproductible.

**Approche :** remplacer le mode de distribution par archive privée par un paquet npm public, conserver les quatre exports OpenCode actuels et documenter une configuration concise avec options. Avant toute publication, retirer les traces personnelles non autorisées du dépôt et du tarball, appliquer la licence choisie et valider le paquet dans un profil OpenCode isolé.

**Technologies :** npm, OpenCode 2.6.4 (GUI expérimental 1.22), TypeScript, Vitest, GitHub Actions.

**Spécification :** demande utilisateur dans la conversation du 20 décembre 2026 : rendre le projet public et facilement installable par nom depuis `opencode.json`.

## Contraintes globales

- Conserver les exports `.`, `./rpc`, `./tui` et `./gui-experimental` et le manifeste GUI `gui/plugin.toml`.
- Maintenir les vérifications CI existantes sur macOS, Windows et Linux.
- Ne publier aucun chemin de machine/profil, secret, adresse électronique personnelle ou identifiant local. Seule exception autorisée par l’utilisateur : « Thomas Blion » comme attribution publique de l’auteur.
- Utiliser GPL-3.0-only pour préserver l’attribution et imposer les obligations GPL aux redistributions; cette licence permet néanmoins la revente de copies.
- Ne pas publier sur npm avant une validation finale de l’utilisateur.
- La destination de distribution est npm; aucun hébergeur Git n’a été choisi. Ne pas inventer de remote, rendre public un historique ou effectuer de push.

## Points de revue

- Les quatre exports et tous les fichiers GUI nécessaires doivent être présents dans le tarball npm.
- Les configurations OpenCode avec options doivent rester valides et simples à copier.
- Le paquet public ne doit pas embarquer de données personnelles ou de rapport local non anonymisé.
- Les mentions GPL-3.0-only doivent être cohérentes entre `LICENSE`, `package.json`, README et lockfile.
- L’installation par nom doit être exercée dans un profil OpenCode isolé, sans écraser la configuration réelle.

---

### Tâche 1 : nettoyer les informations propres à l’environnement

**Fichiers :**
- Modifier : `docs/validation.md`
- Modifier : `tests/package.test.ts` si les assertions d’archive évoluent

- [x] Remplacer dans le rapport les chemins personnels, noms de profils temporaires et autres identifiants locaux par des chemins et noms génériques; préserver les faits techniques utiles et les limites de validation.
- [x] Rechercher dans les fichiers suivis les chemins absolus, noms de comptes, secrets et identifiants personnels; vérifier chaque correspondance avant de la conserver.
- [x] Auditer séparément l’historique et ses métadonnées avant toute éventuelle exposition Git. Signaler les données personnelles historiques sans réécriture destructive non autorisée; l’anonymisation des fichiers ne nettoie pas l’historique.
- [x] Ajouter un garde-fou contre les chemins de profils et secrets reconnaissables dans les fichiers distribués; relancer `npm test -- --run tests/package.test.ts`. Ce contrôle ciblé ne remplace pas l’inspection de l’archive finale.

### Tâche 2 : rendre le paquet publiable et expliciter sa licence

**Fichiers :**
- Modifier : `package.json`
- Modifier : `package-lock.json`
- Modifier : `LICENSE`
- Modifier : `tests/package.test.ts`

- [x] Remplacer `private: true` et `license: "UNLICENSED"` par des métadonnées publiables et `GPL-3.0-only`; adapter `LICENSE` au texte intégral de la GPL version 3 et régénérer le lockfile avec Node.js 26.4 / npm.
- [x] Ajouter au README une notice GPL avec « Copyright (C) 2026 Thomas Blion », sans coordonnées personnelles, et expliquer la conservation des mentions et l’autorisation des reventes conformes.
- [x] Modifier le test de paquet qui exige actuellement `private === true`; vérifier les exports, l’absence d’interdiction de publication et la métadonnée `GPL-3.0-only`.
- [x] Vérifier le nom `opencode-battery-guard` dans le registre npm avant publication. Si le nom est indisponible, demander un nom à l’utilisateur au lieu d’en changer sans accord.
- [x] Garder la version npm et celle de `gui/plugin.toml` cohérentes. Vérifier la disponibilité de la version et les droits/authentification npm avant l’envoi, sans consigner d’identifiants ni de secrets.

### Tâche 3 : documenter une installation directe par nom

**Fichiers :**
- Modifier : `README.md`
- Modifier : `tests/package.test.ts` si les fichiers expédiés changent

- [x] Remplacer la procédure d’installation manuelle de `.tgz` par l’ajout de `{ "package": "opencode-battery-guard", "options": { ... } }` à `plugins` dans `opencode.json(c)`.
- [x] Documenter les options par défaut et la procédure de redémarrage/rechargement nécessaire, sans prétendre que le plugin est déjà publié tant que la publication n’a pas eu lieu.
- [x] Garder l’explication des deux côtés client/serveur et l’approbation des capacités Desktop (`process`, `server-rpc`), qui sont des prérequis importants à l’usage.
- [x] Adapter également les sections mise à jour, désinstallation et serveur distant pour supprimer leur dépendance à l’installation manuelle d’archives.
- [x] Vérifier que le README et `npm pack --dry-run` décrivent/contiennent les mêmes fichiers destinés aux utilisateurs.

### Tâche 4 : valider l’installation et la publication

**Fichiers :**
- Vérifier : `.github/workflows/ci.yml`
- Modifier uniquement si nécessaire : `tests/package.test.ts`, `README.md`

- [x] Exécuter `npm test -- --run`, `npm run typecheck`, `npm run typecheck:gui` et `npm pack --dry-run`.
- [x] Après toutes les modifications, produire une archive finale, inspecter son contenu et conserver son empreinte. Installer exactement cette archive dans un préfixe propre, sans accès aux dépendances de développement du dépôt, puis vérifier les exports serveur/TUI dans un profil temporaire avec son chemin local. Adapter les dépendances seulement si l’hôte ne fournit pas celles nécessaires.
- [x] Conserver explicitement les limites de validation Desktop : aucune approbation automatique; l’installation et les contrôles statiques ne valident pas l’affichage après activation.
- [x] Inspecter la liste des fichiers du tarball et rechercher une dernière fois données personnelles et fichiers locaux avant de proposer la commande de publication.
- [x] Toute modification d’un fichier distribué impose une nouvelle archive et une nouvelle validation. Publier exactement l’archive validée, seulement après accord final explicite de l’utilisateur; vérifier ensuite la version publiée et l’installation OpenCode par le nom npm.

## Résultat de la préparation

La publication npm `0.1.0` est confirmée après l’intervention 2FA de l’utilisateur : le registre expose le bon tag `latest`, la licence, les quatre exports et l’archive exacte validée. Les versions npm et Desktop sont cohérentes en `0.1.0`. Le chargement OpenCode par nom nu a été vérifié dans un profil neuf : installation native, RPC et indicateur TUI réussis; voir `docs/publication.md`. Les adaptations documentaires Git postérieures ne modifient pas l’archive npm publiée.
