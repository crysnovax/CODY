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

The umbrella `plogme-voip` package is still developed in the VOIP monorepo and is not yet published. CODY now reuses the `luna-tts` implementation to generate Opus audio for a call; the generated file is retained until the call ends. TinyASR and the conversational response callback remain the next integration layer after the fixed greeting smoke test.
