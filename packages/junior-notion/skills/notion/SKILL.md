---
name: notion
description: Search, fetch, and query Notion pages and data sources, read and add comments, and create, update, or move pages. Use when users ask to look up docs, specs, notes, meeting notes, project context, roadmaps, trackers, or internal references stored in Notion, or when they explicitly ask to create, edit, comment on, move, or change who can see Notion content.
metadata:
  exposure: direct
  mcp-gateway: true
---

# Notion Operations

Use this skill for Notion search, fetch, and limited write workflows.

## Workflow

1. Classify the request:

- Read-only lookup or summarization.
- Explicit create, update, comment, or move.
- Access change, such as "make this private" or "share it with the company".

2. Keep tool work mostly silent:

- Send at most one short acknowledgment before Notion tool work.
- Keep intermediate search/fetch reasoning internal.
- Do not narrate each step with "let me...", "I found...", or partial findings while tools are still running.
- Reply with the real answer once you have enough evidence, or explain the actual blocker if you cannot finish.

3. Use the live Notion tool surface:

- Every tool that Notion's MCP server lists is available. Discover the tool you need before you promise a write, and copy only fields justified by its live schema.
- Do not claim write support if the needed operation is unavailable.
- Delete, trash, restore, and schema changes need an explicit request for that exact change.

4. Search Notion:

- Decide the actual search phrases first. Notion search is title-biased, so search for the likely page or data source title, not the user's full sentence.
- Use 1-3 short explicit search phrases.
- Good: `deployment pipeline`, `launch tracker`, `incident review`
- Bad: `how do we handle deployment pipelines for mobile releases`
- For list/report/calendar requests, search for the canonical container first:
  - page title: `holidays`, `company holidays`
  - data source title: `people calendar`
- Prefer one refinement round at most. If the first search already found a plausible canonical page or data source, fetch it before searching again.

5. Fetch efficiently:

- Search returns ranked page and data-source candidates only. Pick the best candidate, then fetch content using the returned URL or ID.
- If a fetched page clearly points at an inline data source or database, fetch that data source next and work from it.
- If the fetched data source already contains the rows and fields needed to answer, stop there and answer from that result.
- Do not serially fetch many individual row pages when the container page or data source already exposes the needed fields.
- Fetch individual rows only when a small number of important fields are still missing or ambiguous after fetching the canonical page or data source.
- Once you have enough evidence to answer a read request, stop fetching and respond.
- A fetched page cites each image and file as a `notion-file-block://` reference. To look at one, call `notion-get-file-content` with the reference. It returns an image as an image, and saves another file, such as a PDF, to a path that the result names. Do not fetch the links from `notion-get-file-download-urls`: they open only for a person signed in to Notion.

6. Write only when the user explicitly asked:

- Resolve the destination or target page first with search and fetch.
- Fetch the current page before updating or moving it.
- Keep the mutation to the exact title, parent, properties, and content the user requested.
- Prefer partial updates over full rewrites.
- If a write returns an async task, wait for it with get async task before you report the result.
- After a successful write, return the resulting Notion page URL and a short summary of what changed.
- If the authenticated user lacks access, or the write operation is unavailable, say so clearly and stop.

7. Change who can see a page only by moving it:

- No Notion tool edits share settings. A page gets its access from its parent, so a move is the only way to change it. Access shared on the page itself stays.
- Private: move the page to the workspace level. It becomes private to the connected account.
- Everyone at the company: move the page under a page in a teamspace that the whole workspace can open. Find the teamspace with get teams. If the user did not name a destination, ask for one.
- Tell the user that the page moves, and give its new location. If they want it to stay where it is, tell them to change access with the Share menu in Notion.

## Guardrails

- Default to read-only behavior unless the user explicitly asked to create, edit, comment on, or move Notion content.
- Do not invent destinations, parents, properties, or large content expansions beyond the request.
- Search results may be pages or data sources. Do not treat data sources as unsupported.
- For scoped requests like "US holidays" or "2026 holidays", apply the user's scope when reading the fetched content and state any assumption you made if the source mixes multiple geos or years.
- If search returns no accessible matches, say that no accessible pages or data sources matched and note that the content may be outside the user's Notion permissions or poorly matched by title.
- If content retrieval fails for the top result, return the best matching Notion URL and explain that the result could not be fetched for summarization.
