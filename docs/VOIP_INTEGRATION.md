# CODY VOIP integration

CODY remains the owner of the authenticated WhatsApp session. The VOIP capability attaches to the same live socket through the published `voip-plogme` transport and does not create a second WhatsApp login.

## Current phase

The integration attaches to the existing CODY socket when `CODY_VOIP_ENABLED=true`. It automatically bootstraps the configured runtime assets, captures incoming calls in `globalThis.__codyPendingVoipCall`, and exposes `globalThis.__codyAnswerVoipCall` for a manual owner-controlled answer. Set `CODY_VOIP_AUTO_ANSWER=true` to answer incoming audio calls with a Lunav-generated greeting for the first handset smoke test.

The feature is disabled by default, so existing CODY startup and WhatsApp messaging are unchanged.

## Configuration

```env
CODY_VOIP_ENABLED=false
PLOGME_VOIP_RESOURCES=call-resources
CODY_VOIP_AUTO_ANSWER=false
CODY_VOIP_GREETING=Hello, this is Cody AI. Please speak after the tone.
CODY_VOIP_ASR_ENABLED=false
CODY_TINYASR_WASM=/absolute/path/to/tinyasr.wasm
CODY_TINYASR_MODEL=/absolute/path/to/model.bin
CODY_TINYASR_VAD=/absolute/path/to/vad.bin
CODY_TINYASR_LANGUAGE=en
CODY_VOIP_INPUT_SAMPLE_RATE=16000
CODY_VOIP_INPUT_CHANNELS=1
CODY_VOIP_VOICE_RESPONSES=false
```

When VOIP is enabled, CODY first reuses a complete local cache. If the files are absent, it downloads the explicit upstream snapshot URLs below into `PLOGME_VOIP_RESOURCES`:

```text
call-resources/
└── assets/
    └── wasm/
        ├── whatsapp.wasm
        └── worker-modules.js
```

The URLs can be overridden with `CODY_VOIP_WASM_URL`, `CODY_VOIP_WORKER_URL`, and `CODY_VOIP_LOADER_URL`. These are third-party snapshots of WhatsApp Web's internal runtime, not a stable official API. Pin or mirror reviewed copies for production and do not expose Chrome remote debugging beyond localhost.

## Installed packages

CODY uses the published beta layers:

- `voip-core@0.1.0-beta.0`
- `voip-plogme@0.1.0-beta.0`
- `voip-tinyasr@0.1.0-beta.0`
- `voip-tts@0.1.0-beta.0`

The umbrella `plogme-voip` package is still developed in the VOIP monorepo and is not yet published. CODY reuses `luna-tts` for call audio. The Baileys active-call API now exposes `call.writeAudio(Float32Pcm)`, allowing later TTS responses to be queued into the same call instead of restarting it.

## TinyASR live transcription

Set `CODY_VOIP_ASR_ENABLED=true` only after supplying all three TinyASR files. CODY loads the WASM adapter once, converts incoming call audio to mono 16 kHz Float32 PCM, and feeds it to a per-call session. Partial text is logged; `commit` and `turnEnd` events are deduplicated and treated as caller turns. The session is finalized and freed when the call ends.

The response path is separately guarded by `CODY_VOIP_VOICE_RESPONSES=true`. It uses CODY's existing `askAI` helper by default; deployments may override it with `globalThis.__codyGenerateVoipResponse`. The returned text is synthesized with Lunav, converted to 16 kHz Float32 PCM with FFmpeg, and queued through `call.writeAudio()`. If the model files, response engine, TTS service, or FFmpeg fail, CODY logs the error and leaves the WhatsApp messaging session running.

For the first handset test, use this order:

1. Keep `CODY_VOIP_AUTO_ANSWER=false` and answer manually with `globalThis.__codyAnswerVoipCall()`.
2. Test the fixed Lunav greeting with ASR disabled.
3. Enable ASR and confirm partial/final transcripts in the CODY logs.
4. Install the response callback and enable voice responses only after transcription is stable.
