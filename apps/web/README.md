# Application web

Vue 3, Vue Router et Nuxt UI (plugin Vite, sans Nuxt), thème et composants
partagés fournis par `@shelf/ui`. Connexion persistante, invitations, navigation dans
l’espace personnel, création de dossiers, renommage, déplacement, envois directs
vers S3 (simples ou multipart avec reprise en mémoire) et téléchargement direct S3.

Les dossiers ont une URL `/dossiers/{id}`. Les paramètres `tri` (`name`,
`addedAt`, `size`), `ordre` (`asc`, `desc`) et `filtre` sont restaurés au
rechargement ; `fichier` ouvre les informations d’un fichier. Le filtre porte
uniquement sur les noms du dossier courant, sans recherche récursive. La liste
et le fil d’Ariane proviennent de `/spaces/personal/browse`, les informations
et capacités du fichier de `/elements/{id}/context`. Aucun historique de
navigation n’est nécessaire pour ouvrir un dossier directement.

La sélection reste locale ; changer de dossier, trier, filtrer ou actualiser
l’efface. Une sélection unique permet de consulter un fichier ou d’ouvrir un
dossier ; aucun téléchargement groupé ou ZIP n’est proposé. Chaque clic sur
Télécharger demande une nouvelle URL signée, sans conserver ce lien dans
l’état de l’application. Le navigateur télécharge directement depuis S3,
avec le nom fourni par `Content-Disposition`, sans relais des octets par l’API.
Le stockage doit être joignable depuis le navigateur sur une origine dédiée
(HTTPS en production). En local, utiliser par exemple `127.0.0.1:9000` pour
MinIO et `localhost:3000` pour le web : les cookies ne sont pas isolés par port.

Les commandes d’organisation utilisent les capacités serveur et les routes
existantes de création, renommage et déplacement. Sélectionner un élément
pour le renommer ; sélectionner un ou plusieurs éléments pour « Déplacer vers… ».
Le sélecteur permet de parcourir les dossiers personnels, de remonter au parent
ou à la racine, puis de confirmer la destination. Glisser une ligne ou une
sélection sur un dossier de la liste ouvre le même dialogue prépositionné sur
ce dossier. Les fichiers locaux ne sont pas interprétés comme des éléments
internes ; ce geste ne réordonne jamais les lignes.

Les listes source et destination sont relues après les écritures. Les noms
invalides et les conflits restent visibles ; aucun déplacement ne remplace
ni ne renomme automatiquement un élément. Le bilan conserve un résultat par
élément et la relance explicite concerne uniquement les refus confirmés, jamais
les réussites. Après une réponse perdue ou une erreur serveur au résultat incertain,
l’interface signale « Résultat inconnu », sans offrir de rejeu : vérifier les deux
emplacements avant toute nouvelle action. Fermer/recharger ne reprend aucun lot.
Ces états restent locaux aux dialogues et disparaissent avec la session.

Depuis la racine du dépôt :

```sh
docker compose run --rm node pnpm install --frozen-lockfile
docker compose --profile front up web   # https://localhost:3000
docker compose run --rm node pnpm --filter @shelf/web build
docker compose run --rm node pnpm check
docker compose run --rm node pnpm test
```

Lancer d’abord l’API avec PostgreSQL, les migrations et un compte existant
(voir [le backend](../backend/README.md)). Pour que le conteneur web atteigne
l’API sur l’hôte, lancer celle-ci avec `--no-launch-profile --urls http://0.0.0.0:5050`
et `Authentication__ClientOrigin=https://localhost:3000`. Restreindre ce port
au réseau de développement ; en production, seule l’entrée HTTPS est publique.

Le serveur Vite génère un certificat local autosigné : accepter l’avertissement
du navigateur uniquement pour ce serveur de développement (ou utiliser un
certificat local approuvé). Ne pas désactiver `Secure` pour travailler en HTTP.
Le navigateur appelle `/api` sur la **même origine HTTPS** ; Vite retire ce
préfixe et relaie vers l’API, sans modifier `Origin` ni `Set-Cookie`.
`SHELF_API_TARGET` choisit la cible serveur (jamais une variable `VITE_` exposée
au client). Hors Docker, la cible par défaut est `http://localhost:5050`.

