# Battery Guard pour OpenCode

[English](README.md) | **Français**

Battery Guard affiche le niveau, la source d’alimentation et l’état de charge de la machine cliente et du serveur OpenCode. Il transmet ces états au contexte de l’agent et peut demander une confirmation avant certains builds. Les sondes sont périodiques, pas instantanées : par défaut, elles tournent toutes les 60 secondes.

## Prérequis et compatibilité

- **OpenCode 2.6.4** est la version cible pour le serveur, le terminal (TUI) et Desktop. Desktop doit prendre en charge le contrat GUI **expérimental `1.22`** ; les autres versions et le navigateur ne sont pas validés.
- OpenCode installe le paquet depuis **npm** lorsque son nom figure dans la configuration; aucune installation manuelle par `npm install` n’est nécessaire. Pour vérifier ou modifier les sources, utiliser **Node.js 26.4 ou ultérieur** et npm. Les dépendances de développement OpenTUI/Solid sont épinglées ; OpenTUI `0.9.18` déclare Node ≥ 26.4 ou Bun ≥ 1.3.14. La matrice CI utilise Node 26.4 ; OpenCode fournit son propre environnement d’exécution.
- Le paquet expose `.` (serveur), `./rpc` (contrat typé), `./tui` (terminal) et `./gui-experimental` (manifeste `gui/plugin.toml`). Le code GUI chargé à l’exécution, dont `gui/client.ts`, reste dans `gui/` : le sandbox Desktop n’importe pas de modules d’exécution en dehors de ce dossier.

| Système visé | Serveur et TUI | Client Desktop |
|---|---|---|
| macOS | `/usr/bin/pmset -g batt` | `pmset`, via le service `Process` |
| Windows | PowerShell et `GetSystemPowerStatus` | PowerShell et `GetSystemPowerStatus`, via `Process` |
| Linux | sysfs (`/sys/class/power_supply`) puis UPower selon les données disponibles | sysfs uniquement, via `Process` ; pas de repli UPower |

Une machine sans batterie, un conteneur, une VM ou une sonde inaccessible peuvent produire une valeur inconnue ou indisponible. Les tests de la matrice utilisent des données simulées, pas du matériel. L’essai réel porte uniquement sur un Mac : TUI et dialogue initial Desktop en 2.6.4, appels API séparés via un CLI 2.6.6. L’approbation Desktop n’a pas pu être confirmée et l’affichage après activation n’a pas été vérifié. Voir [le compte rendu](docs/validation.md).

## Installer depuis npm

Le paquet [`opencode-battery-guard`](https://www.npmjs.com/package/opencode-battery-guard) est disponible sur npm.

Dans votre `opencode.json(c)` **global** (par défaut `~/.config/opencode/opencode.json(c)`) ou **projet** (`opencode.json(c)` ou `.opencode/opencode.json(c)`), ajoutez le nom au tableau `plugins` existant, sans écraser les autres entrées :

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-battery-guard"]
}
```

Les valeurs par défaut s’appliquent : rafraîchissement toutes les 60 secondes, confirmation sur batterie jusqu’à 100 %, et demande si une mesure nécessaire est inconnue. Pour personnaliser les [options](#options), remplacez l’entrée simple par cet objet :

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-battery-guard",
      "options": {
        "refreshSeconds": 60,
        "thresholdPercent": 100
      }
    }
  ]
}
```

OpenCode recharge les configurations surveillées automatiquement; utilisez `/reload` si nécessaire. L’installation initiale nécessite un accès au registre npm. En TUI, cherchez le statut dans le pied de page de l’accueil ou du prompt. En Desktop, sélectionnez d’abord le serveur local de l’application et ouvrez le projet concerné si l’installation est par projet. Ouvrez **Settings > Extensions > Plugins**, repérez **Battery Guard**, puis vérifiez l’origine et les capacités avant d’approuver. L’affichage est prévu dans la partie droite de la fenêtre.

### Versions, mise à jour et désinstallation

