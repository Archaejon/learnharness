# Sync between computers

Keep the same courses, sessions, reviews and knowledge graph on two computers, through a **private** GitHub repository of your own. Use one computer at a time.

## First computer

1. Create an empty private repository on GitHub, for example `learning-data`.
2. Make sure `git` works with your GitHub account. The simplest way is the GitHub CLI: `gh auth login`, then `gh auth setup-git`.
3. In LearnHarness, open **Settings → Core plugins** and switch on **GitHub Sync**.
4. Open **Settings → GitHub Sync**, paste the repository URL (`https://github.com/<you>/learning-data.git`) and press **Initialize**.

## Second computer

1. Install `git` and `gh`, then run `gh auth login` and `gh auth setup-git`.
2. Install the same version of LearnHarness and open it.
3. Switch on **GitHub Sync** in **Settings → Core plugins**. Open **Settings → GitHub Sync**, paste the same URL, press **Initialize**, then choose **Use GitHub's data**.
4. Sign in to your AI provider, and enter any speech or YouTube keys. Keys are never synced.

## Every day

- Opening the app loads the newest data. Quitting saves yours. While it is open it saves every 3 minutes.
- **Quit the app before you switch.** If you only close the lid, the last few minutes may not be saved yet.
- If the other computer's app was left open, its sidebar shows **GitHub: Newer data, sync now**. Click it before you carry on there.
- If both computers changed the same lesson or course, nothing is overwritten. The app asks which side to keep, and the other side is saved in a backup branch on that computer.

## What does not travel

- Provider sign-ins, and speech and YouTube keys.
- Course materials. A course remembers where its files are, not the files themselves. Keep them in the same place on both computers, for example `~/Documents/Courses/`.
- Files over 95 MB, and the speech cache.

Both computers should run the same version. An older app refuses data written in a newer format and tells you to update.
