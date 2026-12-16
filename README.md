# Namaz Vakti — interface web (Vercel)

Flask sur Vercel, Postgres (Neon), MP3 dans Vercel Blob, horaires Diyanet récupérés par un cron.
Les Raspberry Pi (dépôt `namaz-vakti`) viennent chercher leur manifeste ici. Le serveur ne contacte jamais les Pis.

## Rôles

- **Admin** : gère les comptes et choisit qui a accès à quels Pis. Gère aussi les appareils (déclaration, jeton, ville, alertes, playlists), la bibliothèque MP3, les villes, la version de l'agent et le journal.
- **Utilisateur** : voit uniquement les Pis qui lui sont attribués. Il peut activer ou désactiver les MP3 de chacun, forcer un MP3 au prochain ezan, jouer un MP3 sur le Pi, et redémarrer le script ou le Pi.

Les droits sont vérifiés côté serveur à chaque action. Un compte désactivé perd immédiatement ses sessions. Le dernier admin ne peut être ni désactivé ni rétrogradé. Après 5 échecs de connexion, le compte est bloqué 15 minutes. Toutes les actions sont tracées dans le journal.

## Déploiement

1. Sur Vercel, crée un projet depuis ce dépôt (framework détecté : Flask, point d'entrée `app.py`).
2. Dans **Storage**, ajoute :
   - **Neon Postgres**, qui crée `DATABASE_URL` (préférer l'URL *pooled*) ;
   - **Blob**, qui crée `BLOB_READ_WRITE_TOKEN`.
3. Dans **Settings → Environment Variables**, ajoute :
   | Variable | Valeur |
   |---|---|
   | `SECRET_KEY` | chaîne aléatoire longue (`python -c "import secrets;print(secrets.token_urlsafe(48))"`) |
   | `CRON_SECRET` | chaîne aléatoire, que Vercel envoie au cron |
   | `DIYANET_EMAIL`, `DIYANET_PASSWORD` | identifiants awqatsalah (ceux de `config/diyanet.ini` sur OVH) |
   | `POLL_INTERVAL` | optionnel, intervalle d'interrogation des Pis en secondes (défaut 60) |
4. En local, avec la `DATABASE_URL` de Neon :
   ```bash
   pip install -r requirements.txt
   export DATABASE_URL='postgresql://...'
   python manage.py init-db          # ensuite, les nouvelles colonnes sont ajoutées automatiquement
   python manage.py create-admin ton-identifiant
   python manage.py add-city chateaudun <id_diyanet>   # ids de config/cities.ini sur OVH
   python manage.py refresh-times
   ```
5. Connecte-toi, ajoute les MP3 (page **MP3**) et déclare les Pis (page **Appareils**).

Les horaires sont récupérés par le **schedule Vercel** `prayer-times` (`vercel.json`, section `schedules`), tous les jours à 02:17 heure de Paris. Sur le plan Hobby, Vercel ajoute toujours jusqu'à 15 min d'écart (jitter). Chaque Pi reçoit environ une semaine d'avance, ce décalage n'a donc pas d'importance. Le schedule appelle `GET /api/cron/prayer-times`, protégé par `CRON_SECRET` : cette variable est **obligatoire**, sinon chaque exécution est refusée (401). Suivi et exécution manuelle : Vercel → projet → **Schedules** (« Run Schedule »), ou `vercel schedules invoke prayer-times`.

## Mise à jour des Pis depuis GitHub

Sur la page **Agent Pi**, le bouton **Publier cette version sur les Pis** récupère le `pi/namaz-vakti.py` du dernier commit de `main` sur `isko7/namaz-vakti`. Il lit sa version (`AGENT_VERSION`), vérifie que le script compile et calcule son SHA-256. Les Pis le téléchargent ensuite directement depuis GitHub, à l'URL de ce commit précis. Un push ultérieur sur `main` ne déploie donc rien tant que tu n'as pas recliqué.

Pour livrer une nouvelle version, augmente `AGENT_VERSION` dans le script, fusionne dans `main`, puis publie depuis la page. Variables optionnelles : `AGENT_REPO`, `AGENT_BRANCH`, `AGENT_PATH`, et `GITHUB_TOKEN` (seulement si le dépôt devient privé, à condition que les Pis puissent aussi télécharger le fichier).

## Upload des MP3

Le navigateur envoie le fichier directement à Vercel Blob, sans passer par la limite de 4,5 Mo des fonctions. Flask délivre seulement un jeton limité au chemin, à la taille (50 Mo) et au type audio. Le navigateur calcule le SHA-256 et Flask l'enregistre. Le Pi le vérifie après téléchargement. Un fichier envoyé avec le même nom dans la même catégorie remplace l'ancien.

Les blobs sont publics, avec un suffixe aléatoire dans l'URL : les Pis les téléchargent sans jeton Blob.

## API des Pis

`POST /api/device/sync`, en-tête `Authorization: Bearer <jeton du Pi>`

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
    "files": [{ "id": 1, "category": "ezan", "name": "x.mp3", "sha256": "…", "size": 123, "url": "https://…blob.vercel-storage.com/…" }],
    "playlists": { "sabah": [1], "aksam": [], "ezan": [], "bird": [], "alert10": [], "alert45": [] },
    "commands": [{ "id": "<uuid>", "type": "reboot|restart|play_next|play_now", "payload": {}, "created_at": "…" }],
    "agent": { "version": "2.0.1", "url": "…", "sha256": "…" }, "poll_interval": 60, … } }
```

Une commande non exécutée expire au bout de 24 h. Un MP3 forcé remplace le MP3 forcé précédent.

## Développement local

Sans `BLOB_READ_WRITE_TOKEN`, les fichiers sont stockés dans `.local-blob/` et servis par Flask.

```bash
export DATABASE_URL='postgresql://postgres@localhost:5432/namaz' SECRET_KEY=dev
python manage.py init-db && python manage.py create-admin admin
flask --app app run
```
