# @visorhq/mcp

An MCP server for [Visor](https://github.com/omanshchoudhary/visor), open-source API monitoring. It lets your coding agent see what is failing in production, find the code behind it, and check that the fix worked.

- Read only, it can't change or delete anything
- Works with any MCP client that can start a local server
- Works with the hosted demo and with your own Visor server

> **Early release.** Tools may change before 1.0.

## Set up

You need Node.js 22 or newer and an app that already reports to Visor with [`@visorhq/node`](https://www.npmjs.com/package/@visorhq/node).

1. On your project page in Visor, create a **Read** key.
2. Add this to your agent's MCP settings:

```json
{
  "mcpServers": {
    "visor": {
      "command": "npx",
      "args": ["-y", "@visorhq/mcp"],
      "env": {
        "VISOR_URL": "https://visorhq-app.vercel.app",
        "VISOR_READ_KEY": "your read key"
      }
    }
  }
}
```

`VISOR_URL` is the address of your Visor dashboard. The one above is the hosted demo.

A read key belongs to one project, so each project needs its own setup. Keep the key in your private settings, not in a file you commit.

## Ask

Open your agent in your project and ask in your own words:

- "Is anything failing in production?"
- "Why is checkout failing since this morning?"
- "Did my last deploy fix it?"

## Tools

| Tool             | Shows                                                                        |
| ---------------- | ---------------------------------------------------------------------------- |
| `project_health` | Requests, error rate and response times, next to the period before           |
| `list_issues`    | The bugs behind the errors, most frequent first                              |
| `issue_detail`   | One bug with its stack trace, routes and the version it was first seen in    |
| `route_stats`    | The failing or slow routes, or one route over time                           |
| `recent_deploys` | The latest deploys, with errors and response times before and after each one |
| `alerts`         | Alerts firing now and the latest ones that ended                             |

## Good to know

- Your agent gets error messages, stack traces and route names. It never gets request bodies or headers, because Visor never collects them.
- Error messages can contain text that strangers sent to your API. The tools tell the agent to treat it as data, but read what your agent suggests before you accept it.
- Requests and response times run about 2 minutes behind. New errors show up right away.
- One key can ask 60 times at once, then once per second.

## License

[MIT](LICENSE)