- `"opencode-battery-guard"` conserve la version initialement installée. `opencode plugin check` signale les mises à jour; `opencode plugin update opencode-battery-guard` met à jour une entrée globale gérée par le CLI.
- `"opencode-battery-guard@0.1.0"` fixe une version précise. Pour une configuration projet épinglée, changez explicitement la version dans ce fichier.
- `"opencode-battery-guard@latest"` suit automatiquement les nouvelles versions. Vérifiez la compatibilité OpenCode avant d’adopter une nouvelle version.
- Pour désinstaller, retirez l’entrée de chaque configuration concernée. Pour une entrée globale, `opencode plugin remove opencode-battery-guard` réalise cette opération. Desktop peut redemander l’approbation après une mise à jour; son bouton de désactivation ne coupe que l’interface Desktop, pas les hooks serveur.

### Tester une archive avant publication

Depuis les sources, `npm pack` produit `opencode-battery-guard-0.1.0.tgz`. Installez-la dans un préfixe isolé avec `npm install --prefix ./battery-guard-preview --ignore-scripts --no-audit --no-fund /chemin/opencode-battery-guard-0.1.0.tgz`. Dans un profil OpenCode de test, configurez le **dossier installé**, par exemple `"./battery-guard-preview/node_modules/opencode-battery-guard"`, relativement au fichier de configuration. Ne placez pas ce préfixe dans un dossier de découverte automatique `.opencode/plugins/`.

## Client et serveur, locaux ou distants

- Installez la partie serveur sur **la machine qui exécute OpenCode Server**, dans la configuration qui s’y applique. Les lectures serveur décrivent cette machine, même si le terminal ou Desktop tourne ailleurs.
- Pour un serveur distant, rendez également le paquet disponible côté client : les chemins locaux ne sont pas transférables entre machines. Si le TUI ne peut pas résoudre le paquet annoncé par le serveur, ajoutez `"plugins": ["opencode-battery-guard"]` au `cli.json` local (ou la forme objet avec les options de rafraîchissement souhaitées). En Desktop, configurez et approuvez le plugin côté local avant de sélectionner la connexion distante.
- Le SDK TUI 2.6.4 ne donne pas de preuve que le serveur est sur la même machine : `client` et `server` restent distincts. Si la reconnexion remplace l’objet client de l’hôte sans recharger le plugin, celui-ci ne peut pas le recibler ; rechargez le plugin ou rouvrez le TUI.
- Desktop n’affiche une ligne commune que si l’hôte confirme `ServerInfo.isLocal === true` et que les deux relevés sont disponibles, frais et concordants. Sans session active, ne comptez pas sur un état serveur récupéré via RPC. Une mesure inconnue, périmée ou indisponible ne signifie pas que la machine est sur secteur.

### Autorisations Desktop

Le manifeste demande exactement `process`, pour exécuter les sondes locales, et `server-rpc`, pour appeler `getStatus` et `reportClient` sur le serveur connecté. Si le plugin est refusé ou désactivé **avant** son initialisation, il ne peut pas afficher d’erreur dans son emplacement : vérifiez **Settings > Extensions > Plugins**. Si l’initialisation démarre mais que la capacité ou le RPC manque, le statut peut indiquer `inactive` ou `unsupported` selon le cas.

