# Namaz Vakti — interface web (Vercel)

Flask sur Vercel, Postgres (Neon), MP3 dans Vercel Blob, horaires Diyanet récupérés par un cron.
Les Raspberry Pi (dépôt `namaz-vakti`) viennent chercher leur manifeste ici. Le serveur ne contacte jamais les Raspis.

## Rôles

- **Admin** : gère les comptes et choisit qui a accès à quelles Raspis. Gère aussi les appareils (déclaration, jeton, ville, alertes, playlists), la bibliothèque MP3, les villes, la version de l'agent et le journal.
- **Utilisateur** : voit uniquement les Raspis qui lui sont attribuées. Il peut activer ou désactiver les MP3 et les alertes de chacune, choisir l'ezan d'un créneau dans le calendrier, jouer un MP3 sur la Raspi, et redémarrer le script ou la Raspi.

Les droits sont vérifiés côté serveur à chaque action. « Rester connecté » (coché par défaut à la connexion) garde la session 30 jours depuis la dernière visite, sinon 12 h ; changer de mot de passe déconnecte partout. Un compte désactivé perd immédiatement ses sessions. Le dernier admin ne peut être ni désactivé ni rétrogradé. Après 5 échecs de connexion, le compte est bloqué 15 minutes. Toutes les actions sont tracées dans le journal.

## Déploiement

