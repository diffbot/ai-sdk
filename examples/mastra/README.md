# mastra

A research agent built on Mastra. It gives a Mastra `Agent` two Diffbot tools,
`diffbotTools({ only: ["diffbot_web_search", "diffbot_extract"] })`, and lets the model search the
web, read the pages it picks, and answer with the URLs it used. The tools go straight into
`new Agent({ tools })`; there is no adapter.

## Requirements

Node.js **22.13 or newer**, as required by Mastra. This differs from the rest of the repo's Node 20
floor.

## Environment

Copy [`.env.example`](./.env.example) to `.env` (gitignored) and set:

| Variable            | Required | Role                                                                                                                                           |
| ------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIFFBOT_API_TOKEN` | yes      | Your Diffbot API token, passed to the tools as `apiKey`. `DIFFBOT_TOKEN` is deprecated but still accepted. The script exits if neither is set. |
| `OPENAI_API_KEY`    | yes      | Read by Mastra's model router for the default model `openai/gpt-5-mini`.                                                                       |
| `EXAMPLE_MODEL`     | no       | Any Mastra model-router string. Set that provider's key instead.                                                                               |

## Run

```bash
cd examples/mastra
npm install
cp .env.example .env
npm start -- "Who acquired Figma?"
```

This example has its own `package.json` and installs the **latest release** of `@diffbot/ai-sdk`
from npm, not the checkout. It is therefore excluded from `pnpm typecheck:examples`;
`npm run typecheck` checks it locally. To try it against the checkout instead, run `pnpm build` at
the repo root, then `npm install ../..`.

For an MCP alternative to these tools, see
[Use with Mastra](../../README.md#use-with-mastra).
