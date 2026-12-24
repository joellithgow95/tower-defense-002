# Your first change

You'll make the Archer Tower a bit different, play it, and send the change for review. You don't need to know how to code: your coding agent writes the code, and you decide what the game should feel like.

## Words you'll see

- **Terminal:** the text window where you type commands (Terminal on a Mac, PowerShell on Windows).
- **Repository (repo):** the project folder and its history, stored on GitHub.
- **Branch:** your own copy of the work, so nothing you try affects anyone else.
- **Commit:** a saved step with a short note.
- **Push:** send your commits from your computer up to GitHub.
- **Pull request (PR):** "here's my change, please look before it goes in."
- **`main`:** the shared version everyone builds from. Changes reach it only through a PR.
- **Coding agent:** the AI you talk to that edits the code for you.

## One-time setup

1. Make a [GitHub](https://github.com) account and send Joel your username, so he can add you to the repo. Accept the invite email.
2. Install [Git](https://git-scm.com), [Node.js](https://nodejs.org) 22.12 or newer, and the [GitHub CLI](https://cli.github.com).
3. Sign in to GitHub from the terminal. Choose "GitHub.com", "HTTPS", then "Login with a web browser":

   ```sh
   gh auth login
   ```

4. Install a coding agent that reads `AGENTS.md`, for example Claude Code, Codex or Cursor. Any of them works; we use a mix.
5. Get the game and run it:

   ```sh
   git clone https://github.com/joellithgow95/tower-defense-002
   cd tower-defense-002
   npm install
   npm run dev
   ```

   Open the address it prints. If you can play, setup is done.

## Make the change

Start your coding agent in the `tower-defense-002` folder and say something like:

> I'm new to this. Make a branch, then make the Archer Tower shoot a little farther but cost more. Explain each step.

Play it with `npm run dev`. Do you like it? Ask for adjustments until you do. Then:

> Run the checks, commit this, push my branch and open a pull request. Explain what each step does.

## Try a different targeting behavior

In `content/towers.json`, add `"targeting": "strongest"` to the Archer Tower's entry to make it aim at the enemy troop with the most remaining health. The default is `"nearest"`, which picks the closest enemy. Both can only shoot living enemy troops within range; ties go to the first troop in the game's existing troop list. Omit `targeting` to keep the default behavior.

To create another targeting strategy, add its name to `TargetingStrategy` in `src/core/types.ts`, implement the selection in `selectTroopTarget` in `src/core/sim.ts`, and allow the name in `src/core/validate.ts`. Add a case to `tests/combat.test.ts` for who gets hit and how ties work. Keep comparisons in whole-number distance units. The separate `damageTroop` helper applies damage, awards a bounty for a kill and records the death event. The shot event draws the arrow, while the hit is immediate.

A bug report already saves the tower definitions, so a replay uses the targeting choice of that match. A change to how an existing strategy behaves may require a replay version change; discuss that with Joel first.

## Try an art change

The shapes you see are separate from the rules of the game. A **model** is the visible shape of a tower, troop or spirit. A **theme** chooses which model to use for each content ID (the name the game uses internally, such as `archer`).

1. Start `npm run dev` and open the address it prints. Start a match and build an Archer Tower.
2. Open the same address with `?theme=preview` added to the end, for example `http://localhost:5173/?theme=preview`. Build that tower again. You'll see a square watchtower instead of the round one. Remove the parameter to return to the usual look.
3. Open `src/game/models.ts` with your agent. Find `towerModels`, where the models are named for their shapes, and `previewModelTheme`, which maps `archer` to `square-watchtower`. Ask your agent to change the shape or colours of that model. Leave the player colour on the roof so everyone can see who owns it.
4. Save and try the preview again. When you're happy with your art, ask your agent to run `npm run check` and send the change for review.

To draw a model for new content, give the shape its own model name in `towerModels`, `troopModels` or `spiritModels`, then map the content ID to that name in `defaultModelTheme`. Unmapped towers and troops appear as coloured blocks, and unmapped spirits appear as lights. Models can be shared by multiple content IDs. Loading a different theme affects only the picture on your screen, so players in an online room can use different themes and still play the same match.

## What happens next

1. GitHub runs the checks on your PR automatically. A green tick means they passed; a red cross means something broke, so ask your agent to look at it.
2. Joel reads your PR, may leave comments, and merges it when it's ready. Ask your agent to make any changes he asks for on the same branch: the PR updates itself when you push again.
3. Once merged, your change is in `main` for everyone.

## Your next change

Always start from the latest `main`, so you build on everyone else's work. Tell your agent:

> Switch to main, pull the latest changes, then make a new branch for my next idea.

## Good habits

- Say what you want to *feel or see*, not how to code it.
- One idea per pull request. Small PRs get merged faster.
- If you don't understand something the agent says, ask it.
- If the agent wants to add a library, delete files or change how the game core works, ask Joel first.
- Never paste passwords or keys into chat, code or issues. This repo is public: anyone can read it.
