---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-compaction-pressure-reminder-source

English | [中文](2026-12-21-compaction-pressure-reminder-source.zh.md)

## Summary

Adds the attribution-only `compaction-pressure-reminder` message source that `@deepseek-ai/dsh-tool-compact` writes on the one pressure notice it may admit behind a step's input, so readers can tell the tool's own notice apart from owner input and the backend's summary checkpoint.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-compaction-pressure-reminder-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "a108dd423c0930de4c324ab73c377dc53fea54a8ea68b65310ce4de3919e8864"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "ab48c0a7abaf1f708dabdc4d401da41fe6dc0f3b1e7555e2f7be5cfa8c2a49e7"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "f8ca5078a160db337459f534fc39eef886cdd3743170b1317c56043e8d4f1920"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "57179c526f3be34c315e8dd3aa50053f710789cdcf731824fe732a72e0766908"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The source carries only its `kind`, the `notice` context form, and a short `summary`. New readers admit a durable message source by its non-empty producer-owned `kind`, and Session replay derives the message without loading the tool-compact producer. Old readers preserve an unknown producer source kind with its JSON metadata. No reader infers authority from the source: the notice grants no permission and changes no tool result, and logs without a reminder are unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/compaction/tool-compact/tests: 17 tests passed. The reminder test reads the admitted user/message back through `session.snapshotEvents()` with its source kind, form, and summary intact, and asserts that a turn below the threshold or with `remind: false` records no such message. pnpm run verify-persistence-changes: the four roots match their history records.

<a id="dev-note"></a>
## Dev Note

None.
