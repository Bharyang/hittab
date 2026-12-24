# Examples

Small runnable programs for every public API of `@hittab/ai`, with the Promise version (`<name>.ts`) next to the
Effect version (`<name>.effect.ts`) wherever the API exists on both entry points. They import only public paths
(`@hittab/ai`, `@hittab/ai/effect`, `@hittab/ai/providers`, `@hittab/ai/apis`, `@hittab/ai/testing`).

| Topic                    | Examples                                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [basics](basics)         | `text`, `generate`, `stream` and `collect`, conversations, finish reasons, raw events, the message model                                                                             |
| [tools](tools)           | `ai.loop`, tool calls you run yourself, Zod / Valibot / JSON Schema tools, freeform tools, async tools                                                                               |
| [media](media)           | images (and previews, and jobs), speech, transcription (and jobs), video (polled, streamed, jobs), embeddings, decisions, `Media` inputs and asset helpers, media `request` builders |
| [providers](providers)   | built-in providers and package paths, every provider and wire API, `Provider.make`, custom `Api.make`                                                                                |
| [errors](errors)         | the `reason` union, `isRetryable`, `retryAfterMs` and retries, incomplete answers                                                                                                    |
| [http](http)             | client and per-call middleware, timeouts in milliseconds and `Duration`s, `native` options, `http` overlays                                                                          |
| [websocket](websocket)   | a WebSocket pool with `closeIdleAfter` behind `AI.make({ webSocket })` / `WebSocket.Service`                                                                                         |
| [compaction](compaction) | `ai.compact` with the endpoint and the streamed checkpoint                                                                                                                           |
| [testing](testing)       | `TestLLM`, `TestAI` and `compileRequest`; a fake `fetch` for the Promise API                                                                                                         |

[`tutorial.ts`](tutorial.ts) is a longer walkthrough of the Effect API (`bun examples/tutorial.ts <example>`).

## Running

Each file runs on its own with the provider's key in the environment:

```sh
OPENAI_API_KEY=... bun examples/basics/text.ts
OPENAI_API_KEY=... bun examples/basics/text.effect.ts
```

## How they run in tests

[`test/examples.test.ts`](../test/examples.test.ts) runs every example offline against recorded HTTP and WebSocket
traffic in `test/fixtures/recordings/examples/<topic>/<name>.json`. The examples take their transport from one place:

- A Promise example exports `main(fetch?)` and builds its client with `const ai = AI.make({ fetch })`. With no
  argument that is the default `ai`; the test passes a `fetch` that answers from the cassette. The WebSocket example
  also takes a `connector`.
- An Effect example exports `program`, which needs `AI.Service`, and runs it with `AI.layerFetch` when started
  directly. The test provides `AI.layerWith(<recorded HttpClient>)` instead. An example that builds its own services
  exports `layer(base)` too.

The Promise and Effect versions of an example share one cassette, so they must send the same requests. Without a
cassette, and outside CI, the test records one live with the key from the environment. Media and transcription jobs
replay copies of `xai-video` and `assemblyai-transcription` recordings with the running polls dropped, so replay never
waits between polls; `errors/retry` starts with a hand-written 429.

## Snippets for docs

Mark the part of an example docs should show with `// #region <id>` and `// #endregion`; regions with the same id in
one file join, so a snippet can include the imports. Then:

- `bun script/examples.ts snippets` prints every region as JSON, keyed `<topic>/<file>#<id>` with its file and code,
  for the docs site to read.
- A block in `README.md` preceded by `<!-- example: <topic>/<file>#<id> -->` is that region;
  `bun script/examples.ts readme` refreshes them and the test fails when one is stale.

## Parity with `hittab-ai` (Rust)

Every Promise example here has a Rust twin in `packages/ai-rs/crates/hittab-ai/examples/<topic>_<name>.rs` with the
same `#region` ids and shared cassettes. Intentional differences:

- **TypeScript-only:** `testing/test-ai.effect.ts`, `testing/test-llm.effect.ts` (Effect-only test doubles), and
  `tutorial.ts` (interactive Effect walkthrough).
