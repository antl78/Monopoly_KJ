# 🎲 Monopoly KJ

Un Monopoly entièrement personnalisé pour **les KJ**, ma communauté Discord. Plateau, cartes, monnaie et règles de construction reprennent nos lieux, nos blagues et nos emotes.

Le jeu tourne **dans le navigateur, sans framework ni installation** : un double-clic sur `monopoly-game.html` suffit pour jouer en local. Un petit serveur Node.js permet de jouer **en ligne** à plusieurs, chacun chez soi.

---

## ✨ Ce qui change par rapport au Monopoly classique

| Monopoly classique | Monopoly KJ |
|---|---|
| Maisons → Hôtel | **Alertes** → **Alerteprison** (les deux emotes qu'on utilise sur le serveur pour réagir aux messages drôles) |
| Dollars | **Oufingoufs** |
| Rues de Paris | Lieux et références de la communauté (HLM de Natsume, Crous d'Anok, Rue de la PAZ…) |
| Prison | Gymnase / Ban du serveur |
| Cartes Chance / Caisse de communauté | 27 cartes écrites pour la communauté (17 Chance, 10 Communauté) |

Les règles restent celles du Monopoly classique : loyers doublés sur un groupe complet, hypothèques, prison, etc.

## 🕹️ Fonctionnalités

- **Partie locale** sur un seul écran (jusqu'à 8 joueurs), en double-cliquant sur le fichier HTML.
- **Multijoueur en ligne** avec des salons à code (5 caractères) :
  - le serveur fait autorité : impossible de tricher depuis son navigateur ;
  - reprise de sa place après une coupure ou un rafraîchissement ;
  - sauvegarde chiffrée et signée de la partie, pour survivre à un redémarrage du serveur ;
  - gestion des absents par l'hôte (pause, joueur automatique, place libérée, minuteur).
- **Enchères** quand un joueur refuse d'acheter (optionnel).
- **Échanges** entre joueurs : propriétés, argent, carte « Sortie de prison ».
- **Construction équilibrée** et **pénurie d'alertes** (options).
- **Chat**, **statistiques** en cours de partie et bilan de fin (courbe du patrimoine).
- **Images** pour les cases, les cartes et les pions, et **jingles** sur certaines cases.
- **Éditeurs visuels** pour modifier le plateau et les cartes sans toucher au code.

## 📁 Structure du projet

```
Monopoly_KJ/
├── monopoly-game.html          ← le jeu (local + en ligne)
├── engine.js                   ← moteur de règles partagé (client et serveur)
├── plateau.json                ← les 40 cases du plateau
├── cartes.json                 ← les cartes Chance et Communauté
├── monopoly-editor.html        ← éditeur de plateau (outil local)
├── monopoly-cards-editor.html  ← éditeur de cartes (outil local)
├── images/                     ← alertes, monnaie, images des cases
├── sons/                       ← jingles des cases et des cartes
├── monopoly-server/            ← serveur multijoueur (Node.js + WebSocket)
│   ├── server.js               ← HTTP + WebSocket
│   ├── room.js                 ← salons, présence, minuteurs
│   ├── snapshot.js             ← sauvegardes chiffrées (AES-256-GCM)
│   └── protocol.md             ← description des messages réseau
├── tests/                      ← tests du moteur et du serveur
└── render.yaml                 ← déploiement sur Render
```

### Architecture

Toutes les règles vivent dans **`engine.js`**, un moteur *pur* : pas de DOM, pas de réseau, pas d'animation. On lui donne un état et une action, il rend le nouvel état et la liste des événements à animer.

```js
const r = MonoEngine.apply(state, joueurId, { type: 'roll' });
if (r.ok) { state = r.state; animer(r.events); }
```

- En **local**, le jeu le charge avec une simple balise `<script>`.
- En **ligne**, le serveur le charge avec `require()`. Il valide chaque action des joueurs, puis diffuse le nouvel état à tout le salon.

Le hasard (dés, mélange des paquets) vient d'un générateur à graine stocké dans l'état. Une même graine avec les mêmes actions donne donc la même partie, ce qui facilite les tests et les sauvegardes. Cette graine n'est jamais envoyée aux joueurs.

## 🚀 Démarrage

### Jouer en local

Ouvrez `monopoly-game.html` dans un navigateur. C'est tout.

### Lancer le serveur multijoueur

Il faut **Node.js 20 ou plus récent**. Depuis la racine du repo :

```bash
npm install --prefix monopoly-server
node monopoly-server/server.js
# → http://localhost:3000
```

Le serveur sert aussi le jeu : les joueurs ouvrent simplement son adresse dans leur navigateur. Pour tester à plusieurs sur un seul PC, ouvrez un onglet par joueur.

| Variable d'environnement | Rôle |
|---|---|
| `PORT` | Port d'écoute (3000 par défaut). |
| `SNAPSHOT_SECRET` | Clé qui chiffre et signe les sauvegardes. **Obligatoire en ligne.** |
| `GAME_ROOT` | Dossier du jeu (par défaut, la racine du repo). |

### Déployer sur Render

Le fichier `render.yaml` décrit le service : *New → Blueprint* sur Render le crée déjà configuré, avec un `SNAPSHOT_SECRET` généré automatiquement. Tous les détails (réglages manuels, veille de l'offre gratuite) sont dans [`monopoly-server/README.md`](monopoly-server/README.md).

## ✏️ Personnaliser le plateau et les cartes

1. Ouvrez `monopoly-editor.html` (plateau) ou `monopoly-cards-editor.html` (cartes).
2. Cliquez sur **Importer JSON** et choisissez `plateau.json` ou `cartes.json`.
3. Modifiez les noms, prix, couleurs, images, textes ou effets.
4. Exportez le JSON et remplacez le fichier dans le repo.

En ligne, l'hôte d'un salon peut aussi importer un plateau ou des cartes personnalisés juste pour une partie.

Les éditeurs sont des outils locaux : le serveur ne les sert pas.

## 🧪 Tests

```bash
node --test "tests/*.test.js"                   # moteur, parties simulées, serveur
FUZZ_GAMES=1500 node --test "tests/*.test.js"   # passe longue (≈ 8 min)
```

Les tests couvrent les règles (loyers, passage par Départ, prison, cartes…), des milliers de parties aléatoires avec vérification d'invariants, et le serveur.

## 🛠️ Stack

- **Front** : HTML, CSS et JavaScript vanilla, sans framework ni étape de build
- **Back** : Node.js et [`ws`](https://github.com/websockets/ws) (seule dépendance)
- **Hébergement** : Render
- **Tests** : `node:test`

---

*Projet communautaire et non commercial. Monopoly est une marque déposée de Hasbro ; ce projet n'y est pas affilié.*
