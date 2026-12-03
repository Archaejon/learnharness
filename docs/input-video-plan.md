# Video for reading and listening practice: plan

**Status:** written 2026-12-03. **Step 1 (the curated video library) is built**; see [courses.md](courses.md#video-for-listening-practice). Steps 2 and 3 are still a plan. It extends the reading library described in [courses.md](courses.md#reading-practice-comprehensible-input). Facts about outside services were checked on that date and are linked; anything not checked is marked.

## What it should do

A **Watch** entry in a course's library, beside the texts: videos in the course's language at the learner's level, played inside the app with a transcript beside them, the same known/unknown word marking as the reader, tap-to-keep words, and minutes counted as input.

## What the services allow

- **Finding videos.** YouTube Data API v3 with the learner's own key. Default quota is 10,000 units a day and one search page costs 100, so about 100 searches a day; listing a channel's uploads costs far less. [quota table](https://developers.google.com/youtube/v3/determine_quota_cost)
- **Playing them.** The IFrame Player API allows embedding, seeking, playback rate and reading the current time, which is all a synced transcript needs. The player must be at least 200×200. [reference](https://developers.google.com/youtube/iframe_api_reference)
- **Transcripts are the hard part.**
  - The official `captions.download` only works for videos you can edit, so it is useless for other people's videos. [docs](https://developers.google.com/youtube/v3/docs/captions/download)
  - Unofficial transcript fetching (youtube-transcript-api, yt-dlp) uses undocumented endpoints, is blocked from cloud addresses and breaks periodically; YouTube's terms bar automated access without permission. [library notes](https://github.com/jdepoix/youtube-transcript-api), [yt-dlp notes](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide)
  - Downloading audio to transcribe it yourself is against YouTube's developer policies ("download or separate audio tracks"). [policies](https://developers.google.com/youtube/terms/developer-policies)
- **Automatic transcription quality** varies sharply by language (figures are from different test sets; compare only within a source):
  - Hebrew: good. The ivrit-ai Whisper fine-tunes are reported around 5–6% word error rate. [card](https://huggingface.co/itayinbar/Ozen-v1)
  - Persian: usable with care. Best open model about 34% on one benchmark; fine-tunes claim much better. [benchmark](https://arxiv.org/html/2505.21230v1)
  - Levantine Arabic: poor with stock Whisper (roughly 50% on dialects); prompted audio models did better (about 28–34%). [1](https://arxiv.org/pdf/2609.35564), [2](https://arxiv.org/pdf/2610.01427)
  - Moroccan Darija: no reliable shared benchmark found. Juhuri: no speech model found.

## Recommended design

Build in three steps, each usable on its own.

### Step 1: a curated video library (no transcripts needed)

- The learner pastes a video or channel link, or picks from a starter list per language. With an API key the app can also list a channel's uploads and run a search.
- Each video gets a level: A1–C2, set by the learner after watching ("too easy / right / too hard" moves it), seeded from the channel's own stated level where there is one.
- Starter channels with stated levels exist for three of the languages (from the Comprehensible Input Wiki; coarse, per channel, not per video):
  - Levantine: Arabic All the Time (A1–C1 library), Levantine Arabic with Maha (intermediate and up), Hob Learning (absolute beginner). [page](https://comprehensibleinputwiki.org/wiki/Arabic_(Levantine))
  - Persian: Parisa Persian, Persian With Sohi (beginner). [page](https://comprehensibleinputwiki.org/wiki/Persian)
  - Hebrew: Bible Stories in Easy Hebrew (beginner), Hebrew Comprehensible Input, Piece of Hebrew (low intermediate). [page](https://comprehensibleinputwiki.org/wiki/Hebrew)
  - Juhuri: STMEGI's 15 video lessons and its other Juhuri video. [page](https://stmegi.com/juhuri/video-lessons) No level labels.
- Player embedded in a surface; watch time counted as input minutes; a notes box and "keep a word" beside it.
- Needs from the learner: a YouTube Data API key (free, from Google Cloud Console) for search and channel listing. Pasting links works without one.

### Step 2: transcripts where they can be had cleanly

- **Captions the uploader published**, fetched in the app window by the learner's own request for one video at a time. This is the grey area above: it works today, can break, and is not covered by the official API. It should be an explicit setting, off by default, and never run in bulk.
- **The learner's own files** (lesson audio, podcasts with downloadable episodes, their own recordings): transcribed with a speech model, which is clearly allowed. Options: a local Whisper (Hebrew fine-tune for Hebrew), or a cloud model with the learner's key for dialect Arabic.
- With a transcript, a video becomes a reading with timestamps: the reader's word marking, level measurement and tap-to-keep all apply, and clicking a line seeks the player.
- For dialect Arabic, expect to correct transcripts; the reader should let a line be edited.

### Step 3: the teacher assigns and uses videos

- The lesson planner can attach one library video to a lesson as "watch before" or "watch after" when its level fits.
- The teacher can ask comprehension questions about a watched video, using the transcript when there is one and the title and the learner's notes when there is not.

## What to decide

1. Whether to allow the unofficial caption fetch at all, or keep to curated links plus the learner's own files.
2. Which speech model to use for the learner's own audio: local (private, free, needs a download of 1.5–3 GB and is slow without a graphics card) or cloud (better on dialects, costs per minute).
3. Whether step 1 alone is enough to start; it is about a day of work and needs no grey-area access.

## The tool you saw

The video about a newly released comprehensible-input program could not be identified with confidence. Candidates, most likely first:

- **Lector** (open source, AGPL): reader with YouTube captions, podcasts, word states and Anki sync; describes itself against LingQ, Lute and LinguaCafe; has Hebrew and Biblical Hebrew packs. [repo](https://github.com/heuwels/lector)
- **SubSmith** (closed, paid, offline): local Whisper transcription of your own video and audio, word lookup, Anki export. [site](https://subsmith.app)
- **mLearn** (free, source-available): interactive subtitles, speech-to-text, built-in review; Japanese-centred. [repo](https://github.com/adrianvla/mLearn)
- Level-graded video indexes without transcription: Reelang, Comprensi, Linglass. [list](https://comprehensibleinputwiki.org/wiki/Helpful_Software)

Established tools these build on: Language Reactor (dual subtitles on YouTube and Netflix), LingQ (import anything, known/unknown word highlighting), Migaku (one-click cards from video), Lute and LinguaCafe (self-hosted readers), Dreaming Spanish (level-sorted video library and input-hours tracking). The reading library here already takes the two ideas that transfer without video: known/unknown word marking against what you hold, and counting input time.
