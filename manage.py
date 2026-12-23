"""Administration en ligne de commande (à lancer en local avec DATABASE_URL pointant sur Neon).

    python manage.py init-db                  crée / met à jour les tables
    python manage.py create-admin <identifiant>   crée le premier administrateur
    python manage.py add-city <nom> <id_diyanet>
    python manage.py refresh-times            récupère les horaires Diyanet maintenant
"""
import getpass
import sys

from app import app
from namaz import auth, db, diyanet


def main(argv):
    if not argv:
        print(__doc__)
        return 1
    cmd, args = argv[0], argv[1:]
    with app.app_context():
        if cmd == "init-db":
            db.init_schema(db.get_db(), force=True)
            print("Schéma à jour.")
        elif cmd == "create-admin" and len(args) == 1:
            password = getpass.getpass("Mot de passe : ")
            if auth.password_problem(password):
                print(auth.password_problem(password))
                return 1
            if password != getpass.getpass("Confirmation : "):
                print("Les mots de passe ne correspondent pas.")
                return 1
            db.execute(
                """INSERT INTO users (username, password_hash, role, must_change_password)
                   VALUES (%s, %s, 'admin', FALSE)""",
                (args[0].lower(), auth.hash_password(password)),
            )
            db.audit("admin_created_cli", user={"id": None, "username": "cli"}, details={"username": args[0].lower()})
            print(f"Administrateur {args[0].lower()} créé.")
        elif cmd == "add-city" and len(args) == 2:
            db.execute("INSERT INTO cities (name, diyanet_id) VALUES (%s, %s)", (args[0].lower(), int(args[1])))
            print("Ville ajoutée.")
        elif cmd == "refresh-times":
            for city, status in diyanet.refresh_all().items():
                print(f"{city}: {status}")
        else:
            print(__doc__)
            return 1
        db.close_db()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