Pour un orb disposant déjà de Node et des dépendances, lancer un service
supervisé `pnpm --filter @shelf/web dev --host 0.0.0.0` sur le port 3000,
puis exposer sa cible HTTPS par le mécanisme de portail Amp. Configurer
`Authentication__ClientOrigin` avec l’origine exacte utilisée dans le navigateur :
l’origine du portail pour une validation via le portail, l’origine locale pour
une validation locale. Aucun CORS permissif ni repli Bearer n’est nécessaire.

En production, servir `dist/` avec repli SPA sur `index.html` et relayer
`/api/*` vers l’API en retirant `/api`, sous la même origine HTTPS. Préserver
les en-têtes `Origin`, `Cookie` et `Set-Cookie`, interdire la mise en cache
des réponses API, et configurer `Authentication__ClientOrigin` avec cette
origine exacte. `pnpm preview` n’est pas un serveur de production API.
Voir [le transport des sessions](../../docs/authentication.md#transport-des-sessions-web-et-mobile).

Le store de session Pinia ne conserve que le compte courant et son état. Les listes sont
locales à la page et effacées quand la session est vérifiée, refusée ou quittée.
Le cookie HttpOnly reste entièrement sous le contrôle du navigateur ; aucun
secret n’est écrit dans les stockages JavaScript. La session est revérifiée
au démarrage, au retour sur l’onglet et à l’actualisation de l’espace.

Les administrateurs accèdent à `/administration/invitations` depuis une navigation
distincte de l’espace personnel. Création, liste et révocation utilisent la même
session et les contrôles serveur existants. Le lien secret est affiché seulement
à la création, avec copie et sélection manuelle en secours ; quitter ou recharger
la page le perd. Une nouvelle invitation révoque les anciennes pour cet email.
Aucun email n’est envoyé automatiquement.

Pendant une revérification de la même session, la page Administration est masquée
mais conserve son formulaire et son éventuel lien en mémoire, y compris après
une erreur réseau. Ils sont détruits à la déconnexion, au rejet de session ou
au changement de compte ; le retour d’une vérification ne rejoue aucune écriture.

La page `/accept-invitation` lit `#token=…`, retire immédiatement le fragment de
l’historique et garde le secret uniquement en mémoire locale à la page. Après un
rechargement, rouvrir le lien original. Aucun email n’est demandé ou déduit du
token : le serveur impose celui de l’invitation. La création du compte par
`/auth/web/register` précède la connexion par `/auth/web/login`. Si seule la
connexion échoue, la page confirme le compte créé et propose la connexion,
sans nouveau formulaire d’inscription. Une réponse perdue pendant la création
reste une issue incertaine, jamais un succès supposé ; aucune écriture n’est
réessayée automatiquement. Les formulaires ne quittent pas la mémoire de leur page.
La navigation interne est bloquée pendant l’inscription et sa connexion pour
éviter qu’elles ne continuent après un départ volontaire. Un changement de session
dans un autre onglet empêche également la connexion automatique tardive.

Sur les navigateurs modernes disposant de Web Locks (contexte HTTPS), les
connexions/déconnexions attendent les requêtes API des autres onglets pour qu’une
ancienne réponse ne remplace pas le nouveau cookie. Un marqueur aléatoire dans
localStorage, sans secret ni identité de compte, change sous verrou avant chaque
connexion/déconnexion. Les autres onglets masquent leurs données et revérifient
la session lorsqu’ils reçoivent cet événement. Chaque requête liée au compte
vérifie aussi le marqueur sous verrou : une action de l’ancienne session est
refusée avant envoi, même si l’événement n’est pas encore arrivé, sans être rejouée.
Le stockage local doit être accessible ; sinon les requêtes échouent sans envoi.
Sans Web Locks, la sérialisation entre onglets n’est pas garantie ; les contrôles
serveur restent actifs.

## Envoi de fichiers par lot

Ouvrir la racine ou un dossier personnel, puis « Choisir des fichiers » ou déposer
des fichiers depuis l’ordinateur dans la zone d’envoi. Les dossiers locaux sont
refusés, sans parcours récursif. Le store `useTransfers` possède chaque lot au-delà
de la page : destination capturée, progression et résultats indépendants restent
consultables dans le suivi global. Une erreur ou un conflit ne bloque pas les
autres fichiers. Il ne conserve aucune liste de dossiers. Les octets passent
directement du navigateur au S3 par PUT signé,
avec les en-têtes fournis par l’API et sans cookies API (`withCredentials=false`).
Seules la déclaration et la confirmation utilisent le transport API habituel.

Le chemin affiché provient du fil d’Ariane renvoyé par le serveur, même sur
un lien direct ou après rechargement. Aucun nom de dossier ne figure dans
l’URL de navigation. Une nouvelle session repart de la racine, sans reprendre
la destination de la précédente. Si le sélecteur rend le focus avant de livrer
le fichier, l’envoi attend la vérification de la même session.

Configurer le [CORS MinIO local](../../infra/README.md#origine-du-navigateur-et-envois-directs)
sur la même origine HTTPS exacte que le web. Dans l’orb, `.amp/services.yaml`
fixe `https://localhost:3000` ; adapter cette valeur et redémarrer le service
local si le navigateur utilise une autre origine. L’endpoint S3 signé doit
être accessible au navigateur lui-même, pas seulement à l’API.

Après le PUT, « Finalisation » dure jusqu’à la réponse de confirmation serveur.
Seule une confirmation réussie marque le transfert terminé et actualise sa
destination si elle est affichée. Le fichier confirmé peut être téléchargé
en cliquant sur son nom. Une erreur de confirmation ou une réponse perdue
n’est pas un succès ; vérifier la destination avant un nouvel envoi.

Un conflit de nom, même apparu à la confirmation, propose « Garder les deux »
(présélectionné), « Remplacer » et « Ignorer ». Le nom final vient du serveur ;
remplacer conserve l’ancien contenu dans la corbeille. Le choix peut s’appliquer
aux conflits suivants du même lot, jamais aux autres lots ou aux déplacements
internes. Un dossier de même nom ne peut pas être remplacé. Seul le fichier en
conflit est redéclaré avec le choix explicite ; les fichiers déjà confirmés ne
sont pas rejoués et l’ancien envoi non confirmé expire côté serveur.

Le ticket serveur décide du PUT simple ou des parties à envoyer. Chaque partie
utilise ses numéros, URL et en-têtes, et la dernière ne contient que les octets
restants. Les listes de parties manquantes sont relues jusqu’à épuisement, sans
supposer qu’une seule réponse couvre le fichier. Une URL expirée ou refusée par
S3 est renouvelée une fois sans progrès ; un refus persistant reste une erreur,
sans boucle de réécriture. Une reprise qui redemande une partie déjà envoyée dans
la tentative courante s’arrête également en erreur.

« Réessayer » consulte d’abord la reprise serveur d’un transfert déclaré et ne
renvoie que les parties manquantes ou incorrectes. Les octets affichés concernent
la tentative courante, pas les parties déjà conservées par le serveur. « Arrêter »
interrompt uniquement les requêtes du fichier choisi et permet de reprendre tant
que son fichier reste en mémoire. Il ne révoque pas les URL signées, ne supprime
pas un fichier publié et ne déclenche pas un nettoyage S3 immédiat : le mécanisme
serveur existant nettoie ultérieurement les données temporaires.

Une finalisation interrompue ou dont la réponse a été perdue reste « résultat
inconnu ». Réessayer consulte le serveur ; un upload introuvable ne prouve ni
une publication ni son absence. Aucune nouvelle déclaration automatique ne
remplace ce résultat inconnu. Un refus d’accès arrête la reprise concernée.

Les fichiers et les requêtes restent uniquement en mémoire, hors état sérialisable
Pinia ; les URL signées restent dans la portée du transfert. Aucune file persistante,
reprise après rechargement ou nouvelle tentative automatique d’écriture après
reconnexion n’est promise.

Une vérification de session du même compte ne coupe pas l’envoi. À détection
d’une session refusée ou changée, les requêtes sont interrompues et les données
privées effacées. La déconnexion volontaire demande confirmation si un envoi
est actif. Cela ne revient pas sur une publication serveur déjà confirmée ;
interrompre une confirmation dont la réponse manque laisse son résultat inconnu.

`vp run typecheck` construit l'application avant `vue-tsc` : le plugin Nuxt UI
génère pendant le build les déclarations `components.d.ts` et `auto-imports.d.ts`
(ignorées par Git) dont dépend la vérification des types.
