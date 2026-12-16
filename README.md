# Connections

A multiplayer take on the [NYT Connections](https://www.nytimes.com/games/connections) game. Everyone plays the same daily puzzle at the same time. When you find a group of four, you get a point and those words disappear from everyone else's board.

## Running locally

You'll need [Node.js](https://nodejs.org/) 22.15 or newer.

```sh
npm install
npm start
```

Then open <http://localhost:3000>.

To use a different port:

```sh
PORT=8080 npm start
```

## Playing with friends

The server listens on your whole network, so anyone on the same Wi-Fi can join:

1. Find your computer's local IP address. On macOS: `ipconfig getifaddr en0`
2. Have everyone open `http://<your-ip>:3000` (e.g. `http://192.168.1.20:3000`)

If they can't connect, check your firewall allows incoming connections for Node.

To try it out on your own, open the game in two different browsers, or in one normal and one private window. Tabs in the same browser share a player.

## How it works

- The puzzle is fetched from the NYT (`/svc/connections/v2/<date>.json`) using today's date in **Sydney time**. Each day's puzzle is cached in memory.
- The server checks every guess, so it decides who solved a group first and keeps track of scores and mistakes. Refreshing the page puts you back where you were.
- You get 4 mistakes. Once you're out, the remaining answers are revealed to you while everyone else plays on.
- The game ends when all four groups are found (or everyone is out of mistakes), and then anyone can hit **Play again**.
- All game state is in memory, so restarting the server starts a fresh game.

## Project layout

- `index.js`: Express + Socket.IO server (fetches the puzzle, checks guesses, keeps scores)
- `views/index.html`: the game page (EJS template with the client-side code)
