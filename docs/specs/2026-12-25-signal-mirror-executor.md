# Signal mirror executor v0.1.0

## Goal

Deliver a Node 20+ TypeScript ESM CLI and library for bounded spot and linear perpetual signal mirroring through the ten named Siebly SDKs.

## Decisions

Use normalized base/quote symbols, decimal strings, fresh public instrument metadata and depth. Submit price-protected limit orders. Fail closed on unavailable markets, filters, liquidity or ambiguous submissions. Serialize writes and persist intent before calling an SDK. Separate simulations from live idempotency. Restrict cancellation to journaled live order identifiers. Verify webhook credentials, freshness and request size before processing.

## Acceptance criteria

All six commands emit JSON, enforce live consent and safe ceilings, and support file or webhook workflows as applicable. Preserve SDK-native signing and attribution. Journal checksums, locking and conservative recovery prevent duplicate placements. Document credentials, signal and sizing syntax, supported products and Hyperliquid fees.

## Test plan

Exercise validation, decimal planning, guardrails, journal recovery, server authentication, CLI and direct-versus-adapter SDK transport on loopback. Typecheck, build, run offline tests and verify a clean tarball installation. Provide an opt-in public-only market probe, with production network calls excluded during implementation.

## Implementation decisions

Bind live order IDs to the credential identity that submitted them. Account for native contract multipliers and use the greater of source-relative slippage and target book impact. Reserve journal capacity before placement, refresh tracked orders at the open-order cap and retain reservations on ambiguous exchange outcomes. Use Coinbase Advanced Trade Global for linear perpetuals. Exercise both markets for each SDK on loopback and verify Node 20 compatibility.
