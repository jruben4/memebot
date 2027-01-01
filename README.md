<img src="icon.png" width="128" align="right" alt="">

# Meme bot

Listens to a Discord voice channel, transcribes it on your server, and posts
memes that fit the conversation. It can find existing ones, caption classic templates,
or draw new pictures.

    voice -> Whisper (your server) -> Codex: is this funny? what to search for?
          -> SearXNG image search -> Codex looks at 10 pictures -> best one, or none

**New here?** Follow [Install from scratch](#install-from-scratch). It takes about 20 minutes.

## Install from scratch

### What you need

- A 64-bit Intel or AMD computer (Windows, Mac or Linux) that stays on while you
  play. No graphics card needed. Allow about 3 GB of memory
  (6 GB for the `medium.en` speech model) and 5 GB of disk.
- ChatGPT Plus or higher. The bot uses your plan, not paid API credits.
- A Discord server where you have the **Manage Server** permission.

You don't need to install SearXNG, Whisper, Codex or Python. They're all included.

### Step 1: Install Docker

- **Windows or Mac:** install [Docker Desktop](https://docs.docker.com/get-started/get-docker/) and start it.
- **Linux:** install [Docker Engine](https://docs.docker.com/engine/install/).

Then open a terminal (PowerShell on Windows) and check that this shows version
2.23.1 or newer:

    docker compose version

### Step 2: Create your Discord bot

Each install needs its own bot. Two copies can't share a token.

1. Go to https://discord.com/developers/applications and choose **New Application**.
   Give it a name.
2. Open the **Bot** page, choose **Reset Token**, and copy the token. Treat it like a
   password: anyone who has it controls your bot.
   - Optional: on the same page, turn on **Presence Intent** and save. The bot can then
     see which game people in the call are playing, and picks better memes for it.
     Without it, the bot goes by the voice channel's name.
3. Open the **OAuth2** page and find **URL Generator**.
   - Under **Scopes**, tick `bot` and `applications.commands`.
   - Under **Bot Permissions**, tick **View Channels**, **Send Messages**,
     **Attach Files**, **Add Reactions**, **Read Message History** and **Connect**.
4. Copy the link at the bottom, open it in your browser, and add the bot to your
   server. It will show as offline until step 4.

### Step 3: Download the compose file and add your token

On Linux or Mac:

    mkdir memebot && cd memebot
    curl -fO https://raw.githubusercontent.com/jruben4/memebot/main/compose.yaml
    nano .env

On Windows, in PowerShell:

    mkdir memebot; cd memebot
    curl.exe -fO https://raw.githubusercontent.com/jruben4/memebot/main/compose.yaml
    notepad .env

Put this one line in the `.env` file, with your token after the `=`, and save it.
Don't add quotes or spaces.

    DISCORD_TOKEN=your-token-here

### Step 4: Start it

In the same folder:

    docker compose up -d
    docker compose logs -f memebot

The first start downloads about 500 MB for speech-to-text. Wait for these two lines,
then press Ctrl+C to stop watching the log. The bot keeps running.

    memebot ... signed in to Discord as ...
    Whisper is ready on the CPU

A warning about "unauthenticated requests to the HF Hub" is normal.

### Step 5: Sign in to ChatGPT

1. In ChatGPT, open **Settings > Security** and turn on **device code login**.
2. Run this, open the link it shows, and enter the one-time code:

        docker exec -it memebot codex login --device-auth

3. Check that it worked:

        docker exec memebot codex login status

You only do this once, unless the login expires. It's stored in the `memebot-data`
volume, so treat that like a password.

### Step 6: Try it

1. In Discord, run `/memes channel` and pick where memes should go.
2. Join a voice channel and run `/memes start`.
3. Talk for 20 seconds about something ridiculous, then run `/memes now`.
4. Open http://localhost:8095 on the same computer to see what the bot heard and why it
   picked what it did.

**Tell people it's there.** The bot posts a notice when it starts listening. Recording or
transcription rules vary by place, so make sure everyone in the channel is fine with it.

### If something goes wrong

| Problem | Try this |
|---|---|
| `/memes` doesn't appear in Discord | Press Ctrl+R in Discord. If it's still missing, invite the bot again with both scopes ticked |
| "Could not sign in to Discord" in the log | The token in `.env` is wrong or was reset. Fix it, then run `docker compose up -d` |
| "Codex isn't signed in" | Repeat step 5 |
| The bot says it needs permissions | Give it the permissions from step 2 in that channel's settings |
| It never posts anything | Open the live page and look at **What the bot is doing**, or run `/memes picky 5` |
| It leaves the call, or the log says "ran out of memory" | Use `WHISPER_MODEL=small.en`, or raise the memory limit (`MEMORY_LIMIT` in `.env`, or `--memory` in Extra Parameters on Unraid) |
| `configs` or `content` error when starting | Docker Compose is too old. Update Docker |
| Port 8095 is already in use | Add `LIVE_PAGE_PORT=8096` to `.env`, then run `docker compose up -d` |

## Updating, moving and options

**Update:** in the memebot folder, run `docker compose pull && docker compose up -d`.
On older Windows PowerShell, run the two commands one at a time.

**Open the live page from other devices at home:** add `LIVE_PAGE_ADDRESS=0.0.0.0` to
`.env` and run `docker compose up -d`. The page has no password, so never do this on a
rented or internet-facing server.

**Use a SearXNG you already run:** set `SEARXNG_URL` in `.env`. Its `settings.yml` must
list `json` under `search: formats:`.

**Move to another computer:** the settings, history and logins are in the `memebot-data`
volume. A new computer starts fresh unless you copy that volume. Stop the old bot first
if you reuse its token.

All the options are in [.env.example](.env.example).

## Using an NVIDIA GPU

Optional. A card gives more accurate transcripts, because it can run a much larger speech
model, and it takes that work off the CPU. Memes don't arrive noticeably faster. You need
roughly 4 GB of free video memory for `large-v3-turbo`.

The first start with this on downloads about 600 MB from NVIDIA, plus the new speech model.
If the card can't be used, the bot says why in its log and carries on with the CPU.

**On Unraid**

1. Install the **Nvidia Driver** plugin from Community Applications.
2. In **memebot > Edit**, turn on **Advanced View** and add `--runtime=nvidia` to the start of
   **Extra Parameters**.
3. On the same page, set **Speech-to-text runs on** to `nvidia`, set **Speech model** to
   `large-v3-turbo`, and press **Apply**.

**With Docker Compose**

1. Install the NVIDIA driver and, on Linux, the
   [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
2. Add these lines to `.env`:

        SPEECH_DEVICE=nvidia
        WHISPER_MODEL=large-v3-turbo

3. Next to `compose.yaml`, create `compose.override.yaml` (needs Docker Compose 2.30 or newer):

        services:
          memebot:
            gpus: all

4. Run `docker compose up -d`.

The log should say `Whisper is ready on the NVIDIA GPU`. If you have several cards, set
`NVIDIA_VISIBLE_DEVICES` to one card's ID to choose which is used.

## Installing on Unraid

This gives you a normal Unraid container, with an Edit page and updates on the Docker tab.
You need SearXNG running already. It's in Community Applications, and its `settings.yml`
must list `json` under `search: formats:`.

1. Create your Discord bot, as in [step 2](#step-2-create-your-discord-bot).
2. In the Unraid terminal, download the template:

        curl -fo /boot/config/plugins/dockerMan/templates-user/my-memebot.xml \
          https://raw.githubusercontent.com/jruben4/memebot/main/unraid-template.xml

3. Go to **Docker > Add Container** and choose **memebot** under **Template**.
4. Fill in **Discord bot token** and **SearXNG address**, then press **Apply**.
5. Sign in to ChatGPT, as in [step 5](#step-5-sign-in-to-chatgpt), and
   [try it](#step-6-try-it). The live page is the container's **WebUI**.

**Update** it like any other container: **Check for Updates**, then **apply update**.

Unraid saves the Discord token in the template on your flash drive, and the ChatGPT login is
in the `data` folder, so keep flash and appdata backups private.

## Commands

| Command | What it does |
|---|---|
| `/memes start` | Joins your voice channel and starts finding memes |
| `/memes auto` | Turns automeme on or off for you: the bot joins by itself when you enter a voice channel. See [Automeme](#automeme) |
| `/memes now` | Looks for a meme about the last 2 minutes right away |
| `/memes test` | Makes a meme from text you type, in the current style. No voice call needed (needs Manage Server). Only you see it, and it isn't saved |
| `/memes channel` | Sets where memes go (needs Manage Server) |
| `/memes ignoreme` | Opts you out of transcription, or back in |
| `/memes picky` | Sets how funny a meme must be, from 1 to 10 (needs Manage Server). Starts at 7 |
| `/memes status` | Shows the settings, whether it's in a call, and how the session is going |
| `/memes frequency` | Shows how often it can post, or changes it: the shortest time between memes, from 1 to 60 minutes (needs Manage Server) |
| `/memes style` | Shows where memes come from, or changes it (needs Manage Server). See [Meme styles](#meme-styles) |
| `/memes relearn` | Starts learning your taste from scratch (needs Manage Server) |
| `/memes stop` | Leaves the voice channel |

The bot's status in the member list shows what it's doing: 💤 not listening, 🎧 listening with
roughly how long until it next looks for a meme, or the step it's on, such as 🔎 searching or 🎨 drawing.

**Say it instead:** in a call, **"Memebot, status"**, **"Memebot, now"** and **"Memebot, stop"** do the same as the slash
commands. Any answer goes in the meme channel, where everyone can see it.

React 👍 or 👎 to teach the bot your group's taste. Saying **"good bot"** or **"bad bot"** in the
call does the same for the last meme, if it's less than 15 minutes old. A line under the
meme counts them, so you can see it heard. Each person gets one vote per meme, and a reaction beats a spoken vote. Anyone can press **Remove**
on a meme, which also counts as a 👎.

If the bot crashes during a call, it comes back when it restarts, as long as someone
is still there and it was gone less than 10 minutes. It posts the listening notice
again first. After 3 crashes in an hour it stays out until you run `/memes start`.
Stopping, restarting or updating it yourself doesn't bring it back, unless someone in the
call has automeme on.

## Automeme

`/memes auto` is off for everyone until they turn it on for themselves. Then the bot joins when
they enter a voice channel and leaves once everyone with automeme on has left. The choice is
saved, so it's still on after they leave the server and come back.

- Each time it joins, it posts the listening notice and mentions the others in the call.
- Memes go to the channel set with `/memes channel`, or else where automeme was turned on.
- After `/memes stop`, it stays out until everyone with automeme on has left that channel.
- A session started with `/memes start` runs until everyone leaves, as usual.
- It can be in one voice channel at a time, and it never follows anyone into the AFK channel.

## ChatGPT allowance

The bot checks how much of the account's 5-hour and weekly limits is used. This covers everything
on the account, not just the bot, and checking uses none of it.

- At **50%** of either limit, it posts one warning in the call's meme channel. It won't repeat it until
  that limit resets.
- At **80%**, it says so and leaves the call. `/memes start` starts it again, and that call then ignores
  the limit that was already over 80%. Automeme stays out until the limit resets.
- `/memes status` shows both limits to people with Manage Server. Saying "Memebot, status" shows
  them to everyone in the meme channel.

If Codex can't read the limits, the bot carries on without this.

## Meme styles

`/memes style` sets one of these for the whole server:

| Style | What you get | ChatGPT allowance |
|---|---|---|
| **Find existing memes** (default) | Real memes from image search | The bot looks at up to 10 pictures for each one |
| **Caption classic templates** | A well-known template with a new caption about what just happened | The least: one short text request |
| **Draw new pictures** | A new picture drawn by AI | The most: several times a found meme. Each one can take a few minutes |

Votes teach the bot in every style. Captions and drawings are scored by the AI that wrote
them, so if weak ones get through, raise `/memes picky`.

Templates come from the [memegen](https://github.com/jacebrowning/memegen) project. Each is downloaded
from GitHub the first time it's used and kept in `templates` in the data folder.

## Live page

Open http://localhost:8095, or **WebUI** on Unraid's Docker tab. It shows:

- **Live:** the last 2 minutes of transcript, what the bot is searching for, and
  the session's numbers.
- **History:** every day's sessions with their results, and each posted meme with
  the reason it was picked and its votes. Click a day to open or close it.

Each meme has **Details**, and each session has **Diagnostics** and **Every check**,
including the checks that posted nothing and why. **Download this day's debug
report** gives you all of it in one file with people's names removed.

History is kept for good in `history`, in the same place as the login: one small file per day, plus the
pictures. To delete a day, stop the container and delete its `.json` file. The
pictures are in `history/memes`.

It has no password, so anyone on your home network can open it. Don't forward its
port. It only answers to an IP address or a local name, so it won't work through a
public domain.

## Tuning

Change values in `.env` and run `docker compose up -d`, or on Unraid use
**memebot > Edit**.

- **Not funny enough, or too quiet:** raise or lower `/memes picky`. Each meme's score is
  in the history, so compare scores with votes to find your number
- **Too many or too few memes:** use `/memes frequency`. It overrides `MINUTES_BETWEEN_MEMES`.
  For finer control: `MINUTES_BETWEEN_MEMES`, `CHECK_SECONDS`, `MIN_NEW_WORDS`
- **Memes don't fit the game:** turn on **Presence Intent** in the Discord Developer Portal, under
  **Bot**, and restart. People also need Discord's activity sharing on. **Details** on
  each meme shows the game it saw
- **Memes don't fit:** try `CODEX_MODEL=gpt-6.1-terra` (uses more of your allowance)
- **Learned the wrong taste:** run `/memes relearn`
- **Misheard words:** `WHISPER_MODEL=medium.en`, if your CPU keeps up. Check **Delay after
  someone stops talking** on the live page; if it climbs past a few seconds, go back
- **Clips skipped:** `WHISPER_MODEL=base.en` (faster, less accurate)

## Privacy

Audio stays in memory on your server. The last 2 minutes of text go to OpenAI
through Codex, with speakers shown as "Person 1", "Person 2". Names people say
aloud are still in that text. Drawings are made by OpenAI from a short description the AI
writes, which is told to leave out names and quotes. If Presence Intent is on, the name of the game most people
in the call are playing goes too, but not who is playing it. When finding existing memes, short search
phrases go to the search engines SearXNG uses. Transcripts are erased after 2 minutes and never written to disk.

The bot does save: posted memes, a one-sentence reason for each, vote totals (not
who voted), session results including each person's name and clip count, search phrases, the game,
and other debugging details for every check, opt-outs,
the chosen channel, and which call it's in while it's listening. The reason is written by the AI, which is told not to quote
or name anyone. `/memes ignoreme` also removes that person from saved results.

## Remove it

    docker exec memebot codex logout
    docker compose down --volumes

On Unraid, run the first command, remove the container on the Docker tab, and
delete `/mnt/user/appdata/memebot`.

## Tests

    npm ci && npm test            # needs Python with numpy, and openssl