1. Sur Vercel, crée un projet depuis ce dépôt (framework détecté : Flask, point d'entrée `app.py`).
2. Dans **Storage**, ajoute :
   - **Neon Postgres**, qui crée `DATABASE_URL` (préférer l'URL *pooled*). Choisis la même région que le site : Francfort (`fra1`, réglée par `regions` dans `vercel.json`). Une page fait plusieurs requêtes à la base, donc la distance compte ;
   - **Blob**, qui crée `BLOB_READ_WRITE_TOKEN`.
3. Dans **Settings → Environment Variables**, ajoute :
   | Variable | Valeur |
   |---|---|
   | `SECRET_KEY` | chaîne aléatoire longue (`python -c "import secrets;print(secrets.token_urlsafe(48))"`) |
   | `CRON_SECRET` | chaîne aléatoire, que Vercel envoie au cron |
   | `DIYANET_EMAIL`, `DIYANET_PASSWORD` | identifiants awqatsalah (ceux de `config/diyanet.ini` sur OVH) |
   | `POLL_INTERVAL` | optionnel, intervalle d'interrogation des Raspis en secondes (défaut 60 ; pas moins de 30, voir « Base en veille ») |
4. En local, avec la `DATABASE_URL` de Neon :
   ```bash
   pip install -r requirements.txt
   export DATABASE_URL='postgresql://...'
   python manage.py init-db          # ensuite, les nouvelles colonnes sont ajoutées automatiquement
   python manage.py create-admin ton-identifiant
   python manage.py add-city chateaudun <id_diyanet>   # ids de config/cities.ini sur OVH
   python manage.py refresh-times
   ```
5. Connecte-toi, ajoute les MP3 (page **MP3**) et déclare les Raspis (page **Appareils**).

Les horaires sont récupérés par le **schedule Vercel** `prayer-times` (`vercel.json`, section `schedules`), tous les jours à 02:17 heure de Paris. Sur le plan Hobby, Vercel ajoute toujours jusqu'à 15 min d'écart (jitter). Chaque Raspi reçoit environ une semaine d'avance, ce décalage n'a donc pas d'importance. Le schedule appelle `GET /api/cron/prayer-times`, protégé par `CRON_SECRET` : cette variable est **obligatoire**, sinon chaque exécution est refusée (401). Suivi et exécution manuelle : Vercel → projet → **Schedules** (« Run Schedule »), ou `vercel schedules invoke prayer-times`.

## Calendrier hégirien, jours saints, Kıble

Les villes s'affichent avec leur nom officiel, accents compris (« Châteaudun », « Vendôme ») : il est repris du géocodage quand il correspond au nom saisi, et se corrige à la main sur la page **Villes** (« Nom affiché »).

Chaque récupération Diyanet conserve, en plus des six horaires, la date hégirienne (`hijriDateLong`, `hijriDateShort`), l'heure de la Kıble (`qiblaTime`) et les lever/coucher astronomiques. Seules les valeurs valides sont gardées (heure `HH:MM` différente de `00:00`). La page **Villes** indique pour chaque ville les champs réellement reçus.

Sur la page d'un appareil :
- **Horloge** : date hégirienne et phase de la lune (calculée dans le navigateur, sans image externe).
- **En-tête « ciel »** (pleine largeur sous le bandeau, le bas se fond dans la page) : dégradé selon l'heure (aube, jour, crépuscule, nuit étoilée), arc du soleil entre les horaires avec le soleil ou la lune en direct, heure actuelle et compte à rebours. Le compte à rebours vise le prochain ezan, ou le Güneş (lever du soleil) après l'İmsak ; il est le même toute l'année, Ramazan compris. Son contour fait le tour du bloc entre l'heure précédente et la suivante ; il est blanc, orange à 45 min de l'échéance, rouge à 10 min.
- **Calendrier hégirien** (replié à l'arrivée sur la page, les puces de l'en-tête l'ouvrent) : grille du mois, lune de chaque jour, jours saints de l'année.
- **Puces des jours saints** : Kandil du soir (Regaip, Miraç, Berat, Kadir, Mevlid), Bayram, arife, Ramazan (« Ramazan 2/29 » : jour et nombre de jours, d'après le calendrier hégirien de la page), et le prochain à venir, sous la forme « Miraç Kandili - Lun. 04/01/27 ». Les dates au-delà de la semaine Diyanet sont estimées avec le calendrier hégirien du navigateur, recalé sur Diyanet, et marquées « ≈ » dans le calendrier.
- **La journée** : arc du soleil en temps réel entre les horaires (ciel qui change de couleur, lune la nuit).
- **Kıble** : calculée à partir des coordonnées de la ville (trouvées automatiquement via Open-Meteo, ou saisies sur la page Villes). La boussole montre la direction de La Mecque et le soleil en direct. Elle donne l'heure du jour où le soleil est face à la Kıble (ou dans le dos), sinon la prochaine date : en hiver en France, le soleil ne passe pas dans cette direction, et Diyanet ne donne alors pas d'heure. Sur téléphone, la boussole peut suivre l'orientation de l'appareil. La carte est repliée à l'arrivée ; son titre donne la direction et la prochaine heure de la Kıble.
- **Salâ** (catégorie MP3 `sala`) : trois interrupteurs dans la « Liste des Ezan » de chaque Raspi, désactivés par défaut et ouverts à tout utilisateur de la Raspi, comme les alertes et l'ezan duası.
  - **Jeudi soir** : 30 min avant le Yatsı.
  - **Vendredi** : 1 h avant l'Öğle.
  - **Soirs de Kandil** : 30 min avant le Yatsı (une seule salâ si le Kandil tombe un jeudi).

  L'ezan reste à l'heure, et le calendrier affiche l'heure de la salâ. S'il y a plusieurs MP3, la Raspi en tire un au hasard, sauf si une salâ est choisie pour ce créneau : dans le calendrier, la fenêtre du Yatsı ou de l'Öğle concerné permet de choisir la salâ, l'ezan ou les deux. La Raspi reçoit ce choix par sa liste de salâs, réduite au MP3 choisi quand vient son tour (`next_sala`) ; hors ligne entre deux salâs, elle garde donc le choix précédent. Les délais se règlent dans `SALAS` (`namaz/manifest.py`), sans mise à jour des Raspis. Nécessite l'agent Raspi 2.0.8 : les versions précédentes jouent la salâ à l'heure du Yatsı, juste avant l'ezan, et rien le vendredi.
- Le **son d'iftar** a été retiré : les Raspis ne le jouent plus, et d'éventuels anciens fichiers restent visibles sur la page MP3 pour pouvoir les supprimer.

Règles des jours saints : `namaz/hijri.py` (serveur, Raspi) et `public/static/hero.js` (affichage), identiques.

## Ezan duası et alertes

- **Ezan duası** (catégorie MP3 `dua`) : dua lue juste après chaque ezan, y compris un ezan choisi pour un créneau, mais jamais après les oiseaux ni les alertes. Les MP3 s'ajoutent comme les autres sur la page **MP3** (catégorie « Dua après chaque ezan »). S'il y en a plusieurs, la Raspi en tire un au hasard : il n'y a rien à choisir, et le calendrier ne les affiche pas. Sur la page d'un appareil, la lecture se coupe pour toute la Raspi, ou fichier par fichier. Nécessite l'agent Raspi 2.0.7 (les versions précédentes l'ignorent).
- **Alertes 45 et 10 min** : jouées avant chaque ezan et, depuis l'agent 2.0.7, avant le lever du soleil (oiseaux). Les deux interrupteurs de la page d'un appareil valent pour tous les horaires.

## Langues

Français (par défaut), turc, anglais, espagnol, allemand et arabe (affiché de droite à gauche). Le bouton du bandeau (« FR ») recharge la page dans la langue choisie, gardée un an dans le cookie `lang` de l'appareil. Sur téléphone, il prend la place du réglage clair/sombre, qui passe dans le menu.

Le texte français écrit dans le code sert de clé : pour en ajouter ou en modifier un, écris `t("…")` dans le gabarit, le Python ou le JavaScript, puis ses cinq traductions dans `namaz/translations.py` (`JS_MESSAGES` pour les textes du navigateur, `MESSAGES` pour les autres). Un texte oublié s'affiche en français. Le mode d'emploi complet est en tête de `namaz/i18n.py`, et cette commande signale les traductions manquantes ou incohérentes :

```bash
SECRET_KEY=dev python3 -m namaz.i18n
```

Les noms de fichiers MP3, de villes et d'appareils ne sont pas traduits, ni les logs de la Raspi.

## Appli sur téléphone et ordinateur

Le site s'installe comme une appli : icône sur l'écran d'accueil, ouverture en plein écran, page « Pas de connexion » quand le réseau manque.

- **Android** (Chrome, Edge, Samsung Internet) : bouton « Installer » dans le bandeau ou l'icône 📲 de l'en-tête, sinon menu ⋮ → « Installer l'application ».
- **iPhone, iPad** (Safari) : Partager → « Sur l'écran d'accueil » → « Ajouter ». L'icône 📲 de l'en-tête affiche ce mode d'emploi. Le bandeau vert passe sous la barre d'état, et le contenu évite l'encoche.
- **Ordinateur** (Chrome, Edge) : icône d'installation dans la barre d'adresse, ou icône 📲 de l'en-tête.

Fichiers : manifeste `/manifest.webmanifest` et service worker `/sw.js` (routes Flask dans `app.py`, gabarits `templates/sw.js` et `templates/offline.html`), icônes `public/static/icon-*.png` et `apple-touch-icon.png`.

La page publique `/appli` donne ce mode d'emploi, avec celui de l'appareil en premier : c'est le lien à envoyer à la famille.

Dans l'appli (Android : « NamazVaktiApp » dans l'agent utilisateur ; iPhone : icône de l'écran d'accueil), `base.html` pose `data-app` : l'entrée « Appli » du menu devient « Widgets ». Sur Android, l'appli l'intercepte et ouvre ses réglages.

### Horaires publics

Pour les widgets et l'appli Android, `namaz/times.py` donne les horaires d'une ville sans compte, et rien d'autre (ni appareil, ni utilisateur) :

- `GET /api/times` : les villes, `{"cities": [{"id": 1, "name": "Châteaudun"}]}` ;
- `GET /api/widget.js` : le script du widget iPhone ;
- `GET /api/times/<id>?lang=fr` : d'hier au dernier jour connu, les six horaires (`times`, et `at` en secondes depuis 1970), la date hégirienne et les jours saints.

Ces adresses n'ouvrent pas la base : Vercel garde les réponses 30 min, et la mémoire partagée contient toutes les villes. Cette fiche est refaite à chaque changement d'une ville ou d'un horaire, pendant que la base est ouverte.

### Widget iPhone

`templates/widget.js` est un script pour l'appli gratuite [Scriptable](https://scriptable.app) : widgets petit et moyen, et écran verrouillé. La page « Appli » explique la pose et copie le script. Le compte à rebours, les seuils et les couleurs suivent `public/static/hero.js` : à changer aux deux endroits.

Sa version est calculée sur son contenu. Chaque téléphone la compare une fois par jour et remplace son script si elle a changé. La dernière ligne doit rester `// fin` : elle montre que le fichier est arrivé en entier.

### Ouverture rapide

Le téléphone garde les dernières pages vues (accueil et appareils). L'appli les affiche tout de suite, même sans réseau, puis demande au site si elles sont toujours bonnes (`namaz/pages.py`) :

- **Rien n'a changé** : le site ne renvoie que l'état des Raspis, sans ouvrir la base. En attendant sa réponse, cet état est grisé.
- **Quelque chose a changé** (réglage, nouveau jour, MP3 arrivé sur la Raspi, mise à jour du site…) : la page est remplacée par la nouvelle, avec les mêmes sections ouvertes et la même position. Si tu es en train de t'en servir, le remplacement attend.
- **Pas de réseau, ou site en panne** : la page reste affichée avec un message. Le compte à rebours continue, avec les horaires de la semaine.

Une page n'est gardée que si « Rester connecté » est coché. La connexion et la déconnexion effacent tout. Après un formulaire, la page vient toujours du site.

Pour les développeurs :
- Un bloc qui change sans écriture en base (état d'une Raspi, journal) doit être entouré de `<!--live:ID-->…<!--/live-->`, dans un élément qui porte cet `id`. S'il est affiché dès l'ouverture, ajoute-le aussi à `templates/_live.html`.
- Tout ce que la page montre d'autre doit venir de la base, ou être ajouté à la version de la page (`namaz/pages.py`). Sinon, le téléphone garderait une page périmée.
- Les adresses de `public/static` données par `url_for` contiennent l'empreinte du fichier (`?v=…`) : le navigateur les garde un an (`vercel.json`), et l'adresse change avec le contenu.
- `hero.js` dessine l'en-tête avant le premier affichage. Tout ce qui est long, ou caché dans une section repliée, va dans `today.js`.

## Mise à jour des Raspis depuis GitHub

Sur la page **Agent Raspi**, le bouton **Publier cette version sur les Raspis** récupère le `pi/namaz-vakti.py` du dernier commit de `main` sur `isko7/namaz-vakti`. Il lit sa version (`AGENT_VERSION`), vérifie que le script compile et calcule son SHA-256. Les Raspis le téléchargent ensuite directement depuis GitHub, à l'URL de ce commit précis. Un push ultérieur sur `main` ne déploie donc rien tant que tu n'as pas recliqué.

Pour livrer une nouvelle version, augmente `AGENT_VERSION` dans le script, fusionne dans `main`, puis publie depuis la page. Variables optionnelles : `AGENT_REPO`, `AGENT_BRANCH`, `AGENT_PATH`, et `GITHUB_TOKEN` (seulement si le dépôt devient privé, à condition que les Raspis puissent aussi télécharger le fichier).

## Upload des MP3

Le navigateur envoie le fichier directement à Vercel Blob, sans passer par la limite de 4,5 Mo des fonctions. Flask délivre seulement un jeton limité au chemin, à la taille (50 Mo) et au type audio. Le navigateur calcule le SHA-256 et Flask l'enregistre. La Raspi le vérifie après téléchargement. Un fichier envoyé avec le même nom dans la même catégorie remplace l'ancien.

Les blobs sont publics, avec un suffixe aléatoire dans l'URL : les Raspis les téléchargent sans jeton Blob.

Le bouton ✂ d'un fichier coupe son début, sa fin, ou les deux. La coupe se fait dans le navigateur, sans réencodage, et le résultat remplace le fichier. **Analyser toute la bibliothèque** repère les silences à couper : au début à partir de 0,3 s, à la fin à partir de 3 s. À la fin, 2 s sont gardées après le dernier son, le temps que l'écho s'éteigne et avant que la dua commence.

## API des Raspis

`POST /api/device/sync`, en-tête `Authorization: Bearer <jeton de la Raspi>`

```jsonc
// requête
{ "manifest_hash": "…", "agent_version": "2.0.0",
  "acks": [{ "id": "<uuid>", "status": "done|failed", "result": "…", "at": "…" }],
  "status": { "last_played": {…}, "files_present": [1, 2], "disk_free": 123, "cpu_temp": 48.2, "errors": [], "log_new": ["lignes de log depuis le dernier passage"] } }
// réponse
{ "changed": false, "manifest_hash": "…", "poll_interval": 60 }
{ "changed": true,  "manifest_hash": "…", "manifest": {
    "prayer_times": [{ "date": "2026-12-11", "fajr": "06:45", "sunrise": "08:30", "dhuhr": "12:55", "asr": "14:50", "maghrib": "17:05", "isha": "18:40" }],
    "alerts": { "alert10": true, "alert45": true },
    "after_ezan": { "dua": true },
    "files": [{ "id": 1, "category": "ezan", "name": "x.mp3", "sha256": "…", "size": 123, "url": "https://…blob.vercel-storage.com/…" }],
    "playlists": { "sabah": [1], "aksam": [], "ezan": [], "dua": [], "bird": [], "alert10": [], "alert45": [] },
    "commands": [{ "id": "<uuid>", "type": "reboot|restart|play_now", "payload": {}, "created_at": "…" }],
    "agent": { "version": "2.0.1", "url": "…", "sha256": "…" }, "poll_interval": 60, … } }
```

Une commande non exécutée expire au bout de 24 h.

## Base en veille

L'offre gratuite de Neon donne [100 heures de calcul (CU-h) par mois](https://neon.com/docs/introduction/free-plan). La base s'endort après 5 minutes sans requête ; une fois le quota épuisé, elle est coupée jusqu'au mois suivant. Avec un passage par minute et par Raspi, elle ne dormirait jamais, soit environ 180 CU-h par mois.

Un passage sans nouveauté est donc traité avec la mémoire partagée de Vercel ([Runtime Cache](https://vercel.com/docs/runtime-cache), paquet `vercel-cache`), sans ouvrir la base. Tout est dans `namaz/standby.py` :

- **Nouveautés** : chaque écriture en base change un numéro de version. Au passage suivant, les Raspis repassent par la base et reçoivent la nouveauté, en une minute au plus.
- **Dernier contact et journal** : gardés en mémoire et affichés tout de suite sur le site, puis rangés en base toutes les 3 h (0 h, 3 h, 6 h… UTC), par toutes les Raspis en même temps.
- **Ouverture de l'appli** : tant que rien n'a changé, elle n'ouvre pas la base (voir « Ouverture rapide »).
- **Page laissée ouverte** : son bloc « État » se met à jour sans ouvrir la base. Le rafraîchissement automatique du journal, lui, l'ouvre : il s'arrête au bout de 10 minutes.
- **Mémoire absente, vide ou en panne** : la base répond, rien n'est bloqué.

Avec 3 Raspis, compte environ 6 CU-h par mois, plus les visites du site. Côté Vercel : environ 260 000 lectures et 67 000 écritures en mémoire par mois, pour 1 million et 200 000 gratuites. Il y a donc de la place pour 8 Raspis, ou pour un intervalle de 30 s.

À savoir :
- Une modification faite sans passer par le site (console Neon, `manage.py`, déploiement d'essai) n'arrive sur les Raspis qu'au prochain passage par la base, 3 h après au plus tard. Pour l'envoyer tout de suite, enregistre n'importe quel réglage sur le site.
- Après une pause, une page qui a besoin de la base met environ une seconde de plus à arriver, le temps que la base se réveille. L'accueil et les appareils s'affichent quand même tout de suite (voir « Ouverture rapide »).
- `GET /api/health` répond `{"ok": true, "standby": true}` quand la mémoire fonctionne, sans ouvrir la base. Dans les journaux Vercel, chaque ligne « Base ouverte : … » indique la requête qui a ouvert la base.

## Développement local

Sans `BLOB_READ_WRITE_TOKEN`, les fichiers sont stockés dans `.local-blob/` et servis par Flask.

```bash
export DATABASE_URL='postgresql://postgres@localhost:5432/namaz' SECRET_KEY=dev
python manage.py init-db && python manage.py create-admin admin
flask --app app run
```
