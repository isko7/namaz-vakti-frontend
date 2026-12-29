-- Namaz Vakti - schéma Postgres (Neon).
-- Idempotent : peut être relancé sans casser l'existant (python manage.py init-db).
-- db.init_schema applique les instructions une par une : pas de point-virgule dans un texte, ni de bloc « $$ ».

CREATE TABLE IF NOT EXISTS users (
    id                    SERIAL PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    active                BOOLEAN NOT NULL DEFAULT TRUE,
    must_change_password  BOOLEAN NOT NULL DEFAULT TRUE,
    -- Incrémenté à chaque désactivation / reset : invalide toutes les sessions en cours.
    session_version       INTEGER NOT NULL DEFAULT 1,
    failed_logins         INTEGER NOT NULL DEFAULT 0,
    locked_until          TIMESTAMPTZ,
    last_login_at         TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cities (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,          -- ex. "chateaudun"
    diyanet_id  INTEGER NOT NULL,              -- id ville de l'API awqatsalah
    last_fetch_at     TIMESTAMPTZ,
    last_fetch_status TEXT
);

CREATE TABLE IF NOT EXISTS prayer_times (
    city_id   INTEGER NOT NULL REFERENCES cities(id) ON DELETE CASCADE,
    day       DATE NOT NULL,
    times     JSONB NOT NULL,                  -- {fajr, sunrise, dhuhr, asr, maghrib, isha} en "HH:MM"
    PRIMARY KEY (city_id, day)
);

CREATE TABLE IF NOT EXISTS audio_files (
    id          SERIAL PRIMARY KEY,
    category    TEXT NOT NULL CHECK (category IN ('sabah', 'aksam', 'ezan', 'bird', 'alert10', 'alert45')),
    name        TEXT NOT NULL,                 -- nom du fichier sur le Pi
    url         TEXT NOT NULL,                 -- URL publique (Vercel Blob)
    pathname    TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    size        BIGINT NOT NULL,
    deleted     BOOLEAN NOT NULL DEFAULT FALSE,
    created_by  INTEGER REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS audio_files_cat_name ON audio_files (category, name) WHERE NOT deleted;

CREATE TABLE IF NOT EXISTS devices (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    token_hash  TEXT NOT NULL UNIQUE,          -- sha256 du jeton, le jeton n'est jamais stocké
    city_id     INTEGER REFERENCES cities(id),
    -- {"alert10": bool, "alert45": bool, "playlists": {"sabah": [ids] | null, ...}}
    settings    JSONB NOT NULL DEFAULT '{"alert10": true, "alert45": true, "playlists": {}}',
    revoked     BOOLEAN NOT NULL DEFAULT FALSE,
    last_seen_at TIMESTAMPTZ,
    last_report  JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_devices (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS commands (
    id          UUID PRIMARY KEY,
    device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN ('reboot', 'restart', 'play_next', 'play_now')),
    payload     JSONB NOT NULL DEFAULT '{}',
    created_by  INTEGER REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'cancelled', 'expired')),
    acked_at    TIMESTAMPTZ,
    result      TEXT
);
CREATE INDEX IF NOT EXISTS commands_pending ON commands (device_id) WHERE status = 'pending';

-- Une seule ligne : la version de l'agent Pi à déployer (mise à jour à distance).
CREATE TABLE IF NOT EXISTS agent_release (
    id          INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    version     TEXT NOT NULL,
    url         TEXT NOT NULL,
    sha256      TEXT NOT NULL,
    created_by  INTEGER REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
    id         BIGSERIAL PRIMARY KEY,
    at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username   TEXT,
    action     TEXT NOT NULL,
    device_id  INTEGER REFERENCES devices(id) ON DELETE SET NULL,
    details    JSONB
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC);

-- v2 : historique des logs du Pi (les 1000 dernières lignes), alimenté par incréments.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS log_lines JSONB NOT NULL DEFAULT '[]';

-- v3 : dernière réponse brute de Diyanet par ville (affichée repliée dans la page Villes).
ALTER TABLE cities ADD COLUMN IF NOT EXISTS last_raw JSONB;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS last_raw_at TIMESTAMPTZ;

-- v4 : ezan choisi pour un créneau précis (jour + prière) d'un appareil.
CREATE TABLE IF NOT EXISTS device_schedule (
    device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    day         DATE NOT NULL,
    prayer      TEXT NOT NULL CHECK (prayer IN ('fajr', 'dhuhr', 'asr', 'maghrib', 'isha')),
    audio_id    INTEGER NOT NULL REFERENCES audio_files(id) ON DELETE CASCADE,
    created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (device_id, day, prayer)
);

-- v5 : le « MP3 forcé au prochain ezan » n'existe plus ; les forçages en attente sont annulés.
UPDATE commands SET status = 'cancelled', result = 'fonction supprimée' WHERE type = 'play_next' AND status = 'pending';

-- v6 : nouvelles catégories de MP3 (son d'iftar pendant le Ramazan, salâ des soirs de Kandil).
-- v9 : ezan duası, lue juste après chaque ezan. (Toute nouvelle catégorie s'ajoute dans cette même liste :
-- la contrainte est recréée à chaque application de ce fichier et doit accepter tous les MP3 déjà enregistrés.)
ALTER TABLE audio_files DROP CONSTRAINT IF EXISTS audio_files_category_check;
ALTER TABLE audio_files ADD CONSTRAINT audio_files_category_check
    CHECK (category IN ('sabah', 'aksam', 'ezan', 'dua', 'bird', 'alert10', 'alert45', 'iftar', 'sala'));

-- v7 : coordonnées des villes (calcul de la Kıble : direction, heure du jour, prochaine date).
ALTER TABLE cities ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS lon DOUBLE PRECISION;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS geo_label TEXT;

-- v8 : nom officiel des villes, avec accents et majuscules (« Châteaudun », « Vendôme ») : repris du géocodage
-- quand il correspond au nom saisi, ou corrigé à la main sur la page Villes. Vide : nom saisi, en majuscules.
ALTER TABLE cities ADD COLUMN IF NOT EXISTS display_name TEXT;

-- v10 : empreinte de ce fichier, enregistrée par db.init_schema : il n'est réappliqué que s'il change.
CREATE TABLE IF NOT EXISTS schema_version (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    sha256      TEXT NOT NULL,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v11 : salâ choisie pour un créneau, avec ou sans ezan choisi (audio_id vide : l'ezan reste à tour de rôle).
-- Sans REFERENCES, qui verrouillerait deux tables à la fois (voir db.init_schema) : un MP3 supprimé reste dans audio_files.
ALTER TABLE device_schedule ADD COLUMN IF NOT EXISTS sala_id INTEGER;
ALTER TABLE device_schedule ALTER COLUMN audio_id DROP NOT NULL;
