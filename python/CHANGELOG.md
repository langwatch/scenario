# Changelog

## [2.2.0](https://github.com/langwatch/scenario/compare/python/v2.1.1...python/v2.2.0) (2027-01-02)


### Features

* **voice:** instrument judge STT pre-pass ([#880](https://github.com/langwatch/scenario/issues/880)) ([6b44cee](https://github.com/langwatch/scenario/commit/6b44ceea350f241d8d8072066625b8bf2c2adc9b))
* **voice:** test an agent with existing audio files ([#1143](https://github.com/langwatch/scenario/issues/1143)) ([07757df](https://github.com/langwatch/scenario/commit/07757dfcdd8684e6e94ca4b54b38c17ea200812e))


### Bug Fixes

* evaluation score should be passed / total, not passed / failed ([#906](https://github.com/langwatch/scenario/issues/906)) ([588e349](https://github.com/langwatch/scenario/commit/588e349a39f6324bb72237f6e89cfad4be669071))
* **judge:** fail a criterion when a complete trace lacks the call it needs ([#1138](https://github.com/langwatch/scenario/issues/1138)) ([e589073](https://github.com/langwatch/scenario/commit/e5890735ff004a7afb131c4ae9a26bd14c80e1e6))
* **judge:** retry when providers omit a required tool call ([#1092](https://github.com/langwatch/scenario/issues/1092)) ([028e9d2](https://github.com/langwatch/scenario/commit/028e9d2f9b52a27ba2e7c2a77bb2eec352575bf0))
* **py:** include keyword arguments in cache keys ([#927](https://github.com/langwatch/scenario/issues/927)) ([a4a02da](https://github.com/langwatch/scenario/commit/a4a02dadeb7795cc91db77eedfe5ff6dafbe8550))
* **python:** consolidate pytest config into pyproject.toml ([#985](https://github.com/langwatch/scenario/issues/985)) ([#1000](https://github.com/langwatch/scenario/issues/1000)) ([1960d88](https://github.com/langwatch/scenario/commit/1960d886006edc2142f3f01edb1a9269fc75b00b))
* **python:** keep cache keys stable for objects, odd dictionary keys and ignored kwargs ([#1145](https://github.com/langwatch/scenario/issues/1145)) ([f77c9b2](https://github.com/langwatch/scenario/commit/f77c9b257ee0d77d8ab5827645d9206b03c4ee3d))
* **python:** stop pydantic serialization warnings on the judge verdict ([#1091](https://github.com/langwatch/scenario/issues/1091)) ([7cd6eba](https://github.com/langwatch/scenario/commit/7cd6eba1f101801238b9d8bdd0b3172d6d27a3bd))
* **voice:** decode Google TTS WAV responses into PCM frames ([#1048](https://github.com/langwatch/scenario/issues/1048)) ([11ec734](https://github.com/langwatch/scenario/commit/11ec734ef70a0cb645a704d72404b1da2579c969))


### Documentation

* **python:** replace the retired Realtime preview model in voice and tracing examples ([#1104](https://github.com/langwatch/scenario/issues/1104)) ([1ff21ac](https://github.com/langwatch/scenario/commit/1ff21aceb918202986128607ff7b65ddb66110ab))

## [2.1.1](https://github.com/langwatch/scenario/compare/python/v2.1.0...python/v2.1.1) (2026-12-27)


### Bug Fixes

* **security:** fix CVE-2026-137199, CVE-2025-69264, CVE-2026-150301 and 83 more (cross-spawn, pnpm, hono, ws, starlette) ([#1124](https://github.com/langwatch/scenario/issues/1124)) ([f7c45a4](https://github.com/langwatch/scenario/commit/f7c45a4c3d991d70f454ef0d6b309a6c418ffbed))

## [2.1.0](https://github.com/langwatch/scenario/compare/python/v2.0.0...python/v2.1.0) (2026-12-27)


### Features

* judge with langwatch/judge-preview using only a LangWatch API key ([#1106](https://github.com/langwatch/scenario/issues/1106)) ([dc6cfef](https://github.com/langwatch/scenario/commit/dc6cfef2f3cc231eda1fe2f0d207355913f3c455))


### Bug Fixes

* **examples:** default the A2A example model to gpt-6-luna ([#1095](https://github.com/langwatch/scenario/issues/1095)) ([ea207c7](https://github.com/langwatch/scenario/commit/ea207c7d24c2dea49d4dbec53c0afddb8c62d2ce))
* **security:** fix 33 advisories (filelock, undici) ([#1082](https://github.com/langwatch/scenario/issues/1082)) ([8e0d092](https://github.com/langwatch/scenario/commit/8e0d092a446aba62a2dea1b7379793a681bc2314))
* **security:** fix 4 urllib3 advisories (urllib3 2.8.1) ([#1093](https://github.com/langwatch/scenario/issues/1093)) ([c0d9430](https://github.com/langwatch/scenario/commit/c0d94308bca17eca51948f096946a377acb1e60b))
* **security:** fix CVE-2026-140097 (vite) ([#1109](https://github.com/langwatch/scenario/issues/1109)) ([44c3c8d](https://github.com/langwatch/scenario/commit/44c3c8d83e67aca77de3ef0b3cdd52125df3f4c7))
* **security:** fix CVE-2026-142207 (pyyaml) ([#1114](https://github.com/langwatch/scenario/issues/1114)) ([d3123e1](https://github.com/langwatch/scenario/commit/d3123e1e8fb588cb1aeee42f730c659560883792))
* **security:** fix GHSA-w7p6-25gg-jppr and GHSA-6m5v-9gmr-5665 (ws, websockets) ([#1108](https://github.com/langwatch/scenario/issues/1108)) ([25354af](https://github.com/langwatch/scenario/commit/25354affca54d8724b06945213c60ebcb718ef51))
* **security:** raise @opentelemetry/core, litellm and python-multipart ([#1094](https://github.com/langwatch/scenario/issues/1094)) ([c552bdd](https://github.com/langwatch/scenario/commit/c552bdd429e97c9acc3b1d64a1c17a0d63582a45))
* **security:** sprint fixes for 41 advisories (litellm, pydantic-ai-slim, httpx2, pydantic) ([#1101](https://github.com/langwatch/scenario/issues/1101)) ([2b3664b](https://github.com/langwatch/scenario/commit/2b3664bb7898a8f1792b7a9fb2ae5236e8a49409))
* **voice:** keep the decimal point when checking OpenAI speech ([#1127](https://github.com/langwatch/scenario/issues/1127)) ([26e69e5](https://github.com/langwatch/scenario/commit/26e69e56a68250a9586ccb0d68952bbd2ae2b1be))
* **voice:** move the default OpenAI voice models off the ones being switched off ([#1119](https://github.com/langwatch/scenario/issues/1119)) ([6c60529](https://github.com/langwatch/scenario/commit/6c60529f7616c3f3cb49d979dd525bfa96197026))

## [2.0.0](https://github.com/langwatch/scenario/compare/python/v1.7.1...python/v2.0.0) (2026-12-07)


### ⚠ BREAKING CHANGES

* **security:** langwatch-scenario now requires Python 3.11 or later. Projects on Python 3.10 must stay on the previous release.

### Bug Fixes

* make red-team tests work on a fresh install and on gpt-6 models, move the repository to gpt-6-luna ([#1039](https://github.com/langwatch/scenario/issues/1039)) ([28da17f](https://github.com/langwatch/scenario/commit/28da17fedb6752a75a6ec9f10322fc34dd73432b))
* **security:** close 139 of 191 alerts on scenario's python manifests ([#857](https://github.com/langwatch/scenario/issues/857)) ([1505a2e](https://github.com/langwatch/scenario/commit/1505a2ebee105deabe153a746e2dc3c744a6c2c3))
* **security:** close 314 of 324 JS alerts across the scenario workspaces ([#873](https://github.com/langwatch/scenario/issues/873)) ([316cf06](https://github.com/langwatch/scenario/commit/316cf0633a7deb4ffb4281921290db225123f382))
* **security:** raise litellm to 1.112.2, cross-spawn to 7.1 and pyarrow to 26 ([#1079](https://github.com/langwatch/scenario/issues/1079)) ([4729215](https://github.com/langwatch/scenario/commit/47292151b0e71bdc407e839028e74ff1bef89ed6))
* **security:** raise zod, react-router, minimatch and glob in the lovable_clone template ([#1071](https://github.com/langwatch/scenario/issues/1071)) ([a6fe106](https://github.com/langwatch/scenario/commit/a6fe10691f661d2f31717b148e635efa85988d49))
* **security:** require Python 3.11 and close the Pillow and filelock alerts ([#1068](https://github.com/langwatch/scenario/issues/1068)) ([2c09285](https://github.com/langwatch/scenario/commit/2c09285edf45045d5cc8f1abfe34c537afea4de1)), closes [#1029](https://github.com/langwatch/scenario/issues/1029)


### Documentation

* dompurify 3.4.17 (one CRITICAL, one HIGH, one LOW covering ([316cf06](https://github.com/langwatch/scenario/commit/316cf0633a7deb4ffb4281921290db225123f382))

## [1.7.1](https://github.com/langwatch/scenario/compare/python/v1.7.0...python/v1.7.1) (2026-11-22)


### Bug Fixes

* **judge:** grep_trace pages past the first 5 matches in a long line ([#1061](https://github.com/langwatch/scenario/issues/1061)) ([e94e913](https://github.com/langwatch/scenario/commit/e94e9135f8cac6e8314372fa8a5724762cb3fa66))

## [1.7.0](https://github.com/langwatch/scenario/compare/python/v1.6.1...python/v1.7.0) (2026-11-21)


### Features

* test any A2A agent from its Agent Card with A2AAgent ([#1055](https://github.com/langwatch/scenario/issues/1055)) ([50abd23](https://github.com/langwatch/scenario/commit/50abd23236e9634481d62d88e5458dc49749ba8a))


### Bug Fixes

* **judge:** recompute numbers, reach deep trace text and wait out exporter batches ([#1054](https://github.com/langwatch/scenario/issues/1054)) ([9047e7f](https://github.com/langwatch/scenario/commit/9047e7fae71ff97292523e8611996f99896c9482))

## [1.6.1](https://github.com/langwatch/scenario/compare/python/v1.6.0...python/v1.6.1) (2026-11-02)


### Bug Fixes

* **deps:** allow langwatch 2.x in the python package ([#1040](https://github.com/langwatch/scenario/issues/1040)) ([9eda75c](https://github.com/langwatch/scenario/commit/9eda75cf467e223f597276d14193997fe358ad70))

## [1.6.0](https://github.com/langwatch/scenario/compare/python/v1.5.0...python/v1.6.0) (2026-10-07)


### Features

* **judge:** per-criterion verdicts, fail-condition polarity and provider compatibility ([#1006](https://github.com/langwatch/scenario/issues/1006)) ([0698d00](https://github.com/langwatch/scenario/commit/0698d00d0fee261b3fa05e1131044be686f484dc))
* **voice/twilio:** a-leg external-number dialing for TwilioAgentAdapter ([#982](https://github.com/langwatch/scenario/issues/982)) ([29dea33](https://github.com/langwatch/scenario/commit/29dea3374ef4abffbd25233a3bfff4184fd6852d))


### Bug Fixes

* **voice:** end the ElevenLabs agent turn when its audio stops ([#1013](https://github.com/langwatch/scenario/issues/1013)) ([e6335ed](https://github.com/langwatch/scenario/commit/e6335edd3a9d6b1f298b1561033fd59a9f33a069))

## [1.5.0](https://github.com/langwatch/scenario/compare/python/v1.4.0...python/v1.5.0) (2026-09-06)


### Features

* evaluators on scenario runs with mappings as functions of the state ([#966](https://github.com/langwatch/scenario/issues/966)) ([a2c8070](https://github.com/langwatch/scenario/commit/a2c8070f5120b59330d34b526c8ac37c8e2fc4f9))


### Bug Fixes

* **#922:** always report a scenario run as finished, and make event delivery retry ([#928](https://github.com/langwatch/scenario/issues/928)) ([7f5e220](https://github.com/langwatch/scenario/commit/7f5e220a4678345912e6842cc6f9fce4ea6aa42a))
* evaluator client refuses redirects, saved evaluators declare their inputs, repeated tool calls stay distinct ([#971](https://github.com/langwatch/scenario/issues/971)) ([212728e](https://github.com/langwatch/scenario/commit/212728e3c34b65f87d9c7176245913c9a6e384ff))

## [1.4.0](https://github.com/langwatch/scenario/compare/python/v1.3.0...python/v1.4.0) (2026-09-01)


### Features

* agent adapters carry a name and runs report their agents ([#952](https://github.com/langwatch/scenario/issues/952)) ([6df4e12](https://github.com/langwatch/scenario/commit/6df4e1296f23079e70a1ea7c40dd0877bbd15d7a))
* scenario.run accepts a connected agent function ([#954](https://github.com/langwatch/scenario/issues/954)) ([5cb7758](https://github.com/langwatch/scenario/commit/5cb7758a1197a7e97e023257e68608a86d05b968))
* **voice:** let the python realtime adapters mint through a voice gateway ([#938](https://github.com/langwatch/scenario/issues/938)) ([0545b34](https://github.com/langwatch/scenario/commit/0545b34eb691ad3ce07583aaaa773440bb47d27c))


### Miscellaneous

* **audio-examples:** bring the fourth sibling into the shared judge criteria ([#682](https://github.com/langwatch/scenario/issues/682)) ([#936](https://github.com/langwatch/scenario/issues/936)) ([5e1bd79](https://github.com/langwatch/scenario/commit/5e1bd79fff5ce5733dd60db915bf2a91a552c861))
* **deps:** bump opentelemetry-sdk ([84b4fac](https://github.com/langwatch/scenario/commit/84b4fac1598504ba817366c6ad55b006fc6a8564))
* **deps:** bump opentelemetry-sdk from 1.42.0 to 1.44.0 in /python in the opentelemetry group across 1 directory ([#801](https://github.com/langwatch/scenario/issues/801)) ([84b4fac](https://github.com/langwatch/scenario/commit/84b4fac1598504ba817366c6ad55b006fc6a8564))
* **deps:** bump rich from 14.3.4 to 15.0.0 in /python ([#808](https://github.com/langwatch/scenario/issues/808)) ([8d90cf4](https://github.com/langwatch/scenario/commit/8d90cf4734a6c3ea985df38fc940ed0cd17835d7))

## [1.3.0](https://github.com/langwatch/scenario/compare/python/v1.2.0...python/v1.3.0) (2026-08-18)


### Features

* judge fetches remote traces with per-turn trace propagation ([#909](https://github.com/langwatch/scenario/issues/909)) ([149778c](https://github.com/langwatch/scenario/commit/149778cc222252db05cfb534e397bf7975a8fff3))

## [1.2.0](https://github.com/langwatch/scenario/compare/python/v1.1.1...python/v1.2.0) (2026-08-13)


### Features

* **judge:** minTurns — a guaranteed-turns floor the judge cannot end early ([#900](https://github.com/langwatch/scenario/issues/900)) ([c9b58bb](https://github.com/langwatch/scenario/commit/c9b58bbf730d5a90ea8a1c2c8310d5b9748565ed))
* **python:** export the voice error types from the package root ([#723](https://github.com/langwatch/scenario/issues/723)) ([#894](https://github.com/langwatch/scenario/issues/894)) ([894cbed](https://github.com/langwatch/scenario/commit/894cbedcb2129ee88455603087ff96ca666f5acf))

## [1.1.1](https://github.com/langwatch/scenario/compare/python/v1.1.0...python/v1.1.1) (2026-08-13)


### Bug Fixes

* **voice:** align the JS response timeout with Python and split the two receiveAudio timeouts ([#895](https://github.com/langwatch/scenario/issues/895)) ([cdb955f](https://github.com/langwatch/scenario/commit/cdb955faae9b04e8e8b442fec61504f352e31a70))
* **voice:** point the Python STT seam at set_stt_provider ([#841](https://github.com/langwatch/scenario/issues/841)) ([524966d](https://github.com/langwatch/scenario/commit/524966d0ec0d9c364379959c19802e7c91f92f51)), closes [#743](https://github.com/langwatch/scenario/issues/743)

## [1.1.0](https://github.com/langwatch/scenario/compare/python/v1.0.0...python/v1.1.0) (2026-08-12)


### Features

* **sdk:** reuse the LangWatch tab instead of opening one per run ([#847](https://github.com/langwatch/scenario/issues/847)) ([ce9a014](https://github.com/langwatch/scenario/commit/ce9a014f51d11d634349f220c691a375e6054877))


### Bug Fixes

* don't merge checkpoint criteria twice into ScenarioResult ([#879](https://github.com/langwatch/scenario/issues/879)) ([47dc30f](https://github.com/langwatch/scenario/commit/47dc30fb30162e6e38d7defc9bab4526dfc792ba))
* **judge:** declare reasoning off on tool-carrying calls to reasoning models ([#878](https://github.com/langwatch/scenario/issues/878)) ([0dfadb3](https://github.com/langwatch/scenario/commit/0dfadb3c438277d43d3a8c7996dc21d3545ae0e4))
* **judge:** treat an unforced inconclusive finish_test as continue instead of failing the run ([#889](https://github.com/langwatch/scenario/issues/889)) ([457d3a2](https://github.com/langwatch/scenario/commit/457d3a29a2276ec9659b157e90ccba5c332ff2e2))
* **realtime:** prefer OPENAI_REALTIME_API_KEY in RealtimeAgentAdapter, and move live judges to gpt-5.6-luna ([80d2b1c](https://github.com/langwatch/scenario/commit/80d2b1cdee8fc23cd53baa67293ccb324434dae5))
* **realtime:** stop the virtual key leaking into the realtime websocket, move live judges to gpt-5.6-luna ([#856](https://github.com/langwatch/scenario/issues/856)) ([80d2b1c](https://github.com/langwatch/scenario/commit/80d2b1cdee8fc23cd53baa67293ccb324434dae5))
* **voice:** real voice-in on Python ElevenLabs, per-call personalisation, agent hangup, and corrected docs ([#848](https://github.com/langwatch/scenario/issues/848)) ([7c2f4d1](https://github.com/langwatch/scenario/commit/7c2f4d125fc2de4cb819915181740f16f3bb1a8b))
* **voice:** wake blocked Twilio receive on disconnect ([#849](https://github.com/langwatch/scenario/issues/849)) ([64471f8](https://github.com/langwatch/scenario/commit/64471f864b3dea982549bb7c59fde4b537b2e6dc))

## [1.0.0](https://github.com/langwatch/scenario/compare/python/v0.7.32...python/v1.0.0) (2026-07-24)

Stable release. The package surface has been stable for a long time; 1.0.0 makes that explicit. The langwatch dependency floor moves to `>=1.0.0,<2` (older caps resolved a June 2025 langwatch on every install).


### Features

* graduate to 1.0.0 ([24feea2](https://github.com/langwatch/scenario/commit/24feea27))
* 1.0 release prep, stable classifiers and unstuck langwatch pins ([#842](https://github.com/langwatch/scenario/issues/842)) ([616c506](https://github.com/langwatch/scenario/commit/616c506a))


### Bug Fixes

* **judge:** protect unbounded judge transcript for non-litellm agents ([#837](https://github.com/langwatch/scenario/issues/837)) ([6604334](https://github.com/langwatch/scenario/commit/66043341))
* **voice:** bring recv_audio's keepalive hard-ceiling to Python (JS parity) ([#832](https://github.com/langwatch/scenario/issues/832)) ([d61027c](https://github.com/langwatch/scenario/commit/d61027c0))


### Code Refactoring

* **voice:** [#707](https://github.com/langwatch/scenario/issues/707) follow-up cleanup bundle ([#716](https://github.com/langwatch/scenario/issues/716)) ([e018d76](https://github.com/langwatch/scenario/commit/e018d769))

## [0.7.32](https://github.com/langwatch/scenario/compare/python/v0.7.31...python/v0.7.32) (2026-07-20)


### Features

* **#660:** expose context param on scenario.judge() public API ([#667](https://github.com/langwatch/scenario/issues/667)) ([900f3d8](https://github.com/langwatch/scenario/commit/900f3d866d5787a015780965e9de4f518b753ad7))
* **#666:** per-role voice modality negotiation — declaration-first, two-phase validation, OTEL stamps ([#670](https://github.com/langwatch/scenario/issues/670)) ([007a69f](https://github.com/langwatch/scenario/commit/007a69faff6f33b9b5a6e9d4f811e9e2d8c81fdd))
* **events:** support LANGWATCH_PROJECT_ID via X-Project-Id header ([#619](https://github.com/langwatch/scenario/issues/619)) ([7aec1c7](https://github.com/langwatch/scenario/commit/7aec1c7c88a08ee4d732609fa480489e100f22e5))
* **tracing:** stamp scenario SDK name+version as trace attributes ([#744](https://github.com/langwatch/scenario/issues/744)) ([#745](https://github.com/langwatch/scenario/issues/745)) ([43dd4fa](https://github.com/langwatch/scenario/commit/43dd4fae3b439561b9ff196a9c0297968c1ae607))
* **voice:** continuous ElevenLabs mic pump + is_connected guard ([#740](https://github.com/langwatch/scenario/issues/740) slice A) ([#741](https://github.com/langwatch/scenario/issues/741)) ([b6e7f93](https://github.com/langwatch/scenario/commit/b6e7f93c43fee650c0fe37f27153a4805f3e7eb8))
* **voice:** harvest voice result fields on exit paths + concrete typing ([#740](https://github.com/langwatch/scenario/issues/740) slice E) ([#742](https://github.com/langwatch/scenario/issues/742)) ([439b7be](https://github.com/langwatch/scenario/commit/439b7be5bb02c9fa9ebf56ef71f76537e043ffde))
* **voice:** instrument base + ElevenLabs adapter with LangWatch spans ([#777](https://github.com/langwatch/scenario/issues/777)) ([2b32872](https://github.com/langwatch/scenario/commit/2b32872aa57b13f80e6b063425efac38a0c7604b))
* **voice:** instrument Gemini Live adapter with LangWatch spans ([#780](https://github.com/langwatch/scenario/issues/780)) ([8ba8687](https://github.com/langwatch/scenario/commit/8ba8687cf38849074fe97a83a0ea4733cfdec09a))
* **voice:** instrument OpenAI Realtime adapter with LangWatch spans ([#782](https://github.com/langwatch/scenario/issues/782)) ([3152969](https://github.com/langwatch/scenario/commit/315296936f1d1465f97305431cdedba7730f9136))
* **voice:** instrument Pipecat adapter + background-loop spans ([#774](https://github.com/langwatch/scenario/issues/774)) ([67f71b1](https://github.com/langwatch/scenario/commit/67f71b1d30610e2da96396dea1e4c7f1a1355831))
* **voice:** instrument Pipecat adapter + background-loop spans ([#781](https://github.com/langwatch/scenario/issues/781)) ([67f71b1](https://github.com/langwatch/scenario/commit/67f71b1d30610e2da96396dea1e4c7f1a1355831))
* **voice:** instrument Twilio adapter with LangWatch spans ([#788](https://github.com/langwatch/scenario/issues/788)) ([8747eed](https://github.com/langwatch/scenario/commit/8747eed1a8e36db0dfba3ebd08359822fa6d1e52))
* **voice:** realtime_langwatch_session context manager for live OpenAI Realtime apps ([#673](https://github.com/langwatch/scenario/issues/673)) ([#676](https://github.com/langwatch/scenario/issues/676)) ([e89d00c](https://github.com/langwatch/scenario/commit/e89d00c344eeac18a8673eb974d905afa14014b4))


### Bug Fixes

* **#161:** re-parse criteria when LLM returns stringified JSON dict ([#552](https://github.com/langwatch/scenario/issues/552)) ([b819849](https://github.com/langwatch/scenario/commit/b8198493aa638f0c31821050d7d4502b08e5f88e))
* **#488:** log voice adapter and ffmpeg disconnect failures at WARNING ([#556](https://github.com/langwatch/scenario/issues/556)) ([86bf466](https://github.com/langwatch/scenario/commit/86bf4662c0a5f16ec23c25a11ea78368d39bff26))
* **#655:** replace brittle judge criteria with generic behavioral criteria in audio examples ([#679](https://github.com/langwatch/scenario/issues/679)) ([732d426](https://github.com/langwatch/scenario/commit/732d426ae4865c8027fb03182cf8211461c11514))
* **#664:** transcribe agent turns at runtime so the voice user simulator can read them ([#665](https://github.com/langwatch/scenario/issues/665)) ([4b99682](https://github.com/langwatch/scenario/commit/4b99682bee8ca6820537a100551ec83e97bcd89f))
* **#695:** twilio terminal sentinel on silent/tool-only stop (dead-recv-loop hang) ([#697](https://github.com/langwatch/scenario/issues/697)) ([e675224](https://github.com/langwatch/scenario/commit/e675224226974eeb69a0ddffee48d47cca35b77c))
* **python:** derive scenario.__version__ from package metadata ([#800](https://github.com/langwatch/scenario/issues/800)) ([0d505a7](https://github.com/langwatch/scenario/commit/0d505a7cfcc9467821ed61119f291944b626cc7f))
* **security:** bump pyjwt to 2.13.0 ([#677](https://github.com/langwatch/scenario/issues/677)) ([00807b7](https://github.com/langwatch/scenario/commit/00807b770ad997a12ca1c10418e409e6f0cdf44b))
* **security:** bump python/uv.lock security floors (cryptography, python-multipart, starlette, python-liquid, pydantic-settings) ([#685](https://github.com/langwatch/scenario/issues/685)) ([ee9a5d5](https://github.com/langwatch/scenario/commit/ee9a5d5f2d1c55b23e122dbdb138d82d38ab861c))
* **security:** raise esbuild, js-yaml, and dompurify override floors across JS workspaces ([#671](https://github.com/langwatch/scenario/issues/671)) ([c76bab2](https://github.com/langwatch/scenario/commit/c76bab247cd69395bcd55b85046dc4f17c783618))
* **security:** raise vite 8.x floor to &gt;=8.0.16 across scenario workspaces ([#709](https://github.com/langwatch/scenario/issues/709)) ([42d877e](https://github.com/langwatch/scenario/commit/42d877ed4b187b3a7478f38f6efdce932cb696d9))
* **voice/#491:** diagnose + resolve multi-turn [@e2e](https://github.com/e2e) suite-wedge + tighten VAD tests ([#694](https://github.com/langwatch/scenario/issues/694)) ([2dfc381](https://github.com/langwatch/scenario/commit/2dfc381df3c27f073706e5aed56d6852a9d8ebf0))
* **voice/#498:** surface recv-loop termination as attributable PipecatRecvError ([#692](https://github.com/langwatch/scenario/issues/692)) ([c1f552c](https://github.com/langwatch/scenario/commit/c1f552cac4845654a57b27c5f705f61c3a3951cc))
* **voice/#648:** terminal drain on non-audio completion (EL + WebSocket) ([#693](https://github.com/langwatch/scenario/issues/693)) ([c42320e](https://github.com/langwatch/scenario/commit/c42320e130ae3d0ea67a743ffea8195cc5f76825))
* **voice/#662:** guard [#662](https://github.com/langwatch/scenario/issues/662)'s response.create call sites against the active-response race (JS + PY) ([#669](https://github.com/langwatch/scenario/issues/669)) ([0968374](https://github.com/langwatch/scenario/commit/0968374e2232af05cffd32b87c00e341511b2723))
* **voice/ts:** explicit EL ConvAI turn-commit so scripted next-turn receive re-engages ([#596](https://github.com/langwatch/scenario/issues/596)) ([795ae8e](https://github.com/langwatch/scenario/commit/795ae8eb7e672e180fea6a657d472e566431883b))
* **voice:** guard response.create on active response in recv_audio ([#659](https://github.com/langwatch/scenario/issues/659)) ([5e844ea](https://github.com/langwatch/scenario/commit/5e844ea73f39473f39fe70516c53762437263be1))
* **voice:** hosted ElevenLabs single-exchange ceiling — docs + enriched timeout error ([#643](https://github.com/langwatch/scenario/issues/643)) ([aae16be](https://github.com/langwatch/scenario/commit/aae16beec4d5b74ee331c29ad960c43632434da0))
* **voice:** skip Twilio e2e fixtures on absent env, not fail ([#798](https://github.com/langwatch/scenario/issues/798)) ([4c883d0](https://github.com/langwatch/scenario/commit/4c883d00a4c1155feedeb8c8638b4ece30931613))
* **voice:** terminate wait=False test drain on end-of-turn, re-enable in CI ([#691](https://github.com/langwatch/scenario/issues/691)) ([022056d](https://github.com/langwatch/scenario/commit/022056dc3621412256904bc8ddca930baafb2033))


### Documentation

* **voice:** drop references to a docs/proposals tree that never landed ([#613](https://github.com/langwatch/scenario/issues/613)) ([#823](https://github.com/langwatch/scenario/issues/823)) ([0ef4314](https://github.com/langwatch/scenario/commit/0ef4314fef19d76013a3dbc56f7667b73a7a9dc9))

## [0.7.31](https://github.com/langwatch/scenario/compare/python/v0.7.30...python/v0.7.31) (2026-06-11)


### Features

* **voice/#597:** voice-mode user-simulator prompt — spoken sentences, not telegraphic ([#641](https://github.com/langwatch/scenario/issues/641)) ([3a7f660](https://github.com/langwatch/scenario/commit/3a7f660a14eec74af3728967fba8423fc04d93b2))


### Bug Fixes

* **#221:** return actual conversation in ScenarioResult.messages instead of judge context ([#553](https://github.com/langwatch/scenario/issues/553)) ([b32125f](https://github.com/langwatch/scenario/commit/b32125ffdd054e1f674a1dd2a656bdb4487b82c2))
* **#496:** stop str()-coercing multimodal content in OTel trace + red-team refusal detection ([#546](https://github.com/langwatch/scenario/issues/546)) ([83842e1](https://github.com/langwatch/scenario/commit/83842e1eb38c76cfff74e403780b1ea473bd0d68))
* **deps:** close 16 npm security alerts in scenario examples ([#637](https://github.com/langwatch/scenario/issues/637)) ([ced16fe](https://github.com/langwatch/scenario/commit/ced16fee797723c49c4a67036065c7ddafc47eed))
* **voice/#493:** keepalive-aware recv_audio — tolerate silent-but-pinging stretches ([#649](https://github.com/langwatch/scenario/issues/649)) ([1e6e1f3](https://github.com/langwatch/scenario/commit/1e6e1f376f413d6d9b319d5e0414d499c48c5176))
* **voice/#498:** surface attributable first-chunk timeout (phase + timeout + cause) ([#652](https://github.com/langwatch/scenario/issues/652)) ([02e3e3e](https://github.com/langwatch/scenario/commit/02e3e3e574dcc05eec4e74b6074757524cfc9987))
* **voice/#623:** reframe realtime agent audio turns so the voiced sim does not echo them ([#653](https://github.com/langwatch/scenario/issues/653)) ([9302877](https://github.com/langwatch/scenario/commit/9302877d9b98e6e5be25e85aee854151a958b28f))
* **voice:** surface tool-only realtime turns (no audio chunk) ([#647](https://github.com/langwatch/scenario/issues/647)) ([6041447](https://github.com/langwatch/scenario/commit/6041447b1740646c6543e951096f00031dd825dc))


### Miscellaneous

* **examples/voice/#486:** retire legacy gpt-4o-audio-preview surface, migrate supported audio examples to gpt-audio-mini ([#612](https://github.com/langwatch/scenario/issues/612)) ([1ebdd1c](https://github.com/langwatch/scenario/commit/1ebdd1ce2782c95cf2b41fcc16b405804b1f5a10))

## [0.7.30](https://github.com/langwatch/scenario/compare/python/v0.7.29...python/v0.7.30) (2026-06-10)


### Bug Fixes

* **voice+judge:** surface dropped model tool calls ([#630](https://github.com/langwatch/scenario/issues/630) + [#631](https://github.com/langwatch/scenario/issues/631)) ([#635](https://github.com/langwatch/scenario/issues/635)) ([de60f82](https://github.com/langwatch/scenario/commit/de60f82c2dadc20d2081bf4f3cbbd3c332442070))

## [0.7.29](https://github.com/langwatch/scenario/compare/python/v0.7.28...python/v0.7.29) (2026-06-09)


### Features

* **voice:** agent-initiated turns + echo-safe agent-transcript surfacing ([#621](https://github.com/langwatch/scenario/issues/621)) ([#622](https://github.com/langwatch/scenario/issues/622)) ([bc060b2](https://github.com/langwatch/scenario/commit/bc060b20bead66b80117d0132eb1632ae4c545d8))


### Bug Fixes

* **deps:** close scenario python aiohttp and starlette security alerts ([#625](https://github.com/langwatch/scenario/issues/625)) ([a32568b](https://github.com/langwatch/scenario/commit/a32568b359d27d5d7e1c2447445c8b8c1ede5b44))

## [0.7.28](https://github.com/langwatch/scenario/compare/python/v0.7.27...python/v0.7.28) (2026-06-05)


### Features

* **#318:** add context param to JudgmentRequest for extra judge evaluation input ([#554](https://github.com/langwatch/scenario/issues/554)) ([1947824](https://github.com/langwatch/scenario/commit/1947824f179da1176664a843039ba8bd64e7a5fe))


### Bug Fixes

* **#191:** rename --debug to --scenario-debug in pytest plugin to avoid file-overwrite ([095360e](https://github.com/langwatch/scenario/commit/095360e68c96ef579de50c127a8112a3110c55ff)), closes [#191](https://github.com/langwatch/scenario/issues/191)
* **#191:** rename --debug to --scenario-debug in pytest plugin to prevent file overwrite ([#551](https://github.com/langwatch/scenario/issues/551)) ([095360e](https://github.com/langwatch/scenario/commit/095360e68c96ef579de50c127a8112a3110c55ff))
* **#454:** add liveness check + auto-restart to requires_pipecat_bot fixture ([#557](https://github.com/langwatch/scenario/issues/557)) ([a9bb3f9](https://github.com/langwatch/scenario/commit/a9bb3f9cbeea1b8b87e015b2039dc310d9151c13))
* **#454:** add liveness check and auto-restart to requires_pipecat_bot fixture ([a9bb3f9](https://github.com/langwatch/scenario/commit/a9bb3f9cbeea1b8b87e015b2039dc310d9151c13))
* **#500:** include exception type name when str(e) is empty in _call_agent re-raise ([#547](https://github.com/langwatch/scenario/issues/547)) ([acfbda9](https://github.com/langwatch/scenario/commit/acfbda9c7d1f8e82678e868f20d9f0c2c4acbe25)), closes [#500](https://github.com/langwatch/scenario/issues/500)
* **#501:** set PYTHONUNBUFFERED=1 on pipecat bot subprocess to prevent log loss on crash ([#548](https://github.com/langwatch/scenario/issues/548)) ([a56720d](https://github.com/langwatch/scenario/commit/a56720d655cb7617a7c922a213e3fb74a57d158d)), closes [#501](https://github.com/langwatch/scenario/issues/501)
* **#502/#493:** raise VoiceAgentAdapter.response_timeout default to 60s ([38172ee](https://github.com/langwatch/scenario/commit/38172ee2e42dfe4f2db486683762287cbc3ab424))
* **#502:** raise VoiceAgentAdapter.response_timeout default from 30s to 60s ([#558](https://github.com/langwatch/scenario/issues/558)) ([38172ee](https://github.com/langwatch/scenario/commit/38172ee2e42dfe4f2db486683762287cbc3ab424))
* **executor:** suppress pydantic warnings during agent await, not just creation ([#541](https://github.com/langwatch/scenario/issues/541)) ([9e55f7a](https://github.com/langwatch/scenario/commit/9e55f7a0da0c0260df34d91465c702eef924c25e))
* **voice/#350:** post-merge cleanup — capability AC, disconnect logging, doc drift, e2e wedge ([#492](https://github.com/langwatch/scenario/issues/492)) ([71dd5ed](https://github.com/langwatch/scenario/commit/71dd5eda08516c3e0fe1927043ac33f4a4762bf5))
* **voice/#602:** migrate OpenAIRealtimeAgentAdapter to GA Realtime wire protocol ([#604](https://github.com/langwatch/scenario/issues/604)) ([3765f3c](https://github.com/langwatch/scenario/commit/3765f3c5a6eeeee5c7598c1c90bdd35233a2ae4d))
* **voice:** tolerate empty-content user/system turns in snapshot emitter ([#600](https://github.com/langwatch/scenario/issues/600)) ([#603](https://github.com/langwatch/scenario/issues/603)) ([0f5555d](https://github.com/langwatch/scenario/commit/0f5555d879a13f46e0c72f28d5754e6fe0c1dffc))


### Miscellaneous

* **#489:** drop stale Python 3.8/3.9 classifiers from pyproject.toml ([#555](https://github.com/langwatch/scenario/issues/555)) ([eb33452](https://github.com/langwatch/scenario/commit/eb334526cdd5cf9db0c4c00b0c84552e45c33ab5))
* main-side cleanup — docs + spec + python/TS parity ([#586](https://github.com/langwatch/scenario/issues/586)) ([371f94c](https://github.com/langwatch/scenario/commit/371f94cd20998004398fa19d663254cb9aace8d8))
* scrub vestigial AC-reference tags from code + specs ([#594](https://github.com/langwatch/scenario/issues/594)) ([f8c5621](https://github.com/langwatch/scenario/commit/f8c56219022ef2e58da004206783066454bbbcdf))
* scrub vestigial AC-reference tags, keep descriptions ([f8c5621](https://github.com/langwatch/scenario/commit/f8c56219022ef2e58da004206783066454bbbcdf))


### Documentation

* **voice/#606:** document STT/TTS model choices as deliberate current-gen ([#610](https://github.com/langwatch/scenario/issues/610)) ([6211df3](https://github.com/langwatch/scenario/commit/6211df3c1386520a59de165f5a7ccd57d6a8eaf2))

## [0.7.27](https://github.com/langwatch/scenario/compare/python/v0.7.26...python/v0.7.27) (2026-05-21)


### Features

* **#350:** voice agents — first-class voice in scenario.run() ([#355](https://github.com/langwatch/scenario/issues/355)) ([128ac94](https://github.com/langwatch/scenario/commit/128ac947d7c3412b57acb6d15358e96b0af4a1ad))
* **#452:** voice docs surface — legacy deprecation + new section scaffold ([#456](https://github.com/langwatch/scenario/issues/456)) ([1b07abb](https://github.com/langwatch/scenario/commit/1b07abbfaf503408368f4f82b8ab8319cbfd366a))
* add GOAT strategy with dynamic technique selection for RedTeamAgent ([#346](https://github.com/langwatch/scenario/issues/346)) ([2896c97](https://github.com/langwatch/scenario/commit/2896c97e9a534a9ff1817904053a6af4f1ad06a4))
* **ci/#364:** add pr-auto-approve.yml as passive observer (PR [#1](https://github.com/langwatch/scenario/issues/1) of 4) ([#485](https://github.com/langwatch/scenario/issues/485)) ([4d84597](https://github.com/langwatch/scenario/commit/4d8459710e566ac90ad731164a4506f6d81365eb))
* **red-team:** zero-friction report dashboard — auto-save + `scenario redteam-report` CLI ([2896c97](https://github.com/langwatch/scenario/commit/2896c97e9a534a9ff1817904053a6af4f1ad06a4))


### Bug Fixes

* **deps:** bump filelock to &gt;=3.20.3 for TOCTOU/symlink CVEs ([#481](https://github.com/langwatch/scenario/issues/481)) ([479ec82](https://github.com/langwatch/scenario/commit/479ec8218afcc2f92632dbdce4b71e963fcf953b))
* **deps:** bump pytest to &gt;=9.0.3 for CVE-2025-71176 ([#479](https://github.com/langwatch/scenario/issues/479)) ([4f4ffd4](https://github.com/langwatch/scenario/commit/4f4ffd4bdbe829dd06e534c69e1ee7be25164917))
* **deps:** bump python-liquid to &gt;=2.2.0 for high severity CVE ([#459](https://github.com/langwatch/scenario/issues/459)) ([60bad76](https://github.com/langwatch/scenario/commit/60bad7633208bb72056408bf3b6c0b9824c21915))
* **deps:** bump urllib3 to &gt;=2.7.0 for high severity CVEs ([#457](https://github.com/langwatch/scenario/issues/457)) ([50c3cea](https://github.com/langwatch/scenario/commit/50c3cea6acdefaf65b9b84a925db41a206b15cce))
* **deps:** bump virtualenv to &gt;=20.36.1 for CVE-2026-22702 ([#483](https://github.com/langwatch/scenario/issues/483)) ([8f10690](https://github.com/langwatch/scenario/commit/8f1069002fa968e9ce17874bbb15b86e24714228))
* **deps:** override minimatch to &gt;=9.0.6 (CVE-2026-26996) ([#395](https://github.com/langwatch/scenario/issues/395)) ([ceb0b59](https://github.com/langwatch/scenario/commit/ceb0b59e6a96fe27adf865f03aa1de8a9ea03357))
* **deps:** resolve 4 high-severity Dependabot security alerts ([#393](https://github.com/langwatch/scenario/issues/393)) ([97f257d](https://github.com/langwatch/scenario/commit/97f257ddc30a6bd7a9cca65e2e62e0ed0c688085))
* **docs:** exclude scenario.report.app from pdoc to unblock Publish Docs ([#388](https://github.com/langwatch/scenario/issues/388)) ([3736c87](https://github.com/langwatch/scenario/commit/3736c871d74bef4c81b696882786e84e23cf86e8))
* **examples:** stabilize custom LLM judge criteria matching ([#396](https://github.com/langwatch/scenario/issues/396)) ([f4b536c](https://github.com/langwatch/scenario/commit/f4b536cf12a6d525b487c672f9451390e13957c7))
* **examples:** stabilize vegetarian-agent parallel tests on python-ci ([#389](https://github.com/langwatch/scenario/issues/389)) ([e40eee3](https://github.com/langwatch/scenario/commit/e40eee3276bbe967ab4ac465b3cd9048f74c8421))
* **examples:** strengthen vegetarian-agent prompt to stabilize parallel tests ([e40eee3](https://github.com/langwatch/scenario/commit/e40eee3276bbe967ab4ac465b3cd9048f74c8421))
* **examples:** use positional index matching in custom judge examples ([f4b536c](https://github.com/langwatch/scenario/commit/f4b536cf12a6d525b487c672f9451390e13957c7))
* **judge:** harden forceVerdict so discovery tools cannot leak (JS + Python) ([#377](https://github.com/langwatch/scenario/issues/377)) ([0e2859f](https://github.com/langwatch/scenario/commit/0e2859f5ec1c171fa3d3d6f89b7d59555be6b95b))
* **red-team:** annotate H_attacker when post-hoc injection fires ([#326](https://github.com/langwatch/scenario/issues/326), [#334](https://github.com/langwatch/scenario/issues/334)) ([2896c97](https://github.com/langwatch/scenario/commit/2896c97e9a534a9ff1817904053a6af4f1ad06a4))
* **security:** bump litellm to fix 4 high-severity CVEs ([#411](https://github.com/langwatch/scenario/issues/411)) ([f6ff8a3](https://github.com/langwatch/scenario/commit/f6ff8a3b4e4d34df6d9a6b72c0a69afa8daaea3b))
* **security:** patch CVE-2026-27903 in minimatch ([#398](https://github.com/langwatch/scenario/issues/398)) ([b61cc60](https://github.com/langwatch/scenario/commit/b61cc6005645b7703788c02c6cb4d134559e339b))
* **security:** patch flatted prototype pollution via parse() ([#421](https://github.com/langwatch/scenario/issues/421)) ([3a20e6c](https://github.com/langwatch/scenario/commit/3a20e6c57bb81583144cb643d3fcac390f66af3b))
* **security:** patch glob CLI command injection in lovable_clone npm lockfile ([#413](https://github.com/langwatch/scenario/issues/413)) ([d1b3297](https://github.com/langwatch/scenario/commit/d1b3297c47e28dfac2b1940c24223a3e32ec89ba))
* **security:** patch glob CLI command injection in lovable_clone template npm lockfile ([d1b3297](https://github.com/langwatch/scenario/commit/d1b3297c47e28dfac2b1940c24223a3e32ec89ba))
* **security:** patch picomatch ReDoS in lovable_clone npm lockfile ([#409](https://github.com/langwatch/scenario/issues/409)) ([70a5ff9](https://github.com/langwatch/scenario/commit/70a5ff9e5ecfddc7c20eeb62cab7e8fa77240017))
* **security:** patch react-router XSS and open redirect CVEs ([#418](https://github.com/langwatch/scenario/issues/418)) ([2b6797a](https://github.com/langwatch/scenario/commit/2b6797acd9063adb71b6d6ea80070aaf17431bb6))
* **security:** patch rollup arbitrary file write via path traversal ([#399](https://github.com/langwatch/scenario/issues/399)) ([55a0259](https://github.com/langwatch/scenario/commit/55a02598ad8d245dfac159357b17c8d89192b824))
* **security:** patch rollup path traversal CVE (&gt;= 4.0.0, &lt; 4.59.0) ([55a0259](https://github.com/langwatch/scenario/commit/55a02598ad8d245dfac159357b17c8d89192b824))
* **security:** upgrade aiohttp to fix zip bomb and other CVEs ([#417](https://github.com/langwatch/scenario/issues/417)) ([a747624](https://github.com/langwatch/scenario/commit/a747624520eb9e6370a3e596baadba2610ef08f6))
* **security:** upgrade black to fix arbitrary file write CVE ([#403](https://github.com/langwatch/scenario/issues/403)) ([6583942](https://github.com/langwatch/scenario/commit/65839421f3bc2aa1162c9c122f3015caa4794331))
* **security:** upgrade black to fix arbitrary file write via cache file name ([6583942](https://github.com/langwatch/scenario/commit/65839421f3bc2aa1162c9c122f3015caa4794331))
* **security:** upgrade mcp Python SDK to fix DoS and DNS rebinding CVEs ([#406](https://github.com/langwatch/scenario/issues/406)) ([25e2e1c](https://github.com/langwatch/scenario/commit/25e2e1ca56fb860f1ec4b436f95b44f4b6ba51ac))
* **security:** upgrade pyasn1 to fix DoS via unbounded recursion ([2880a73](https://github.com/langwatch/scenario/commit/2880a73233d0fd5d7c6445d5bfaa5bb84048e8d9))
* **security:** upgrade pyasn1 to fix DoS vulnerabilities ([#401](https://github.com/langwatch/scenario/issues/401)) ([2880a73](https://github.com/langwatch/scenario/commit/2880a73233d0fd5d7c6445d5bfaa5bb84048e8d9))
* **security:** upgrade pydantic-ai to fix SSRF vulnerability ([#405](https://github.com/langwatch/scenario/issues/405)) ([f7ec414](https://github.com/langwatch/scenario/commit/f7ec414375ca165c62bf231f6aa0e988b3140d84))
* **security:** upgrade python-multipart to fix arbitrary file write CVE ([#407](https://github.com/langwatch/scenario/issues/407)) ([1f2bb80](https://github.com/langwatch/scenario/commit/1f2bb80e4fdf70fa600f09c23f30fed01995f3d1))
* **security:** upgrade starlette to fix DoS via Range header merging ([#402](https://github.com/langwatch/scenario/issues/402)) ([11135a7](https://github.com/langwatch/scenario/commit/11135a780521fc169211665102d1bf3e6766706e))
* **security:** upgrade urllib3 to fix decompression bomb CVEs ([#404](https://github.com/langwatch/scenario/issues/404)) ([1b00ea2](https://github.com/langwatch/scenario/commit/1b00ea2bbafc387eeda7cd9f04e3c7274ac27772))
* **voice:** render audio messages cleanly in the terminal ([#497](https://github.com/langwatch/scenario/issues/497)) ([bb4ff9b](https://github.com/langwatch/scenario/commit/bb4ff9bb13c041050a87ff4618a2f8476ee219dd))
* **voice:** stub bot barge-in cancelled STT mid-pipeline, dropping user transcripts ([#499](https://github.com/langwatch/scenario/issues/499)) ([5cb3596](https://github.com/langwatch/scenario/commit/5cb35960cd294c8b1e3c867dbccadf86205af891))


### Miscellaneous

* **deps-dev:** bump vite, @vitejs/plugin-react-swc and lovable-tagger ([e43f938](https://github.com/langwatch/scenario/commit/e43f9386b8122de9f0c077b473083bdb3c9f9478))
* **deps-dev:** bump vite, @vitejs/plugin-react-swc and lovable-tagger in /python/examples/lovable_clone/template ([#429](https://github.com/langwatch/scenario/issues/429)) ([e43f938](https://github.com/langwatch/scenario/commit/e43f9386b8122de9f0c077b473083bdb3c9f9478))
* **deps:** bump black from 25.1.0 to 26.3.1 in /python ([#431](https://github.com/langwatch/scenario/issues/431)) ([07db40a](https://github.com/langwatch/scenario/commit/07db40a07cd53c5b6aa15c4bb0c36b9fa06db164))
* **deps:** bump gitpython from 3.1.49 to 3.1.50 in /python ([#447](https://github.com/langwatch/scenario/issues/447)) ([3fcd1fa](https://github.com/langwatch/scenario/commit/3fcd1fa5eadb77b9dad5c055cdd6047f3639647a))
* **deps:** bump mako from 1.3.10 to 1.3.12 in /python ([#448](https://github.com/langwatch/scenario/issues/448)) ([ab4d576](https://github.com/langwatch/scenario/commit/ab4d5764aaadb87b73182287d4232750ca4fbebb))
* **deps:** bump protobuf from 5.29.5 to 5.29.6 in /python ([#433](https://github.com/langwatch/scenario/issues/433)) ([6ea6ed7](https://github.com/langwatch/scenario/commit/6ea6ed79e175df6458943a22e66976315fa2f720))
* **deps:** bump pyasn1 from 0.6.1 to 0.6.3 in /python ([#432](https://github.com/langwatch/scenario/issues/432)) ([ee837e7](https://github.com/langwatch/scenario/commit/ee837e7ac87ddc6ecada5651db5a5caf53cd0236))
* **deps:** bump python-multipart from 0.0.20 to 0.0.26 in /python ([#430](https://github.com/langwatch/scenario/issues/430)) ([0b29bbb](https://github.com/langwatch/scenario/commit/0b29bbbb18b833d3fe5bee8de3d80de8b9ebe69c))
* **deps:** bump python-multipart from 0.0.26 to 0.0.27 in /python ([#449](https://github.com/langwatch/scenario/issues/449)) ([e5467b3](https://github.com/langwatch/scenario/commit/e5467b366870bb6d368ec093dd910292477e2934))
* **deps:** bump starlette from 0.47.0 to 0.49.1 in /python ([#434](https://github.com/langwatch/scenario/issues/434)) ([5263fed](https://github.com/langwatch/scenario/commit/5263fed39b4a8c8404ca1f6581352d6f7921f682))
* **deps:** bump urllib3 from 1.26.20 to 2.6.3 in /python ([#435](https://github.com/langwatch/scenario/issues/435)) ([1793d64](https://github.com/langwatch/scenario/commit/1793d6463cf6298d45aaba082171cd900bb49037))

## [0.7.26](https://github.com/langwatch/scenario/compare/python/v0.7.25...python/v0.7.26) (2026-04-28)


### Bug Fixes

* **events:** dual-emit auth + graceful empty-key handling in Python EventReporter ([#383](https://github.com/langwatch/scenario/issues/383)) ([f9a87aa](https://github.com/langwatch/scenario/commit/f9a87aada92017be01122ff2884cdd99b270e464))

## [0.7.25](https://github.com/langwatch/scenario/compare/python/v0.7.24...python/v0.7.25) (2026-04-23)


### Miscellaneous

* relicense from AGPLv3 to Apache 2.0 ([66ad733](https://github.com/langwatch/scenario/commit/66ad73312c805c320232059635bab5cbc3c75be1))
* relicense to Apache 2.0 ([#378](https://github.com/langwatch/scenario/issues/378)) ([66ad733](https://github.com/langwatch/scenario/commit/66ad73312c805c320232059635bab5cbc3c75be1))

## [0.7.24](https://github.com/langwatch/scenario/compare/python/v0.7.23...python/v0.7.24) (2026-04-18)


### Features

* add GOAT strategy with dynamic technique selection for RedTeamAgent ([#306](https://github.com/langwatch/scenario/issues/306)) ([e62c292](https://github.com/langwatch/scenario/commit/e62c292dbb46bbc6a7afd312604746541b02e84f))
* **python:** add async-native scenario.arun for loop-bound resources ([#369](https://github.com/langwatch/scenario/issues/369)) ([a797773](https://github.com/langwatch/scenario/commit/a79777353dcfd3a44648f329ed75cf1321ccdd13))

## [0.7.23](https://github.com/langwatch/scenario/compare/python/v0.7.22...python/v0.7.23) (2026-04-08)


### Bug Fixes

* force verdict on judge discovery exhaustion instead of hard-failing ([#315](https://github.com/langwatch/scenario/issues/315)) ([197f567](https://github.com/langwatch/scenario/commit/197f5673cfa4147c10b368ae095842b043026d8c))
* judge off-by-one, auto-run on script exhaustion, assertion criteria, marathon_script cleanup ([#289](https://github.com/langwatch/scenario/issues/289)) ([91f76d1](https://github.com/langwatch/scenario/commit/91f76d128a5d8c0cbe5c6b00337f279b4890ea57))

## [0.7.22](https://github.com/langwatch/scenario/compare/python/v0.7.21...python/v0.7.22) (2026-03-22)


### Features

* add scenario role and run_id attributes to agent spans ([#294](https://github.com/langwatch/scenario/issues/294)) ([d7e31cc](https://github.com/langwatch/scenario/commit/d7e31cc2db91be9594bec0c4c111ed9e7ddf5fe0))

## [0.7.21](https://github.com/langwatch/scenario/compare/python/v0.7.20...python/v0.7.21) (2026-03-13)


### Features

* dual conversation histories for RedTeamAgent ([#282](https://github.com/langwatch/scenario/issues/282)) ([fa45876](https://github.com/langwatch/scenario/commit/fa458760e73ac03061a7210b43f2bc0e1602be70))


### Bug Fixes

* resolve CI flaky tests ([#277](https://github.com/langwatch/scenario/issues/277)) ([de1a00b](https://github.com/langwatch/scenario/commit/de1a00bb6db5c87c98664f7748c95c949fe11997))

## [0.7.20](https://github.com/langwatch/scenario/compare/python/v0.7.19...python/v0.7.20) (2026-03-10)


### Features

* backtracking on hard refusals for RedTeamAgent ([#270](https://github.com/langwatch/scenario/issues/270)) ([62190a0](https://github.com/langwatch/scenario/commit/62190a0bd8dcf1314a148f25b60c8816af95561b))


### Bug Fixes

* align red teaming nomenclature between TypeScript and Python ([62190a0](https://github.com/langwatch/scenario/commit/62190a0bd8dcf1314a148f25b60c8816af95561b))
* resolve CI test failures blocking JS publish ([#275](https://github.com/langwatch/scenario/issues/275)) ([049a13b](https://github.com/langwatch/scenario/commit/049a13b7ae03e5985dc01d64ebd1b1c37999dfba))

## [0.7.19](https://github.com/langwatch/scenario/compare/python/v0.7.18...python/v0.7.19) (2026-03-07)


### Features

* add langwatch.origin="simulation" span attribute ([#264](https://github.com/langwatch/scenario/issues/264)) ([30fbdf0](https://github.com/langwatch/scenario/commit/30fbdf006c688ce43db1ad61e678fb0e28578266))


### Miscellaneous

* change license from MIT to AGPLv3 ([#258](https://github.com/langwatch/scenario/issues/258)) ([d3ac921](https://github.com/langwatch/scenario/commit/d3ac9213c0a1406aab630c3a034b2dcbb2166976))

## [0.7.18](https://github.com/langwatch/scenario/compare/python/v0.7.17...python/v0.7.18) (2026-03-05)


### Bug Fixes

* allow judge discovery tools before forced verdict on large traces ([#251](https://github.com/langwatch/scenario/issues/251)) ([3c32b01](https://github.com/langwatch/scenario/commit/3c32b0181d550e363d42438051bd48b8e4dd7880))
* resolve pyright type errors in judge discovery integration test ([96e385b](https://github.com/langwatch/scenario/commit/96e385b4cb497e8ea4e172d9c598a86b75f8671c))

## [0.7.17](https://github.com/langwatch/scenario/compare/python/v0.7.16...python/v0.7.17) (2026-03-03)


### Features

* add extensible metadata support to ScenarioConfig ([#228](https://github.com/langwatch/scenario/issues/228)) ([36c2179](https://github.com/langwatch/scenario/commit/36c21790ff252a6f77a3251f16ff644d9cb5b11f))
* add extensible metadata support to ScenarioConfig ([#234](https://github.com/langwatch/scenario/issues/234)) ([36c2179](https://github.com/langwatch/scenario/commit/36c21790ff252a6f77a3251f16ff644d9cb5b11f))
* lazy observability init with configurable span filtering (TypeScript + Python) ([#237](https://github.com/langwatch/scenario/issues/237)) ([8b02161](https://github.com/langwatch/scenario/commit/8b02161f22c343631be71f9061e3f4e149e5e0b5))
* progressive trace discovery for Python SDK + span ID improvements (both languages) ([#242](https://github.com/langwatch/scenario/issues/242)) ([716c8b7](https://github.com/langwatch/scenario/commit/716c8b71215f12e8548f642e4e99c9c8054d1e72))


### Bug Fixes

* add flaky markers to all LLM-calling example tests ([#244](https://github.com/langwatch/scenario/issues/244)) ([72c6a88](https://github.com/langwatch/scenario/commit/72c6a888fd5812936e73c3f983799693ba68881a))


### Miscellaneous

* switch gpt-4.1 to gpt-4.1-mini to reduce costs ([bcf5365](https://github.com/langwatch/scenario/commit/bcf53655eff3f60f7143ac63cdb072dc676cb2cc))
* switch gpt-4.1 to gpt-5-mini to reduce costs ([#231](https://github.com/langwatch/scenario/issues/231)) ([bcf5365](https://github.com/langwatch/scenario/commit/bcf53655eff3f60f7143ac63cdb072dc676cb2cc))


### Documentation

* add custom judge documentation ([#227](https://github.com/langwatch/scenario/issues/227)) ([0b02068](https://github.com/langwatch/scenario/commit/0b02068b78c22c12db61e08631a8937bbc54ef19))

## [0.7.16](https://github.com/langwatch/scenario/compare/python/v0.7.15...python/v0.7.16) (2026-02-18)


### Features

* inline criteria on scenario.judge() script steps ([#223](https://github.com/langwatch/scenario/issues/223)) ([84767fa](https://github.com/langwatch/scenario/commit/84767fae39b47c9a91e6659497271b470374a318))

## [0.7.15](https://github.com/langwatch/scenario/compare/python/v0.7.14...python/v0.7.15) (2026-01-13)


### Features

* **python:** add span-based evaluation for judge agent ([#188](https://github.com/langwatch/scenario/issues/188)) ([59352ec](https://github.com/langwatch/scenario/commit/59352ec0e36faf2efb3239fde4082d0ee0d80168))
* **realtime:** add LangWatch Scenario expert voice agent demo ([#160](https://github.com/langwatch/scenario/issues/160)) ([8f67f24](https://github.com/langwatch/scenario/commit/8f67f24985cc337bb23a27423e5df277bb677994))


### Miscellaneous

* metadata ([#197](https://github.com/langwatch/scenario/issues/197)) ([bbde20b](https://github.com/langwatch/scenario/commit/bbde20bf9448f71ddbb811ff3cf4ed3014895dd4))


### Code Refactoring

* use SDK constants for thread ID attribute ([#195](https://github.com/langwatch/scenario/issues/195)) ([c621340](https://github.com/langwatch/scenario/commit/c621340ea90e7456887108f1c344a6128c97af6b))

## [0.7.14](https://github.com/langwatch/scenario/compare/python/v0.7.13...python/v0.7.14) (2025-10-21)


### Bug Fixes

* gemini judge not working ([#152](https://github.com/langwatch/scenario/issues/152)) ([61bff5e](https://github.com/langwatch/scenario/commit/61bff5ef124886bf83309ac0bb7f8358a790f364))


### Documentation

* add other python examples ([#148](https://github.com/langwatch/scenario/issues/148)) ([253bb35](https://github.com/langwatch/scenario/commit/253bb35f0b744ab203cdb92eb03fe5bf8603d456))

## [0.7.13](https://github.com/langwatch/scenario/compare/python/v0.7.12...python/v0.7.13) (2025-10-09)


### Bug Fixes

* extra params bug ([#143](https://github.com/langwatch/scenario/issues/143)) ([d9fb441](https://github.com/langwatch/scenario/commit/d9fb441e5bb3d9bff9bbda44c4e258e552e01c15))
* update mocking examples ([#133](https://github.com/langwatch/scenario/issues/133)) ([95cb4e0](https://github.com/langwatch/scenario/commit/95cb4e09ff4a8b8ac895486a9f0f0f4345771054))


### Miscellaneous

* add black box testing examples ([#137](https://github.com/langwatch/scenario/issues/137)) ([87fec91](https://github.com/langwatch/scenario/commit/87fec9114b17f5c4b27f054e7adc074de8b761f3))

## [0.7.12](https://github.com/langwatch/scenario/compare/python/v0.7.11...python/v0.7.12) (2025-10-08)


### Features

* allow extras for model config ([#138](https://github.com/langwatch/scenario/issues/138)) ([3f23415](https://github.com/langwatch/scenario/commit/3f2341574ccfe05f9b18e5110fcea9a1817033e5))

## [0.7.11](https://github.com/langwatch/scenario/compare/python/v0.7.10...python/v0.7.11) (2025-09-15)


### Bug Fixes

* not opening browser window if ScenarioConfig() was not used before ([7175537](https://github.com/langwatch/scenario/commit/71755372157a439a9b120f988d61c284ab5cb821))

## [0.7.10](https://github.com/langwatch/scenario/compare/python/v0.7.9...python/v0.7.10) (2025-09-05)


### Features

* add langwatch tracing for scenarios python ([#129](https://github.com/langwatch/scenario/issues/129)) ([a349c83](https://github.com/langwatch/scenario/commit/a349c83792140b6fc2e81518fb9567350701b1a4))

## [0.7.9](https://github.com/langwatch/scenario/compare/python/v0.7.8...python/v0.7.9) (2025-08-29)


### Features

* open browser automatically on langwatch page for following scenario runs + improve console output to be less over the top + ksuid instead of uuids ([#122](https://github.com/langwatch/scenario/issues/122)) ([9216833](https://github.com/langwatch/scenario/commit/9216833c30db79b0e5a9ae29a16e481e30165353))


### Bug Fixes

* consider inconclusive criteria as failure ([#125](https://github.com/langwatch/scenario/issues/125)) ([5f93d33](https://github.com/langwatch/scenario/commit/5f93d3307c3f3483ba5161e00f9065826782a283))
* documentation links ([#106](https://github.com/langwatch/scenario/issues/106)) ([24806f8](https://github.com/langwatch/scenario/commit/24806f8dc14d602752159421c014547e51f777a5))
* stop capturing errors, rethrow for much better debuggability ([#113](https://github.com/langwatch/scenario/issues/113)) ([a300ce4](https://github.com/langwatch/scenario/commit/a300ce470db6894ce20549893ac9ac2f56808e2b))


### Documentation

* examples improvements and language selection ([#114](https://github.com/langwatch/scenario/issues/114)) ([49f6522](https://github.com/langwatch/scenario/commit/49f65229802217504cfc1f613c0016a2beeb96cb))

## [0.7.8](https://github.com/langwatch/scenario/compare/python/v0.7.7...python/v0.7.8) (2025-07-10)


### Features

* update python configure to accept api_base ([#97](https://github.com/langwatch/scenario/issues/97)) ([4418a0c](https://github.com/langwatch/scenario/commit/4418a0c73687fb437791e8994320d01f76f47383))


### Miscellaneous

* tool call docs ([#87](https://github.com/langwatch/scenario/issues/87)) ([e8ad793](https://github.com/langwatch/scenario/commit/e8ad793a3106e9578180084a46bcb616f1bdd15b))

## [0.7.7](https://github.com/langwatch/scenario/compare/python/v0.7.6...python/v0.7.7) (2025-07-07)


### Features

* better reporting python ([#44](https://github.com/langwatch/scenario/issues/44)) ([e41413b](https://github.com/langwatch/scenario/commit/e41413b5407d5e48e70825de4c38dbfb2600ef70))


### Bug Fixes

* get reporter to work and with default ([#96](https://github.com/langwatch/scenario/issues/96)) ([4109a51](https://github.com/langwatch/scenario/commit/4109a51ef9b4b578f4a63cce19959645d6887f94))

## [0.7.6](https://github.com/langwatch/scenario/compare/python/v0.7.5...python/v0.7.6) (2025-06-26)


### Bug Fixes

* update docs ([#70](https://github.com/langwatch/scenario/issues/70)) ([0990b1f](https://github.com/langwatch/scenario/commit/0990b1fcfc652171dd0b9b7bc25a4d61c7fc8121))

## [0.7.5](https://github.com/langwatch/scenario/compare/python/v0.7.4...python/v0.7.5) (2025-06-26)


### Features

* add set id support to python ([#27](https://github.com/langwatch/scenario/issues/27)) ([32637cb](https://github.com/langwatch/scenario/commit/32637cb847fec4c52d39f0250aaeee496a24b3b6))
* easy publish ([#16](https://github.com/langwatch/scenario/issues/16)) ([4a41816](https://github.com/langwatch/scenario/commit/4a41816ea5b97f9dc19e9a69fac524d39092011f))
* make messages passed around a bit more forgiving, to not break at reporting level, and ignore pydantic warnings on conversions that actually work fine ([b50c716](https://github.com/langwatch/scenario/commit/b50c716758229e3e1478f941588c1540772767af))
* run unit tests before publish ([0044d4d](https://github.com/langwatch/scenario/commit/0044d4da722adf72d72dd4a4465cc5b886229988))


### Bug Fixes

* add missing python-dateutil dependency, necessary for generated api calls ([915d1b3](https://github.com/langwatch/scenario/commit/915d1b34e0008dcac2d620033a6fcecd0f12408c))
* endpoint typo fixes ([#41](https://github.com/langwatch/scenario/issues/41)) ([71a9369](https://github.com/langwatch/scenario/commit/71a93691cbe9244b339e9bd481eeea9412bcf8ad))
* fix commitizen version ([bd71534](https://github.com/langwatch/scenario/commit/bd71534ee228644bf79ea1efb366f5515c1ae03b))
* fix having backslash on f-string which doesn't compile sometimes ([3d6bad7](https://github.com/langwatch/scenario/commit/3d6bad7595407725d330cc7cfe2e8ee50d112851))
* little nudge for gpt-4.1 stop following up as the assistant ([ee035c0](https://github.com/langwatch/scenario/commit/ee035c0399a38cd7150168048db352f39ea0b61b))
* message snapshot run id ([#14](https://github.com/langwatch/scenario/issues/14)) ([d01b4c8](https://github.com/langwatch/scenario/commit/d01b4c84e2a001e61169442558efa3d3d63e0bff))
* pdocs reference generation ([#25](https://github.com/langwatch/scenario/issues/25)) ([546acd7](https://github.com/langwatch/scenario/commit/546acd73d143e968ffbd3247f03627cc68077892))
* tool call messages ([#20](https://github.com/langwatch/scenario/issues/20)) ([a1417b8](https://github.com/langwatch/scenario/commit/a1417b85c00670e71ad89e201bb96c0416d7b762))


### Miscellaneous

* finish monorepo migration ([#12](https://github.com/langwatch/scenario/issues/12)) ([8cff71e](https://github.com/langwatch/scenario/commit/8cff71e6c98f72b760603e6ddd6275882f2d9540))
* match endpoint naming and behaviour with js library and other langwatch sdk ([#15](https://github.com/langwatch/scenario/issues/15)) ([a1f55b1](https://github.com/langwatch/scenario/commit/a1f55b17bf2dff4250ab1843fb054c100563dd5d))
* python 0.5.0 ([#13](https://github.com/langwatch/scenario/issues/13)) ([ce87328](https://github.com/langwatch/scenario/commit/ce87328ad23e3dc085bd18f46a6cc7632f032471))
* release python 0.7.3 ([#35](https://github.com/langwatch/scenario/issues/35)) ([cd6d73a](https://github.com/langwatch/scenario/commit/cd6d73af7701ba192e0c5647bcc9101fb1ce2bd5))
* remove using direct private method example and notes that are not really true ([c16f07d](https://github.com/langwatch/scenario/commit/c16f07de3e3a852423d9b3c8e7f360cc372fec46))
* update python and ts package versions ([#45](https://github.com/langwatch/scenario/issues/45)) ([bce696d](https://github.com/langwatch/scenario/commit/bce696de47e6b16cb4ee447a13573b60f68a202a))
* use release-please ([#51](https://github.com/langwatch/scenario/issues/51)) ([3427848](https://github.com/langwatch/scenario/commit/342784875bd3ffa8fbf39b8ecca3a14ec8fb8661))


### Documentation

* bring previous readme mostly back ([7db4221](https://github.com/langwatch/scenario/commit/7db422102f01db61b3ff68fd59b59181663512f3))
* fix pdoc make generation command ([0af2d11](https://github.com/langwatch/scenario/commit/0af2d11b4b9e97df6ad5fcb83fdea983480a8594))
* small pdoc improvement ([209fec6](https://github.com/langwatch/scenario/commit/209fec658e218873616991f6f3433aa0ca7e28a5))


### Code Refactoring

* move run to separate function ([#24](https://github.com/langwatch/scenario/issues/24)) ([81bde7d](https://github.com/langwatch/scenario/commit/81bde7d73378ebcb3718e4f1c2e084df8c7b1486))
* move some deps to be dev only, they are not needed for the library user ([ec02c71](https://github.com/langwatch/scenario/commit/ec02c71ab1be454be24e4a188e831a86dc3b6156))
* use better rx subscription and handle immediate publishing ([#18](https://github.com/langwatch/scenario/issues/18)) ([cab1442](https://github.com/langwatch/scenario/commit/cab14420b202bb9493b1cb84cf0e384330b2b94b))

## [0.7.4](https://github.com/langwatch/scenario/compare/python/v0.7.3...python/v0.7.4) (2025-01-12)

### Bug Fixes

- expose system prompt ([#49](https://github.com/langwatch/scenario/issues/49)) ba902f2
