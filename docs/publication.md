# Publication npm

## État

Le paquet [`opencode-battery-guard@0.1.0`](https://www.npmjs.com/package/opencode-battery-guard/v/0.1.0) est publié sur le registre npm public sous `GPL-3.0-only`. Le tag `latest` pointe vers `0.1.0`. L’archive téléchargée publiquement est identique octet pour octet à celle validée avant publication. Aucun historique Git n’a été exposé et aucune approbation Desktop n’a été effectuée.

La première tentative d’envoi automatisée avait été refusée avec `E403`, car npm exigeait la 2FA. Après intervention de l’utilisateur, le registre n’a d’abord présenté que le placeholder `0.0.0-stage`, puis la version réelle `0.1.0`. Une tentative supplémentaire pendant cette transition a été refusée parce que `0.1.0` était déjà publiée; aucune version n’a été écrasée.

## Archive vérifiée

- Fichier local ignoré par Git : `.battery-guard-validation/public-npm/opencode-battery-guard-0.1.0.tgz`.
- SHA-256 : `6dbea197002813e9997dee9bc838eb848b5d823cda1b88d546bf827c274a46e8`.
- 18 fichiers, comprenant les quatre exports, les sources TypeScript d’exécution, le manifeste Desktop, le README, la licence complète et le rapport historique anonymisé.
- Le contenu extrait a été comparé aux fichiers de travail et à l’installation propre. Aucun chemin de profil local ni secret reconnaissable n’a été détecté dans ces fichiers; cette inspection ciblée n’est pas une garantie exhaustive.
- Le rapport présent dans l’archive, `docs/validation.md`, décrit les essais historiques. Ce document de publication reste hors archive pour ne pas modifier après coup l’artefact vérifié.

Toute modification d’un fichier distribué impose une nouvelle archive, une nouvelle empreinte et une nouvelle validation. Si l’archive locale a disparu, la reconstruire et la revérifier; ne pas se fier à cette empreinte pour une autre archive.

Les modifications Git ultérieures ajoutent un README anglais et un README français : les prochaines archives locales contiennent donc **19 fichiers**. Elles ne sont pas l’archive npm `0.1.0` de 18 fichiers décrite ci-dessus. La version publiée ne sera ni remplacée ni republiée pour cette traduction.

## Essai de l’archive installée

Sur macOS, dans un préfixe et un profil OpenCode neufs hors du dépôt :

- `npm exec --yes --package=node@26.4.0 -- npm install --prefix "$V/prefix" --omit=dev --ignore-scripts --no-audit --no-fund "$V/opencode-battery-guard-0.1.0.tgz"` → 0.
- Les modules de développement `@opentui/core`, `@opentui/solid` et `solid-js` étaient absents du préfixe; le TUI utilise ceux fournis par OpenCode.
- Avec le CLI OpenCode 2.6.6, `opencode debug paths` a confirmé l’isolation des chemins de configuration, données, cache et état. La version d’API ciblée par le paquet reste 2.6.4.
- Sur un serveur de test persistant démarré par `opencode serve --hostname 127.0.0.1 --port "$PORT"`, les appels authentifiés `opencode api --server "$URL" GET /api/plugin` et `opencode api --server "$URL" POST /api/rpc/battery-guard/getStatus --data '{"input":{"sessionID":"battery-guard-install-probe"}}'` ont retourné 0. Le plugin était chargé et le RPC renvoyait les deux sources, dont un relevé serveur disponible.
- `opencode --standalone --log-level debug "$V/project"` a affiché l’indicateur compact client/serveur dans un vrai PTY. L’essai a été arrêté après observation; le processus interactif a nécessité une terminaison forcée, pas une sortie normale démontrée.
- Aucun prompt modèle envoyé, aucune clé réelle fournie, aucune configuration utilisateur existante modifiée. Les tentatives annexes de récupération du catalogue de modèles et de vérification des mises à jour ont été bloquées par le proxy du profil de test.

Le premier essai RPC avec `opencode api --standalone` a renvoyé `rpc.unavailable` : le processus s’arrêtait avant le chargement asynchrone du plugin sur le profil neuf. La vérification finale utilise un serveur persistant et attend la présence effective du plugin. Cela ne nécessite pas de modification du runtime du plugin.

L’affichage après activation Desktop et les sondes Windows/Linux sur matériel restent non vérifiés.

## Installation native par nom vérifiée

Un profil macOS neuf, hors du dépôt, a été configuré avec exactement :

```json
{"plugins": ["opencode-battery-guard"]}
```

Sans installation npm préalable, sans identifiant npm et avec des caches dédiés, OpenCode 2.6.6 a téléchargé et activé le paquet public `0.1.0`. L’API `/api/plugin` indique une source `package`, un état actif et les quatre fonctionnalités serveur, TUI, RPC et GUI. L’appel CLI au RPC `getStatus` a réussi (code 0), et les 18 fichiers du paquet réellement installé sont identiques à ceux du tarball public vérifié.

Le TUI lancé dans un vrai PTY a affiché l’indicateur compact client/serveur. Le harnais a retourné 0, puis a arrêté uniquement ses processus de test; le processus interactif a nécessité une terminaison forcée après observation. Aucun prompt modèle ni approbation Desktop n’a été envoyé.

## Contrôles de livraison

À exécuter depuis les sources avec Node.js 26.4 ou ultérieur :

```sh
npm test -- --run
npm run typecheck
npm run typecheck:gui
npm pack --dry-run --offline --ignore-scripts --json
```

Le cycle ciblé de `tests/package.test.ts` a d’abord montré les deux échecs attendus sur l’interdiction de publication et un chemin de profil personnel, puis 4 tests réussis après correction. La simulation de publication de l’archive exacte ci-dessus a retourné 0 :

```sh
npm publish ./.battery-guard-validation/public-npm/opencode-battery-guard-0.1.0.tgz \
  --dry-run --ignore-scripts --access public --registry https://registry.npmjs.org/
```

## Envoi et contrôle du registre

1. L’accord final a été donné et la connexion npm a été confirmée; le précédent blocage `ENEEDAUTH` a été résolu. Aucun identifiant npm n’est consigné ici.
2. npm exige la 2FA pour publier. Privilégier l’authentification interactive dans le terminal personnel. Aucun mot de passe, code 2FA, code de récupération ou jeton ne doit être transmis dans le chat ni ajouté au dépôt.
3. La commande fournie à l’utilisateur portait sur **l’archive validée**, pas un répertoire repackagé implicitement. Elle est conservée comme trace, pas comme une commande à rejouer : npm interdit de republier `0.1.0`.

   ```sh
   npm publish ./.battery-guard-validation/public-npm/opencode-battery-guard-0.1.0.tgz \
     --ignore-scripts --access public --registry https://registry.npmjs.org/
   ```

4. Le manifeste public confirme la version `0.1.0`, la licence `GPL-3.0-only`, les quatre exports attendus et 18 fichiers. Le tarball public a été comparé à l’archive locale : égalité binaire, SHA-256 ci-dessus, ainsi que correspondance avec les champs `dist.shasum` et `dist.integrity` du registre.

Pour une prochaine publication, choisir une nouvelle version, synchroniser le manifeste Desktop, revalider une nouvelle archive et obtenir l’accord de publication correspondant.

## Publication Git

L’ancien dépôt local SHA1 conserve des métadonnées personnelles et d’anciennes traces locales; ne pas publier son historique. Le dépôt GitHub choisi utilise SHA256, incompatible avec un fetch direct dans ce dépôt SHA1.

La publication Git utilise donc un dépôt indépendant SHA256, sans worktree Git ni remplacement du `.git` historique. Seuls les fichiers publics inspectés y sont copiés. Son unique commit d’initialisation public est conservé comme base; aucun ancien commit local ne devient un ancêtre du snapshot publié. Le push ne doit ni forcer une branche ni envoyer les tags locaux.

L’utilisateur autorise « Thomas Blion » pour l’attribution de l’auteur. Les nouveaux commits utilisent l’adresse GitHub no-reply du compte connecté, jamais l’adresse privée de la configuration locale. Les profils de validation, secrets et artefacts d’agents restent exclus.
