# Optional Nota AI

Local notes, recognition, calculations, and collaboration run independently of Nota AI. Nota sends the question and nearby page context to DeepSeek. The context can include an image of handwriting, drawings, or inserted pictures.

Nota uses DeepSeek V4.1 Flash (`deepseek-flash`) with thinking disabled for text, PDF chat, and questions with page images. It retries with text alone if an image request is rejected.

## Local Node server

Set `DEEPSEEK_API_KEY` in the terminal environment before starting the server.

PowerShell:

```powershell
$env:DEEPSEEK_API_KEY = 'your-own-key'
npm start
```

macOS/Linux:

```sh
DEEPSEEK_API_KEY=your-own-key npm start
```

The local server reads the environment; it does not automatically load `.env` files. It forwards requests without putting the key in the page. Without a key, the notebook still runs and Nota explains that configuration is needed.

## Hosted backend

Use the [Cloudflare deployment guide](../deploy/cloudflare/README.md) to add the key as a Worker secret. A real key does not belong in `nota.js`, source control, or a public static bundle.