- **Rust-only:** 14 provider-focused examples (`providers_alibaba.rs`, `providers_amazon_bedrock.rs`,
  `providers_anthropic.rs`, `providers_anthropic_cache.rs`, `providers_anthropic_compatible.rs`,
  `providers_anthropic_pdf.rs`, `providers_azure.rs`, `providers_google.rs`, `providers_google_vertex.rs`,
  `providers_meta.rs`, `providers_minimax.rs`, `providers_moonshot.rs`, `providers_tier1_fleet.rs`, and
  `providers_zai.rs`) demonstrating typed Rust provider handles and per-provider option structs.

## Every export

Generated by `bun script/examples.ts audit` from the runtime exports of each public entry point and the methods of each
`ai`; type-only exports aren't listed. `bun script/examples.ts unused` prints the ones no example uses.

<!-- prettier-ignore-start -->
<!-- audit -->
| Export | Entry points | Promise examples | Effect examples | Coverage |
| --- | --- | --- | --- | --- |
| `AI` | `@hittab/ai` `@hittab/ai/effect` | [basics/conversation](basics/conversation.ts), [basics/generate](basics/generate.ts), [basics/outcomes](basics/outcomes.ts) and 36 more | [basics/conversation](basics/conversation.effect.ts), [basics/generate](basics/generate.effect.ts), [basics/messages](basics/messages.effect.ts) and 37 more | both |
| `AIError` | `@hittab/ai` `@hittab/ai/effect` | [errors/incomplete](errors/incomplete.ts), [errors/reasons](errors/reasons.ts), [errors/retry](errors/retry.ts) and 3 more | [providers/custom-api](providers/custom-api.effect.ts), [testing/test-llm](testing/test-llm.effect.ts) | both |
| `Api` | `@hittab/ai` `@hittab/ai/effect` | [providers/custom-api](providers/custom-api.ts) | [providers/custom-api](providers/custom-api.effect.ts) | both |
| `CompactionPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `EffortPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `Media` | `@hittab/ai` `@hittab/ai/effect` | [media/inputs](media/inputs.ts) | [media/inputs](media/inputs.effect.ts), [testing/test-ai](testing/test-ai.effect.ts) | both |
| `MediaPart` | `@hittab/ai` `@hittab/ai/effect` | — | — | not covered |
| `Message` | `@hittab/ai` `@hittab/ai/effect` | [basics/conversation](basics/conversation.ts), [basics/generate](basics/generate.ts), [basics/messages](basics/messages.ts) and 8 more | [basics/conversation](basics/conversation.effect.ts), [basics/generate](basics/generate.effect.ts), [basics/messages](basics/messages.effect.ts) and 9 more | both |
| `ModelID` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `Provider` | `@hittab/ai` `@hittab/ai/effect` | [providers/catalog](providers/catalog.ts), [providers/custom-api](providers/custom-api.ts), [providers/provider-make](providers/provider-make.ts) | [providers/catalog](providers/catalog.effect.ts), [providers/custom-api](providers/custom-api.effect.ts), [providers/provider-make](providers/provider-make.effect.ts) | both |
| `ProviderID` | `@hittab/ai` `@hittab/ai/effect` | — | [basics/messages](basics/messages.effect.ts) | Effect only |
| `ReasoningEfforts` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `ReasoningPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `Secret` | `@hittab/ai` `@hittab/ai/effect` | [providers/built-in](providers/built-in.ts) | [providers/built-in](providers/built-in.effect.ts) | both |
| `StreamEvent` | `@hittab/ai` `@hittab/ai/effect` | [providers/custom-api](providers/custom-api.ts) | [providers/custom-api](providers/custom-api.effect.ts), [testing/test-llm](testing/test-llm.effect.ts) | both |
| `SystemPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `TextPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `ToolCallPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `ToolDefinition` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `ToolEntry` | `@hittab/ai` `@hittab/ai/effect` | — | — | not covered |
| `ToolNamespace` | `@hittab/ai` `@hittab/ai/effect` | — | — | not covered |
| `ToolResultPart` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts) | [basics/messages](basics/messages.effect.ts) | both |
| `ToolResultValue` | `@hittab/ai` `@hittab/ai/effect` | — | — | not covered |
| `WebSocket` | `@hittab/ai` `@hittab/ai/effect` | [websocket/pool](websocket/pool.ts) | [websocket/pool](websocket/pool.effect.ts) | both |
| `ai` | `@hittab/ai` `@hittab/ai/effect` | [basics/messages](basics/messages.ts), [basics/stream](basics/stream.ts), [basics/text](basics/text.ts) and 7 more | [basics/conversation](basics/conversation.effect.ts), [basics/generate](basics/generate.effect.ts), [basics/messages](basics/messages.effect.ts) and 38 more | both |
| `isContextOverflow` | `@hittab/ai` `@hittab/ai/effect` | [errors/reasons](errors/reasons.ts) | [errors/reasons](errors/reasons.effect.ts) | both |
| `isRetryable` | `@hittab/ai` `@hittab/ai/effect` | [errors/reasons](errors/reasons.ts) | [errors/reasons](errors/reasons.effect.ts) | both |
| `tool` | `@hittab/ai` `@hittab/ai/effect` | [tools/async-tools](tools/async-tools.ts), [tools/bash-agent](tools/bash-agent.ts), [tools/freeform](tools/freeform.ts) and 3 more | [testing/test-llm](testing/test-llm.effect.ts), [tools/async-tools](tools/async-tools.effect.ts), [tools/bash-agent](tools/bash-agent.effect.ts) and 4 more | both |
| `ai.bytes` | `@hittab/ai` `@hittab/ai/effect` | [media/google-interactions-image](media/google-interactions-image.ts), [media/image](media/image.ts), [media/inputs](media/inputs.ts) and 1 more | [media/google-interactions-image](media/google-interactions-image.effect.ts), [media/image](media/image.effect.ts), [media/inputs](media/inputs.effect.ts) and 1 more | both |
| `ai.base64` | `@hittab/ai` `@hittab/ai/effect` | [media/inputs](media/inputs.ts) | [media/inputs](media/inputs.effect.ts) | both |
| `ai.dataUrl` | `@hittab/ai` `@hittab/ai/effect` | [media/inputs](media/inputs.ts) | [media/inputs](media/inputs.effect.ts) | both |
| `ai.chunks` | `@hittab/ai` `@hittab/ai/effect` | [media/inputs](media/inputs.ts) | [media/inputs](media/inputs.effect.ts) | both |
| `ai.materialize` | `@hittab/ai` `@hittab/ai/effect` | [media/inputs](media/inputs.ts), [media/video](media/video.ts) | [media/inputs](media/inputs.effect.ts), [media/video](media/video.effect.ts) | both |
| `ai.file` | `@hittab/ai` `@hittab/ai/effect` | [media/decisions](media/decisions.ts), [media/inputs](media/inputs.ts), [media/transcription-jobs](media/transcription-jobs.ts) and 1 more | [media/decisions](media/decisions.effect.ts), [media/inputs](media/inputs.effect.ts), [media/transcription-jobs](media/transcription-jobs.effect.ts) and 1 more | both |
| `ai.write` | `@hittab/ai` `@hittab/ai/effect` | [media/image](media/image.ts), [media/inputs](media/inputs.ts), [media/speech](media/speech.ts) and 1 more | [media/inputs](media/inputs.effect.ts) | both |
| `ai.request` | `@hittab/ai` `@hittab/ai/effect` | [basics/conversation](basics/conversation.ts), [basics/messages](basics/messages.ts), [basics/stream](basics/stream.ts) and 3 more | [basics/conversation](basics/conversation.effect.ts), [basics/messages](basics/messages.effect.ts), [basics/stream](basics/stream.effect.ts) and 4 more | both |
| `ai.generate` | `@hittab/ai` `@hittab/ai/effect` | [basics/conversation](basics/conversation.ts), [basics/generate](basics/generate.ts), [basics/outcomes](basics/outcomes.ts) and 6 more | [basics/conversation](basics/conversation.effect.ts), [basics/generate](basics/generate.effect.ts), [basics/outcomes](basics/outcomes.effect.ts) and 7 more | both |
| `ai.text` | `@hittab/ai` `@hittab/ai/effect` | [basics/text](basics/text.ts), [errors/incomplete](errors/incomplete.ts), [errors/reasons](errors/reasons.ts) and 9 more | [basics/text](basics/text.effect.ts), [errors/incomplete](errors/incomplete.effect.ts), [errors/reasons](errors/reasons.effect.ts) and 9 more | both |
| `ai.stream` | `@hittab/ai` `@hittab/ai/effect` | [basics/raw-events](basics/raw-events.ts), [basics/stream](basics/stream.ts) | [basics/raw-events](basics/raw-events.effect.ts), [basics/stream](basics/stream.effect.ts) | both |
| `ai.loop` | `@hittab/ai` `@hittab/ai/effect` | [tools/bash-agent](tools/bash-agent.ts), [tools/loop](tools/loop.ts), [tools/schemas](tools/schemas.ts) | [testing/test-llm](testing/test-llm.effect.ts), [tools/bash-agent](tools/bash-agent.effect.ts), [tools/loop](tools/loop.effect.ts) and 1 more | both |
| `ai.collect` | `@hittab/ai` `@hittab/ai/effect` | [basics/stream](basics/stream.ts), [tools/loop](tools/loop.ts), [tools/schemas](tools/schemas.ts) | [basics/stream](basics/stream.effect.ts), [testing/test-llm](testing/test-llm.effect.ts), [tools/bash-agent](tools/bash-agent.effect.ts) and 2 more | both |
| `ai.compact` | `@hittab/ai` `@hittab/ai/effect` | [compaction/checkpoint](compaction/checkpoint.ts), [compaction/endpoint](compaction/endpoint.ts) | [compaction/checkpoint](compaction/checkpoint.effect.ts), [compaction/endpoint](compaction/endpoint.effect.ts) | both |
| `ai.canCompact` | `@hittab/ai` `@hittab/ai/effect` | [compaction/endpoint](compaction/endpoint.ts) | [compaction/checkpoint](compaction/checkpoint.effect.ts) | both |
| `ai.image.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.image.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/google-interactions-image](media/google-interactions-image.ts), [media/image](media/image.ts) | [media/google-interactions-image](media/google-interactions-image.effect.ts), [media/image](media/image.effect.ts), [testing/test-ai](testing/test-ai.effect.ts) | both |
| `ai.image.stream` | `@hittab/ai` `@hittab/ai/effect` | [media/image-stream](media/image-stream.ts) | [media/image-stream](media/image-stream.effect.ts) | both |
| `ai.image.start` | `@hittab/ai` `@hittab/ai/effect` | [media/image-jobs](media/image-jobs.ts) | [media/image-jobs](media/image-jobs.effect.ts) | both |
| `ai.image.status` | `@hittab/ai` `@hittab/ai/effect` | [media/image-jobs](media/image-jobs.ts) | [media/image-jobs](media/image-jobs.effect.ts) | both |
| `ai.image.result` | `@hittab/ai` `@hittab/ai/effect` | [media/image-jobs](media/image-jobs.ts) | [media/image-jobs](media/image-jobs.effect.ts) | both |
| `ai.image.cancel` | `@hittab/ai` `@hittab/ai/effect` | [media/image-jobs](media/image-jobs.ts) | [media/image-jobs](media/image-jobs.effect.ts) | both |
| `ai.decision.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.decision.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/decisions](media/decisions.ts) | [media/decisions](media/decisions.effect.ts) | both |
| `ai.embedding.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.embedding.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/embeddings](media/embeddings.ts) | [media/embeddings](media/embeddings.effect.ts) | both |
| `ai.video.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.video.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/video](media/video.ts) | [media/video](media/video.effect.ts) | both |
| `ai.video.stream` | `@hittab/ai` `@hittab/ai/effect` | [media/video-stream](media/video-stream.ts) | [media/video-stream](media/video-stream.effect.ts) | both |
| `ai.video.start` | `@hittab/ai` `@hittab/ai/effect` | [media/video-jobs](media/video-jobs.ts) | [media/video-jobs](media/video-jobs.effect.ts) | both |
| `ai.video.status` | `@hittab/ai` `@hittab/ai/effect` | [media/video-jobs](media/video-jobs.ts) | [media/video-jobs](media/video-jobs.effect.ts) | both |
| `ai.video.result` | `@hittab/ai` `@hittab/ai/effect` | [media/video-jobs](media/video-jobs.ts) | [media/video-jobs](media/video-jobs.effect.ts) | both |
| `ai.video.cancel` | `@hittab/ai` `@hittab/ai/effect` | [media/video-jobs](media/video-jobs.ts) | [media/video-jobs](media/video-jobs.effect.ts) | both |
| `ai.speech.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.speech.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/speech](media/speech.ts) | [media/speech](media/speech.effect.ts) | both |
| `ai.speech.stream` | `@hittab/ai` `@hittab/ai/effect` | [media/speech](media/speech.ts) | [media/speech](media/speech.effect.ts) | both |
| `ai.transcription.request` | `@hittab/ai` `@hittab/ai/effect` | [media/requests](media/requests.ts) | [media/requests](media/requests.effect.ts) | both |
| `ai.transcription.generate` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription](media/transcription.ts) | [media/transcription](media/transcription.effect.ts) | both |
| `ai.transcription.stream` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription](media/transcription.ts) | [media/transcription](media/transcription.effect.ts) | both |
| `ai.transcription.start` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription-jobs](media/transcription-jobs.ts) | [media/transcription-jobs](media/transcription-jobs.effect.ts) | both |
| `ai.transcription.status` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription-jobs](media/transcription-jobs.ts) | [media/transcription-jobs](media/transcription-jobs.effect.ts) | both |
| `ai.transcription.result` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription-jobs](media/transcription-jobs.ts) | [media/transcription-jobs](media/transcription-jobs.effect.ts) | both |
| `ai.transcription.cancel` | `@hittab/ai` `@hittab/ai/effect` | [media/transcription-jobs](media/transcription-jobs.ts) | [media/transcription-jobs](media/transcription-jobs.effect.ts) | both |
| `AIErrorReason` | `@hittab/ai/effect` | — | — | not covered |
| `AssistantMessage` | `@hittab/ai/effect` | — | — | not covered |
| `CacheHint` | `@hittab/ai/effect` | — | — | not covered |
| `CachePolicy` | `@hittab/ai/effect` | — | — | not covered |
| `CachePolicyObject` | `@hittab/ai/effect` | — | — | not covered |
| `CacheTTL` | `@hittab/ai/effect` | — | — | not covered |
| `ChoiceAnswer` | `@hittab/ai/effect` | — | — | not covered |
| `ChoiceQuestion` | `@hittab/ai/effect` | — | — | not covered |
| `ChoiceValue` | `@hittab/ai/effect` | — | — | not covered |
| `CompactionCheckpointResponse` | `@hittab/ai/effect` | — | — | not covered |
| `CompactionResponse` | `@hittab/ai/effect` | — | — | not covered |
| `ContentBlockID` | `@hittab/ai/effect` | — | — | not covered |
| `ContentPart` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionAnswer` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionErrorAnswer` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionErrorReason` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionJsonPart` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionMediaPart` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionPart` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionQuestion` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionResponse` | `@hittab/ai/effect` | — | — | not covered |
| `DecisionTextPart` | `@hittab/ai/effect` | — | — | not covered |
| `EmbeddingModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `EmbeddingResponse` | `@hittab/ai/effect` | — | — | not covered |
| `EmbeddingValue` | `@hittab/ai/effect` | — | — | not covered |
| `Finish` | `@hittab/ai/effect` | — | — | not covered |
| `FinishDetails` | `@hittab/ai/effect` | — | — | not covered |
| `FinishReason` | `@hittab/ai/effect` | — | — | not covered |
| `Freeform` | `@hittab/ai/effect` | — | — | not covered |
| `GenerationOptions` | `@hittab/ai/effect` | — | — | not covered |
| `HttpContext` | `@hittab/ai/effect` | — | — | not covered |
| `HttpRateLimitDetails` | `@hittab/ai/effect` | — | — | not covered |
| `HttpTimeout` | `@hittab/ai/effect` | — | — | not covered |
| `ImageAspectRatio` | `@hittab/ai/effect` | — | — | not covered |
| `ImageEvent` | `@hittab/ai/effect` | — | — | not covered |
| `ImageModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `ImageResponse` | `@hittab/ai/effect` | — | — | not covered |
| `JsonSchema` | `@hittab/ai/effect` | — | — | not covered |
| `LanguageModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `MediaEvent` | `@hittab/ai/effect` | — | — | not covered |
| `MessageRole` | `@hittab/ai/effect` | — | — | not covered |
| `NativeMetadata` | `@hittab/ai/effect` | — | — | not covered |
| `NativeOptions` | `@hittab/ai/effect` | — | — | not covered |
| `PartialResponse` | `@hittab/ai/effect` | — | — | not covered |
| `PredicateAnswer` | `@hittab/ai/effect` | — | — | not covered |
| `PredicateQuestion` | `@hittab/ai/effect` | — | — | not covered |
| `RawEvent` | `@hittab/ai/effect` | — | — | not covered |
| `ReasoningDelta` | `@hittab/ai/effect` | — | — | not covered |
| `ReasoningEffort` | `@hittab/ai/effect` | — | — | not covered |
| `ReasoningEnd` | `@hittab/ai/effect` | — | — | not covered |
| `ReasoningStart` | `@hittab/ai/effect` | — | — | not covered |
| `RequestEncoding` | `@hittab/ai/effect` | — | — | not covered |
| `ResponseID` | `@hittab/ai/effect` | — | — | not covered |
| `ScoreAnswer` | `@hittab/ai/effect` | — | — | not covered |
| `ScoreQuestion` | `@hittab/ai/effect` | — | — | not covered |
| `SpeechEvent` | `@hittab/ai/effect` | — | — | not covered |
| `SpeechModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `SpeechResponse` | `@hittab/ai/effect` | — | — | not covered |
| `SpeechTimestamp` | `@hittab/ai/effect` | — | — | not covered |
| `SpeechVoice` | `@hittab/ai/effect` | — | — | not covered |
| `StepFinish` | `@hittab/ai/effect` | — | — | not covered |
| `StepStart` | `@hittab/ai/effect` | — | — | not covered |
| `SystemMessage` | `@hittab/ai/effect` | — | — | not covered |
| `TextDelta` | `@hittab/ai/effect` | — | — | not covered |
| `TextEnd` | `@hittab/ai/effect` | — | — | not covered |
| `TextStart` | `@hittab/ai/effect` | — | — | not covered |
| `TimeoutScope` | `@hittab/ai/effect` | — | — | not covered |
| `ToolCall` | `@hittab/ai/effect` | — | — | not covered |
| `ToolCallID` | `@hittab/ai/effect` | — | — | not covered |
| `ToolChanges` | `@hittab/ai/effect` | — | — | not covered |
| `ToolChoice` | `@hittab/ai/effect` | — | — | not covered |
| `ToolFailure` | `@hittab/ai/effect` | — | [tools/bash-agent](tools/bash-agent.effect.ts) | Effect only |
| `ToolInputDelta` | `@hittab/ai/effect` | — | — | not covered |
| `ToolInputEnd` | `@hittab/ai/effect` | — | — | not covered |
| `ToolInputError` | `@hittab/ai/effect` | — | — | not covered |
| `ToolInputStart` | `@hittab/ai/effect` | — | — | not covered |
| `ToolMessage` | `@hittab/ai/effect` | — | — | not covered |
| `ToolResult` | `@hittab/ai/effect` | — | — | not covered |
| `ToolRuntime` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionEvent` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionResponse` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionSegment` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionTimestamps` | `@hittab/ai/effect` | — | — | not covered |
| `TranscriptionWord` | `@hittab/ai/effect` | — | — | not covered |
| `TransportOperation` | `@hittab/ai/effect` | — | — | not covered |
| `TransportType` | `@hittab/ai/effect` | — | — | not covered |
| `Usage` | `@hittab/ai/effect` | — | — | not covered |
| `UserMessage` | `@hittab/ai/effect` | — | — | not covered |
| `VideoAspectRatio` | `@hittab/ai/effect` | — | — | not covered |
| `VideoEvent` | `@hittab/ai/effect` | — | — | not covered |
| `VideoModelSchema` | `@hittab/ai/effect` | — | — | not covered |
| `VideoResponse` | `@hittab/ai/effect` | — | — | not covered |
| `Test` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `TestAI` | `@hittab/ai/testing` | — | [testing/test-ai](testing/test-ai.effect.ts) | Effect only |
| `TestLLM` | `@hittab/ai/testing` | — | [testing/test-ai](testing/test-ai.effect.ts), [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `compileRequest` | `@hittab/ai/testing` | — | [testing/test-ai](testing/test-ai.effect.ts) | Effect only |
| `complete` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `failAfter` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `hangAfter` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `layer` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `stop` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `text` | `@hittab/ai/testing` | — | [testing/test-ai](testing/test-ai.effect.ts), [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `textWithUsage` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `toolCall` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `toolCalls` | `@hittab/ai/testing` | — | [testing/test-llm](testing/test-llm.effect.ts) | Effect only |
| `ChatCompletions` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts), [providers/provider-make](providers/provider-make.ts) | [providers/catalog](providers/catalog.effect.ts), [providers/provider-make](providers/provider-make.effect.ts) | both |
| `CohereChat` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Converse` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Gemini` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Interactions` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Messages` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `MistralChat` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `OpenAIEmbeddings` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `OpenAIImages` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Responses` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `SystemOne` | `@hittab/ai/apis` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `Extraction` | `@hittab/ai/experimental` | — | — | not covered |
| `ExtractionResponse` | `@hittab/ai/experimental` | — | — | not covered |
| `Realtime` | `@hittab/ai/experimental` | — | — | not covered |
| `cloudflareWorkersAIExtractionModel` | `@hittab/ai/experimental` | — | — | not covered |
| `alibaba` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `amazonBedrock` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `anthropic` | `@hittab/ai/providers` | [providers/built-in](providers/built-in.ts), [tools/bash-agent](tools/bash-agent.ts) | [providers/built-in](providers/built-in.effect.ts), [tools/bash-agent](tools/bash-agent.effect.ts) | both |
| `anthropicCompatible` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `assemblyai` | `@hittab/ai/providers` | [media/requests](media/requests.ts), [media/transcription-jobs](media/transcription-jobs.ts) | [media/requests](media/requests.effect.ts), [media/transcription-jobs](media/transcription-jobs.effect.ts) | both |
| `azure` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `baseten` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `byteplus` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `cartesia` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `cerebras` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `cloudflareAIGateway` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `cloudflareWorkersAI` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `cohere` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `deepgram` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `deepinfra` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `deepseek` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `digitalocean` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `elevenlabs` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `fireworks` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `google` | `@hittab/ai/providers` | [media/google-interactions-image](media/google-interactions-image.ts), [providers/built-in](providers/built-in.ts) | [media/google-interactions-image](media/google-interactions-image.effect.ts), [providers/built-in](providers/built-in.effect.ts) | both |
| `googleVertex` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `groq` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `meta` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `minimax` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `mistral` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `moonshot` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `openai` | `@hittab/ai/providers` | [basics/conversation](basics/conversation.ts), [basics/generate](basics/generate.ts), [basics/messages](basics/messages.ts) and 29 more | [basics/conversation](basics/conversation.effect.ts), [basics/generate](basics/generate.effect.ts), [basics/messages](basics/messages.effect.ts) and 30 more | both |
| `openaiCompatible` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `hittab` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `openrouter` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `togetherai` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `typesafeAI` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `venice` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `vercelAIGateway` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `volcengine` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `xai` | `@hittab/ai/providers` | [media/requests](media/requests.ts), [media/video-jobs](media/video-jobs.ts), [media/video-stream](media/video-stream.ts) and 1 more | [media/requests](media/requests.effect.ts), [media/video-jobs](media/video-jobs.effect.ts), [media/video-stream](media/video-stream.effect.ts) and 1 more | both |
| `zai` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
| `zaiCodingPlan` | `@hittab/ai/providers` | [providers/catalog](providers/catalog.ts) | [providers/catalog](providers/catalog.effect.ts) | both |
<!-- /audit -->
<!-- prettier-ignore-end -->
