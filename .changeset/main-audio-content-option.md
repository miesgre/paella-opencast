---
'@asicupv/paella-opencast-core': patch
'@asicupv/opencast-engage-paella-player': patch
---

Adds the `mainAudioContent` conversion option, set under `opencast.conversionConfig` in `config.json`, to choose which content (main flavor) is marked as the `mainAudio` stream instead of always taking the first one with audio. It takes the content name, such as `presentation`, and falls back to the previous behavior, with a warning, when that content has no audio track.

Fix: Pass the configured `opencast.conversionConfig` to the `EventConversor` when building the video manifest. It was ignored before, so only the `downloads` plugin applied its conversion options.

The Opencast player configuration now sets `mainAudioContent` to `presenter` explicitly, replacing the disabled `__mainAudioContent` key.
