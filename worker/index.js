// worker/index.js — Cloudflare Workers entry point. Reuses the Pages Functions handlers for /api/*
// and serves public/ through the static assets binding.
import { onRequestPost as analyze } from "../functions/api/analyze.js";
import { onRequestGet as health } from "../functions/api/health.js";

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/analyze") {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      return analyze({ request, env, waitUntil: (p) => ctx.waitUntil(p) });
    }
    if (pathname === "/api/health") return health({ request, env });
    return env.ASSETS.fetch(request);
  },
};
