# Instructions du dépôt

- Après toute modification, lancer `npm test -- --run`, `npm run typecheck` et `npm run typecheck:gui` : la CI exécute ces trois contrôles sur macOS, Windows et Linux.
- Pour isoler un test, utiliser Vitest, par exemple `npm test -- --run tests/shared/policy.test.ts`.
- Le runtime exige Node.js 26.4+ pour les dépendances de développement; `npm ci` installe depuis le lockfile.
- Le dépôt GitHub est en SHA256 : conserver `GIT_DEFAULT_HASH: sha256` sur l’étape de checkout CI, sinon Git ne peut pas récupérer les commits.
- Le contenu est destiné à être public : ne jamais y ajouter de données personnelles, chemins de machine/profil, secrets ou identifiants réels. Seule exception autorisée : « Thomas Blion » pour l’attribution de l’auteur. Utiliser des exemples neutres et vérifier les fichiers concernés avant de les publier.
- `src/server/` porte les hooks et le RPC, `src/platform/` les sondes natives, `src/shared/` la configuration et la politique, et `src/tui.tsx` le client TUI.
- Le client Desktop s’exécute dans son sandbox : ses sources d’exécution restent dans `gui/` et son typecheck distinct (`npm run typecheck:gui`) hérite du SDK expérimental via `gui/tsconfig.json`. Le manifeste est `gui/plugin.toml`; ne pas déplacer son code d’exécution hors de `gui/`.
- `npm pack --dry-run` vérifie le contenu distribuable. `package.json` utilise une liste `files` explicite : mettre à jour cette liste si un nouveau fichier doit entrer dans l’archive.
