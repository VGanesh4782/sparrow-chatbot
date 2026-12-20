# Sparrow

A lightweight AI chat app built with React, Vite, and Gemini 2.5 Flash. The chat history is saved in this browser; Gemini requests go through a small Node.js server so the API key stays out of client-side code.

## Get started

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/app/apikey). Check the current model availability and free-tier limits for your account there.
2. Copy `.env.example` to `.env` and add your key:

   ```env
   GEMINI_API_KEY=your_actual_api_key
   ```

3. Install dependencies and start the app:

   ```sh
   npm install
   npm run dev
   ```

4. Open the local URL printed by Vite (usually `http://localhost:5173`).

The development command starts both the Vite frontend and the API server. The API key is read from `.env` or the server process environment; restart the server after changing it. Never add your real `.env` file to source control.

## Production

Build and run the Node server from the project directory:

```sh
npm run build
npm start
```

Set `GEMINI_API_KEY` in the server's environment. `PORT` (default `3001`), `HOST`, and `GEMINI_MODEL` (default `gemini-2.5-flash`) can also be configured there. Deploy the frontend and API together behind the same origin. Before exposing this demo publicly, add authentication and request rate limits to the API route.
