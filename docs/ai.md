# Optional Nota AI

Local notes, recognition, calculations, and collaboration run independently of Nota AI. Nota sends the question and nearby page context to Cerebras. The context can include an image of handwriting, drawings, or inserted pictures.

Questions with a page image try `qwen-3.8-27b` first, then `gpt-oss-120b` with text only. Questions without an image, including PDF chat, try `gpt-oss-120b` first, then `qwen-3.8-27b`. The first model gets 12 seconds to start streaming, including reasoning. A refused key, a credit or quota error, a site limit, cancellation, a partial answer, or a started tool call ends the fallback sequence.

## Local Node server

Set `CEREBRAS_API_KEY` in the terminal environment before starting the server.

PowerShell:

```powershell
$env:CEREBRAS_API_KEY = 'your-own-key'
npm start
```

macOS/Linux:

```sh
CEREBRAS_API_KEY=your-own-key npm start
```

The local server reads the environment; it does not automatically load `.env` files. It forwards requests without putting the key in the page. Without a key, the notebook still runs and Nota explains that configuration is needed.

## Hosted backend

Use the [Cloudflare deployment guide](../deploy/cloudflare/README.md) to add the key as a Worker secret. A real key does not belong in `nota.js`, source control, or a public static bundle.