L’approbation de ces capacités vous appartient. Avant d’activer le plugin, vérifiez l’origine du paquet et lisez aussi la section [Confidentialité](#confidentialité) sur les données transmises au fournisseur du modèle.

## Options

Placez ces champs dans `options`. Les clés inconnues sont refusées côté serveur. Les interfaces utilisent `refreshSeconds` et `staleAfterSeconds` ; les autres règles s’appliquent côté serveur.

| Option | Type / valeurs | Défaut | Effet |
|---|---|---|---|
| `refreshSeconds` | Entier de 1 à 2 147 483 | `60` | Intervalle entre mesures, en secondes. |
| `thresholdPercent` | Nombre fini de 0 à 100 | `100` | Sur batterie, une mesure à ce seuil ou en dessous peut déclencher une demande. Une machine débranchée à 100 % est toujours sur batterie. Le pourcentage seul ne déclenche pas de demande sur secteur. |
| `commandPatterns` | Tableau de chaînes non blanches ; `[]` est permis | Liste ci-dessous | Remplace intégralement la liste de motifs shell. `[]` désactive le filtrage des commandes. |
| `confirmation` | `"either"`, `"client"`, `"server"`, `"both"`, `"off"` | `"either"` | Surveille l’une ou l’autre source, le client seul, le serveur seul, les deux simultanément ou désactive ce contrôle. Avec `"both"`, le seuil doit être atteint sur les deux ; `unknownPolicy` s’applique quand même à chaque source requise. |
| `unknownPolicy` | `"ask"`, `"allow"`, `"deny"` | `"ask"` | Demande, ignore ou refuse sur une source requise inconnue/périmée. `"allow"` n’accorde aucune permission native et n’ignore pas l’autre source. |
| `staleAfterSeconds` | Entier sûr strictement positif | `180` | Durée de fraîcheur du relevé, en secondes. |

Motifs par défaut :

```json
[
  "*npm run build*", "*pnpm run build*", "*pnpm build*", "*yarn build*",
  "*cargo build*", "*cargo check*", "*dotnet build*", "*dotnet publish*",
  "make*", "* make*", "gmake*", "* gmake*"
]
```

Le filtre ne traite que l’action `shell`. `*` correspond à zéro ou plusieurs caractères, `?` à un caractère, sans distinction de casse. OpenCode fournit des **ressources de commande complètes**, parfois les segments d’une ligne composée. Chaque ressource est comparée séparément ; le plugin ne peut pas reconstruire la ligne brute. Ainsi, le motif exact `echo ready && npm run build` ne reconnaît pas les ressources `echo ready` et `npm run build`, mais `*npm run build*` reconnaît le second segment. Les fetchs internes `opencode:` identifiés par leurs métadonnées structurées sont exclus. Un refus natif reste inchangé ; Battery Guard ne transforme jamais une demande ou un refus en autorisation.

## Confidentialité

Battery Guard n’envoie pas de télémétrie et ne diffuse pas les relevés sur le bus d’événements. Le signal `rpc.battery-guard.status` transporte `{}` ; les clients relisent l’état avec `getStatus`. Le client soumet son relevé au serveur de la session active. Il n’y a pas d’ACL par client dans ce plugin : tout client ayant accès au RPC peut demander l’état associé à un `sessionID` ou soumettre un relevé pour cet identifiant. Ne partagez pas l’accès RPC du serveur avec des clients non fiables.

**Le fournisseur du modèle actif reçoit les données incluses dans le contexte agent** : niveau, alimentation, charge et horodatage du client et du serveur. Cela vaut aussi pour un fournisseur hébergé. N’activez pas la partie serveur si cette divulgation ne vous convient pas. `confirmation: "off"` désactive le contrôle des commandes, **pas** cette injection.

## Développer

```sh
npm ci
npm test -- --run
npm run typecheck
npm run typecheck:gui
npm pack --dry-run
```

Le typecheck GUI hérite de la configuration du SDK expérimental. La CI macOS, Windows et Linux lance les tests sans réseau et les deux typechecks, pas les applications réelles.

## Licence et attribution

Copyright (C) 2026 Thomas Blion.

Battery Guard est un logiciel libre sous **GNU GPL version 3 uniquement** (`GPL-3.0-only`). Le texte intégral figure dans [LICENSE](LICENSE); les sources TypeScript d’exécution sont incluses dans le paquet npm.

Vous pouvez utiliser, modifier et redistribuer le plugin sous les conditions de cette licence, y compris vendre des copies conformes. Les redistributions doivent conserver les mentions de copyright, la licence et les avis d’absence de garantie; les versions modifiées redistribuées doivent signaler les modifications et respecter les obligations GPL relatives aux sources.

Ce logiciel est fourni sans garantie, dans les limites prévues par la licence. Les dépendances tierces conservent leurs licences respectives.
