# Idées d'évolutions (mises de côté)

Propositions « ludiques » ou originales, à reprendre plus tard. Rien de tout ça n'est développé.

## Avec les données du JSON Diyanet

Chaque jour du JSON hebdomadaire contient, en plus des six horaires, des champs pas encore utilisés. Les noms exacts sont à vérifier dans « Dernier JSON récupéré » (page Villes) :
`hijriDateLong` / `hijriDateShort` (date hégirienne), `shapeMoonUrl` (image de la phase de lune), `qiblaTime` (heure de la Kıble), `astronomicalSunrise` / `astronomicalSunset`.

> Prérequis commun : conserver ces champs dans `prayer_times` lors de la récupération (`namaz/diyanet.py`, `parse_weekly`), et mettre en cache l'image de la lune plutôt que de dépendre du serveur Diyanet.

1. **Date hégirienne et phase de lune dans l'horloge**. Exemple : « Mercredi 16 décembre · 25 Cemaziyelahir 1448 » avec l'icône de la lune. *Effort : faible.*
2. **Heure de la Kıble**. Chaque jour, le soleil passe dans la direction de La Mecque. Afficher « Aujourd'hui à 13:42, tourne-toi face au soleil : c'est la Kıble », avec une petite boussole animée. *Effort : faible à moyen.*
3. **Mode Ramazan automatique**, déclenché par le mois hégirien :
   - le compte à rebours devient « İftar dans 01:12:45 », puis « Sahur jusqu'à 05:42 » ;
   - affichage de la durée du jeûne du jour ;
   - en option, le Pi joue un son spécial à l'iftar (davul, top atışı).

   *Effort : moyen. Ramazan 2027 commence vers fin février.*
4. **Kandil et Bayram**. Détection des nuits saintes (Regaip, Miraç, Berat, Kadir, Mevlid) et des fêtes à partir des dates hégiriennes :
   - bandeau « Ce soir : Berat Kandili » ;
   - compte à rebours jusqu'au Bayram ;
   - en option, un salâ ou un ezan spécial programmé automatiquement dans le calendrier.

   *Effort : moyen.*
5. **Arc du soleil**. Frise de la journée, de l'İmsak au Yatsı, où un petit soleil avance en temps réel entre les horaires. *Effort : moyen.*

## Autour de l'usage

6. **Mode écran TV / mosquée**. Page plein écran, accessible par un lien secret par appareil : grande horloge, compte à rebours, horaires du jour, date hégirienne, couleurs orange/rouge. À laisser ouverte sur une télé ou une tablette. *Effort : moyen.*
7. **Notifications**. Alerte 10 min avant l'ezan, en notification du navigateur (web push) ou par Telegram. *Effort : moyen.*
8. **Volume intelligent sur le Pi**. Volume plus bas pour l'İmsak la nuit, montée progressive du son (agent Pi). *Effort : faible.*
9. **Statistiques amusantes** :
   - ezan le plus joué, nombre d'ezan joués dans le mois ;
   - temps en ligne de chaque Pi ;
   - longueur du jour qui augmente ou diminue (« +2 min de jour depuis hier »).

   *Effort : moyen. Il faudra garder plus d'historique.*

## Priorité suggérée

Trio pour un effet maximal avec un effort raisonnable :
- **1 + 3** : date hégirienne et mode Ramazan, à préparer avant fin février 2027 ;
- **2** : heure de la Kıble ;
- **6** : mode écran TV.
