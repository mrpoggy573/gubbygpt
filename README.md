# GubbyGPT

A pretend AI chat for pranking friends. Every "AI" reply is typed by you, live.

## How it works

- **Friends** open the link and chat with "GubbyGPT". After they send a message they see "GubbyGPT is thinking" until you reply. Your reply types itself out like an AI.
- **You** open the same link and, on the loading screen, type the secret code word (capital letters matter). There's no box: just type it while the logo is showing. The loading screen waits while you type. This opens the dev dashboard.
- The dashboard lists every chat. A green dot means the person is on the page right now. Orange badges show unread messages, and new messages make a beep and a pop-up.
- Click a chat, type a reply, press Enter. It appears on their screen as GubbyGPT.
- If you refresh the dashboard tab you stay on the dashboard. Close the tab to leave it.

Each friend's chat is saved, so refreshing the page keeps it.

## Chats and groups

- In **Settings** (bottom left) friends can change their name.
- **+ New chat** opens a menu: give the chat a name and pick **Solo** (just them and GubbyGPT) or **Group**. For a group, tick the people to add (anyone who has visited the site; online people first).
- In a group, **Add people** adds more people, and **Group settings** renames the group or leaves it.
- GubbyGPT is in every chat. Groups show on your dashboard with a "Group" tag, and you reply the same way.

## Saving

Chats are saved on the server in `chats.json`. On Render's free plan this file is wiped every time the site restarts, sleeps for a long time, or gets a new deploy, so old chats will disappear now and then.

## Play on your computer

1. Install Node.js (version 18 or newer).
2. In this folder, run `npm install` once, then `npm start`.
3. Open http://localhost:3000 in two tabs: one as a friend, one as you (type the code).

## Put it on Render

1. Put this folder in a GitHub repository (the `node_modules` folder and `chats.json` are not needed).
2. On render.com, click **New** > **Web Service** and pick the repository.
3. Settings: Runtime Node, build command `npm install`, start command `npm start`, plan **Free**.

Note: free Render services fall asleep after about 15 minutes with no visitors. The first visit after that takes up to a minute to load.

## Changing the code word

Put the SHA-256 hash of the new word in `SECRET_HASH` (and its length in `SECRET_LEN`) near the top of the script in `index.html`, and in `OP_HASH` in `server.js`.
