# Battery Guard — spécification du plugin

## Intention

Créer un plugin OpenCode qui donne à l’agent une information fraîche sur l’alimentation et le niveau de batterie, afin qu’il adapte les travaux coûteux (en particulier les compilations) et puisse demander confirmation avant les commandes configurées. Le plugin doit être utilisable dans le TUI et dans OpenCode Desktop, avec un serveur local ou distant.

## Objectifs

- Détecter l’alimentation secteur/batterie et le pourcentage sous macOS, Windows et Linux.
- Surveiller séparément le client OpenCode et le serveur OpenCode lorsqu’ils sont sur des machines différentes.
- Montrer le ou les états dans l’interface active et les inclure dans le contexte présenté à l’agent.
- Demander confirmation avant les commandes configurées quand la règle de batterie le requiert.
- Rendre réglables l’intervalle d’actualisation, les seuils, les motifs de commandes et la politique de confirmation.
- Fournir un paquet distribuable et une documentation d’installation, configuration, limites et validation.
- Essayer le plugin localement sur la machine de l’utilisateur, sans publier de paquet public.

## Non-objectifs

- Suspendre ou arrêter automatiquement une compilation déjà lancée.
- Estimer la consommation électrique ou le temps restant.
- Faire de la télémétrie ou transmettre des données à des tiers autres que le fournisseur du modèle actif via le contexte agent explicitement autorisé.
- Publier automatiquement le paquet sur npm ou un autre registre.

## Approches considérées

1. **Plugin TUI seul** : facile à tester localement, mais ne couvre ni Desktop ni les opérations exécutées côté serveur distant.
2. **Plugin serveur seul** : peut influencer l’agent et les outils serveur, mais ne lit pas la batterie du client et ne fournit pas les interfaces TUI/Desktop.
3. **Paquet multi-parties** (retenu) : parties serveur, TUI et Desktop, avec un contrat commun et un échange client-vers-serveur pour agréger l’état local et distant. Cela couvre les usages demandés tout en gardant les responsabilités et permissions séparées.

## Comportement

- En local, l’interface peut fusionner la présentation uniquement si elle sait que le serveur est local. Le serveur et le contexte agent préservent les libellés `client` et `server`, sans inventer de lecture ou déduire la topologie.
- En distant, le client détecte et envoie son état au serveur ; le serveur détecte le sien. L’interface montre les deux états séparément et l’agent reçoit les deux avec leur provenance et leur fraîcheur.
- Une commande configurée demande confirmation si la source d’alimentation retenue par la politique est « batterie » et que le pourcentage est inférieur ou égal au seuil. Le seuil par défaut est 100 %, ce qui demande confirmation dès que la machine concernée est sur batterie, même chargée. L’utilisateur peut régler la politique afin de surveiller seulement le client, seulement le serveur, exiger les deux machines sur batterie, demander si l’une ou l’autre est sur batterie, ou désactiver la confirmation.
- Les motifs glob `*`/`?`, insensibles à la casse, s’appliquent séparément à chaque ressource de commande complète telle qu’OpenCode la transmet. Pour une ligne composée, OpenCode peut la découper : il suffit qu’un segment corresponde, et le plugin ne reconstruit pas la ligne d’origine. Par exemple, avec les ressources `echo ready` et `npm run build`, `*npm run build*` correspond, mais pas `echo ready && npm run build`. Le `fetch` interne `opencode:` n’est pas une exécution shell et ne relève pas de cette politique.
- Les valeurs par défaut sont un rafraîchissement de 60 secondes, un seuil de 100 %, confirmation activée pour l’une ou l’autre machine, état inconnu en mode « demander », et des motifs préconfigurés pour les commandes de compilation courantes (npm/pnpm/yarn build, cargo build/check, dotnet build/publish et make). Tous ces paramètres sont configurables.
- Le statut distingue explicitement la source d’alimentation (`battery`, `ac`, `unknown`) du niveau et de l’état de charge. Une batterie à 100 % mais débranchée est donc quand même considérée comme sur batterie.
- Une batterie absente, une lecture refusée ou un état périmé est signalé comme inconnu ; le plugin ne présente jamais une donnée inconnue comme sûre. La règle applicable à cet état est configurable.
- La lecture est locale à chaque processus concerné. Les lectures qui figurent dans le contexte agent (`context`, `generate` et `compaction`, pas `title`) sont transmises au fournisseur configuré pour le modèle actif, y compris si ce fournisseur est externe. L’utilisateur a explicitement autorisé cet envoi ; il ne constitue pas un consentement à diffuser des mesures sur le bus RPC.
- Le bus RPC ne diffuse qu’un signal de rafraîchissement vide, sans mesure ni identifiant de session. Le client demande explicitement le statut de sa session active au serveur connecté. L’accès RPC au serveur OpenCode est la frontière de confiance : l’API plugin 2.6.4 ne fournit pas d’identité authentifiée de l’appelant ni d’ACL par session. Un client ayant accès à ce RPC peut indiquer n’importe quel `sessionID` pour lire ou soumettre une mesure ; ne pas partager cet accès avec des clients non fiables.
- L’âge d’une mesure client est compté depuis la plus ancienne des heures d’observation et de première réception. Une avance de l’horloge client jusqu’à 60 secondes est tolérée ; au-delà la lecture est inconnue. Une horloge en retard peut faire expirer prématurément la mesure. Un doublon ou une arrivée en retard ne la rajeunit pas.

## Contraintes et choix laissés au builder

- Cibler les interfaces actuelles documentées par OpenCode : serveur plugin, extension TUI et extension Desktop expérimentale. Le TUI utilise son emplacement de statut disponible ; Desktop vise l’emplacement latéral droit.
- Détecter la batterie sans supposer un système d’exploitation ni une commande unique. Choisir au moment de l’implémentation les méthodes OS les plus fiables et les documenter.
- Ne jamais exécuter une commande surveillée avant la décision d’autorisation ; la confirmation doit s’intégrer au mécanisme de permission OpenCode plutôt que d’être une simple notification.
- Limiter les données échangées au statut nécessaire (pourcentage, secteur/batterie, horodatage, source, disponibilité).
- Établir durant la planification les limites de version OpenCode, la forme de distribution (paquet npm installable et archive locale testable), les valeurs par défaut détaillées et les plateformes réellement testables sur la machine disponible.
- L’interface Desktop est expérimentale et peut demander une adaptation lorsque son contrat évolue.

## Acceptation

- Le statut client fonctionne sur la machine locale, s’affiche dans le TUI et dans Desktop, et arrive dans le contexte de l’agent.
- Le statut serveur distant est distinct et apparaît à la fois dans l’interface et dans le contexte agent ; les états ne sont pas confondus avec ceux du client.
- Une commande correspondant à une règle demande confirmation selon la politique configurée ; une commande non correspondante n’est pas bloquée par cette politique.
- Une détection impossible ou un statut périmé suit la règle « inconnu » configurée.
- Le paquet peut être construit/packé localement et ses instructions expliquent l’installation, la configuration, les limites par OS, l’envoi des lectures de contexte au fournisseur du modèle actif ainsi que la frontière de confiance RPC.
- Les tests unitaires couvrent la logique de décision et les adaptateurs simulés ; les vérifications disponibles sur la machine couvrent la détection locale et l’intégration OpenCode. Les autres OS sont documentés comme non vérifiés si aucun hôte de test n’est disponible.
