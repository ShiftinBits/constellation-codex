---
name: architecture
description: "Use to explain codebase structure, module layout, languages, and dependency hotspots, or to orient in an unfamiliar project. Not for literal string, config, or log search."
---

<!-- Generated from the skills in constellation-mcp by scripts/export-skills.mjs. Do not edit. -->

# Architecture Overview

Give the user a quick mental model of the codebase with the `mcp__constellation__code_intel` tool.

## Get the overview

Call the `mcp__constellation__code_intel` tool with this code:

```javascript
return await api.getArchitectureOverview({});
```

If `metadata.totalFiles` is 0, the branch has not been indexed. Say so, and suggest running `constellation index`.

## Report

The tool puts these fields under `result`:

1. **Project**: `metadata.primaryLanguage`, `metadata.totalFiles` and `structure.symbols.total`
2. **Languages**: `language`, `fileCount` and `percentage` for each entry in `metadata.languages`
3. **Symbols**: the ten most common kinds in `structure.symbols.byKind` with their counts, and `structure.symbols.exported`
4. **Hotspots**: `path`, `incomingCount` and `outgoingCount` for each of `dependencies.internal.mostConnectedFiles`. These are the hub files, and only the top five
5. **Packages**: `name` and `usageCount` for each of `dependencies.external.topPackages`, which holds only the ten most used
6. **Observations**, if useful: mostly functions or mostly classes, how the languages are split, or many connections through a few files

Keep it short and easy to scan.

## If the call fails

For `AUTH_ERROR` and `PROJECT_NOT_INDEXED`, use `$constellation:troubleshooting`, because the steps in `errorDetails.guidance` aren't enough for these.

For any other error, report `errorDetails.code`, `errorDetails.message` and the first useful step in `errorDetails.guidance`. If the cause is unclear, use the same skill.
