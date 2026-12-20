---
title: Pitch next phase — accounts, admin, library, money (plan of plans)
date: 2026-12-16
description: Master list of the work that turns pitch from a single-owner tool into an app with accounts, an admin, a curated public library, budgets, own keys, song lookup and payments. Each item becomes its own plan later. Nothing here is to be implemented from this file.
tags: [pitch, roadmap, accounts, admin, library, billing, plan-of-plans]
---

# Pitch next phase: plan of plans

This file is a list, not a design. Each numbered item is one future plan.
First line: the idea. Second line: what was decided about it, or a fact the
plan for it must start from. Items marked **(added)** were not in Yuri's
message; they are things the stated items cannot work without.

Status: **confirmed by Yuri on 2026-12-16**, after three rounds (24 decisions)
in the Plannotator Inbox thread "Pitch next phase plan". The
decisions are listed at the end as D1 to D24 and already folded into the items.

## Where pitch is today (facts)

- Song server (`server/api`): no login, no database. Jobs live in memory, files on an `emptyDir` for 24 hours, a restart drops everything.
- Reachable on the tailnet only (`pitch.syscd.space`, `pitch-api.syscd.space`); the network is the whole access control.
- Today the server serves each song's video file for 24 hours and the device downloads and keeps it (phone files, browser IndexedDB).
- Song ids are UUIDs. The longest song accepted is 600 s (`MAX_SONG_SECONDS`).
- The server pays for every song with its own ElevenLabs / OpenRouter keys; the app holds no credential.
- The app plays a video file it downloaded, and reads the song's clock from it.
- Sibling apps to copy from: `budget` and `food-tracker` (`shared/`, `api/`, `client/`, `admin/`; `api/src/user` with Google sign-in, sessions, admin guards; `api/src/features` and the admin's feature controls; Postgres).

## 0. First of all

0. **(added) Restructure pitch to the sibling apps' layout.**
   `shared/`, `api/`, `client/`, `admin/` as in budget and food-tracker, so login, admin and flags are copied rather than rewritten (D8). Before everything else.

## A. Foundations

1. **(added) A database for the server.**
   Postgres, as in the siblings: accounts, songs, flags and balances.
2. **(added) A song is a row in the database: its YouTube link and its chart. The server hosts no files.**
   No video and no audio is stored or served, for any song (D24). While a song is being made the server downloads the audio, uses it, and deletes it when the job ends. The `/songs/:id/video` endpoint and the data volume go away.
3. **(added) Add the `.live` domain.**
   `pitch.syscd.live` and `pitch-api.syscd.live`: route them on the cloudflare gateway, next to the tailscale route the manifest has today.
4. **Short song ids, like YouTube's, instead of UUIDs.**
   For links people share. No migration: existing songs on devices are dropped (D16).
41. **(added) Prove that a YouTube player can be kept in step with the notes.**
   Everything plays from YouTube (D4, D9), but today the clock comes from a video file. Measure, on the web and on the phone, the embedded player's clock precision, its speed control and the headphone delay. The song list and the Library are designed after this passes.

## B. Accounts

5. **Login, built the way the other apps do it.**
   Copy budget's `api/src/user`. Anyone may sign up (D5); admins are named by e-mail in the server's settings.
6. **Google login.**
   Already exists in budget (`user/google.ts`).
7. **Apple login.**
   Not in the siblings yet; Apple requires it on iOS when another social login is offered.
8. **Anonymous mode.**
   Anonymous people watch and sing Library songs and shared links; the score is shown but not saved (D6, D15).
9. **Creating a song requires login, enforced in the API.**
   The server refuses `POST /songs` without a session, whatever the app shows.
42. **(added) Delete my account, from inside the app.**
   Apple requires it of any app that lets people sign up. Library copies of the person's songs stay (D3).

## C. Admin

10. **An admin app, based on the other apps'.**
    Same shape as `budget/admin` (Vite SPA behind the admin guard).
11. **Feature flags in the admin.**
    Reuse the siblings' feature controls; pitch needs boolean and number types. First boolean flag: file upload, off (D10).
12. **A number flag for the longest song allowed: one global value, overridable per user.**
    Default **6:00** (D1). For reference: the 2025 Year-End Hot 100 averages 3:24, so "average + 1 minute" would have been 4:30 and refused "Africa" (4:55).
13. **The admin shows every song everyone made.**
    With who made it, when, its link, its length, what it cost and its state.
14. **Users in the admin: list, per-user overrides, balance.**
    Where the per-user length override (12), the coins and the money account (29) are changed.

## D. My songs

15. **Home is the list of the user's own songs.**
    Stored per account; everyone starts empty (D16).
16. **Users create categories and put songs in them.**
    A song can be in several, like playlists (D14).
17. **A song is private until offered: "Tornar pública", on creation or later; once public it never goes back.**
    The button only offers the song to the Library (22). While it waits the owner can cancel; if declined they see "não aceita" and can offer it again (D13, D20).
18. **Songs can be shared by link.**
    Anyone with the link can watch and sing it, without an account (D15). Needs short ids (4).
19. **Redo one of your own songs with another AI: it makes a new song and keeps the old one.**
    The person picks who times the lyrics this time; the same link and lyrics are processed into a new entry. It costs like a new song.
20. **A delete button on a song.**
    Removes the owner's song for good; a copy already in the Library stays (D3).

44. **Move through a song by its lyrics.**
    The song's whole lyric is shown as a script; tapping a line takes the song there. Does not depend on accounts.
45. **Set the repeat by selecting a block of the lyrics.**
    Select from one line to another and that stretch repeats: the same repeat the song bar has today, chosen by words instead of by dragging.

46. **Make the timeline scrollable: scrolling it takes the song to that point.**
    The timeline is the strip of words and notes that moves under the line on the singing screen; dragging it left or right moves the song with it.

## E. The Library ("Biblioteca")

21. **A second page with the public songs, called "Biblioteca".**
    Anonymous visitors can open and sing these (D6, D13).
22. **Nothing is public until Yuri approves it in the admin.**
    "Tornar pública" queues the song; approval publishes it.
23. **A published song is a copy frozen at that moment: the YouTube link and our chart.**
    The owner's later edits or deletion do not touch it (D3, D4).
24. **Yuri can edit Library songs at any time.**
    A curated list: the admin edits the published copy.
25. **The Library lists songs, not videos: a "fetch metadata" button in the admin.**
    For Audioslave's "Like a Stone", the Library shows artist and title, not the video's name. No contributor name is shown (D22).
26. **Duplicates: when several people offer the same song, Yuri keeps one and declines the rest.**
    The owners keep their private songs.
27. **Library songs are searchable.**
    By title and artist; lyrics are left out until someone asks.
28. **"Copiar para mim": a private copy of a Library song the person can edit.**
    Free: nothing is processed (D13, D21).
43. **(added) Report a Library song.**
    Apple requires a way to report content other people published, even on a curated page.

## F. Cost and money

29. **Every user has a money account, in US dollars; Yuri adds to it or subtracts from it in the admin.**
    A ledger of entries, so every change has a reason (D17).
30. **Show an estimate of what a song will cost before creating it, and what it cost after.**
    The real cost is reported per call by OpenRouter; ElevenLabs is an estimate from its hourly rate.
31. **The estimate comes from the other songs on the platform.**
    The median cost per minute of past songs for the chosen timing service, times the song's length.
32. **"Pedir mais": one button with an optional note.**
    It lands in the admin; Yuri decides whether to give coins or money, and how much (D23).
33. **Coins: 1 coin = 1 song up to the length limit.**
    "Coin" and "token" are the same thing (D2). A new account gets 3 (D12).
34. **Coins and money side by side.**
    A song takes 1 coin if the person has one; with none it takes its real cost from the money balance (D11).
35. **People can use their own API keys: OpenRouter (with a model they choose), ElevenLabs, and OpenAI directly.**
    Stored on the server per user, encrypted. A song made with one's own key costs nothing (D7). The direct OpenAI connection does not exist yet and is part of this item (D18).

## G. Import: find the song

36. **When a link is pasted, fill the form in: find which song it is and show what was found.**
    Title, artist, language and length, from the video's own metadata and a lookup.
37. **Offer lyrics that were found; "next, next" moves through other candidates.**
    Needs a lyrics source whose terms allow this use: the first thing this item's plan researches.
38. **When nothing is found, the screen behaves as it does today.**
    Pasting lyrics by hand stays the fallback.

## H. Payments (last, after everything above is deployed and validated)

39. **Apple-compliant payments: coin packs and money top-ups.**
    Both are sold (D19), as in-app purchases on iOS. What the web build may sell is for this item's plan.
40. **A coin lets a person make one song up to the length Yuri defines.**
    The same coin as 33 (D2); the length is the flag in 12.

## Order

0 → A (1–4) → 41 → B (5–9, 42) → C (10–14) → D (15–20, 44–46) → E (21–28, 43) → F (29–35) → G (36–38) → H (39–40).

- 41 is a short test and can run alongside 0 and A; D and E wait for its result.
- G does not depend on accounts and can be done at any point.
- If 41 fails (YouTube cannot be kept in step), D4, D9 and D10 are reopened with Yuri before D and E are planned.

## Decisions

All by Yuri, 2026-12-16, in the Inbox thread "Pitch next phase plan".

| # | Decision | Items |
|---|---|---|
| D1 | The longest song allowed by default is 6:00; per-user override stays. | 12 |
| D2 | Coin and token are one thing, called coin: 1 coin = 1 song up to the length limit. | 33, 40 |
| D3 | When an owner deletes a song that is in the Library, the Library's copy stays; only Yuri removes it. | 20, 23, 42 |
| D4 | The Library keeps only the YouTube link and our chart; the video plays from YouTube. | 2, 21, 23 |
| D5 | Anyone may create an account, and a new one starts with a few free coins. | 5, 33 |
| D6 | An anonymous visitor can watch and sing Library songs; the score is shown but not saved. | 8 |
| D7 | A song made with the person's own API key costs nothing on our side. | 35 |
| D8 | Restructure pitch first to the siblings' layout, then copy login, admin and flags from budget. | 0 |
| D9 | Songs made from a YouTube link play from YouTube everywhere, private ones too. | 2, 15, 18, 41 |
| D10 | Uploading a file stays in the code behind a feature flag that is off: every song comes from a YouTube link. (Yuri's words: "remove the video upload feature, better toggle off in a feature flag"; this reading confirmed by him in round 3.) | 2, 11 |
| D11 | A song takes 1 coin if the person has one; with no coins it takes its real cost from the money balance. | 34 |
| D12 | A new account gets 3 free coins. | 33 |
| D13 | Names: the page is "Biblioteca", offering a song is "Tornar pública", copying a Library song is "Copiar para mim". | 17, 21, 28 |
| D14 | A song can be in several categories, like playlists. | 16 |
| D15 | Anyone with the link can watch and sing a shared private song, with no account. | 18 |
| D16 | Songs saved on devices today are dropped; everyone starts empty. | 4, 15 |
| D17 | The money balance is in US dollars. | 29 |
| D18 | Own keys: OpenRouter with a model, ElevenLabs, and a direct OpenAI key (a new connection to build). | 35 |
| D19 | Apple payments sell both coin packs and money top-ups. | 39 |
| D20 | A pending "Tornar pública" can be cancelled; a declined one shows "não aceita" and can be offered again. | 17 |
| D21 | "Copiar para mim" is free. | 28 |
| D22 | A Library song shows no contributor name; only the admin sees who offered it. | 25 |
| D23 | "Pedir mais" is one button with an optional note; Yuri decides coins or money and how much. | 32 |
| D24 | **The server hosts no files.** It keeps a song's YouTube link and chart in the database and nothing else; audio downloaded to make a song is deleted when the job ends. (Yuri, in chat: "no, server does not host files".) If the upload flag (D10) is ever turned on, the uploaded file is processed and deleted too, and that song has no video. | 2, 11 |

Decided without asking (small, reversible): search covers title and artist only (27); the estimate is a median cost per minute (31); admins are named by e-mail in settings (5).

## Left for the items' own plans

- Which lyrics source may be used, and how (37).
- What the web build may sell (39).
- How a YouTube player is embedded on the phone and the web, after the test (41).

## Sources

- Song length: Crawlora, "Are Songs Really Getting Shorter? 6,618 Hot 100 Hits, 1959–2025" — https://crawlora.net/blog/song-length-2026
