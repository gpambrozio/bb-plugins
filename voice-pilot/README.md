# Voice Pilot (voice-pilot)

Talk to your [bb](https://getbb.app) agents: hear what they are doing, answer their questions aloud
and direct them by voice.

**This plugin is being built in slices and is not released yet.** This page says only what the code
in this folder does today.

## What exists today

- The package: its manifest, its tests and its checks.
- A **Voice** page in bb's sidebar that shows the plugin's name and nothing else.
- A server half that answers one question from the app, whether a voice session is live, and the
  answer is always no.

There is no microphone, no voice and no connection to any service yet. The first slice, "Talk and
listen", adds them.

## What it will need

- bb 0.52 or later.
- A microphone.
- An OpenAI API key or a ChatGPT sign-in. Voice time is billed to the key or counts against the
  subscription.

[PLUGIN_OVERVIEW.md](./PLUGIN_OVERVIEW.md) is the store listing for the finished version, and says
what leaves your machines while you talk.

## Development

```bash
npm install --include=dev
npm run typecheck
npm test
```

[AGENTS.md](./AGENTS.md) holds the design in short and the rules the code must keep.
