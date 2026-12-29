import { createServer } from 'node:http';
import { MIN_DESKTOP_VERSION } from '@chord/protocol';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { handlePolarWebhook } from './billing/polar-webhook.js';
import { requireClientVersion } from './client-version.js';
import { enabledFeatureFlags } from './feature-flags.js';
import { DEV_MODE, requireAuth, type AuthenticatedRequest } from './middleware/auth.js';
import { readTrustedProxyHops } from './middleware/client-ip.js';
import { mountJsonBodyParsers } from './middleware/json-body-parsers.js';
import {
  authCallbackRateLimiter,
  authPollRateLimiter,
  userRateLimiter,
} from './middleware/rate-limit.js';
import { startNotificationRetention } from './notifications/delete-expired-notifications.js';
import { PendingAuthCodes } from './pending-auth-codes.js';
import { createBillingRouter } from './routes/billing.js';
import { startCommandExpirySweep } from './routes/commands-device.js';
import { mountResourceRoutes } from './routes/mount-resource-routes.js';
import { registerSyncProfileRoute } from './routes/sync-profile.js';
import { teamPulseRouter } from './routes/team-pulse.js';
import { mountPublicWebRoutes } from './web/mount-public-web-routes.js';
import { ConnectionManager, SERVER_EPOCH } from './ws/connection-manager.js';
import { createWebSocketServer } from './ws/create-websocket-server.js';

// The Electron app is the only real client: packaged builds load the
// renderer from the custom `app://` scheme (see src/main/app/protocol.ts,
// APP_SCHEME/APP_NAME_LOWER), and local dev loads it from the electron-vite
// dev server (electron.vite.config.ts renderer.server.port). Both are fixed,
// known origins, so they're safe defaults regardless of server NODE_ENV.
// ALLOWED_ORIGINS lets a deploy add more (e.g. a staging renderer) without
// a code change.
const DEFAULT_ALLOWED_ORIGINS = ['app://chord', 'app://chord-canary', 'http://localhost:3001'];
const allowedOrigins = new Set([
  ...DEFAULT_ALLOWED_ORIGINS,
  ...(process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

// Outside production, accept ANY loopback origin regardless of port. The
// default list pins the renderer to :3001, but a dev machine can legitimately
// serve it elsewhere — electron-vite falling back to another port, a second
// stack, or 127.0.0.1 instead of localhost (a distinct CORS origin). Rejecting
// those surfaces in the renderer as an opaque "Failed to fetch" while WS keeps
// working, which is exactly the confusing state this guards against. Production
// (NODE_ENV=production) stays locked to the explicit allow-list above.
const isProduction = process.env.NODE_ENV === 'production';
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

// Read at import, so a bad value stops the server at boot. Unset keeps Express's
// own default: req.ip is the raw socket address, whatever X-Forwarded-For says.
// Behind the reverse proxy DEPLOYMENT.md documents it must be set, or every
// caller's req.ip is the proxy's and the IP-keyed limits (middleware/rate-limit.ts)
// put all concurrent sign-ins in one bucket meant for one caller.
const trustedProxyHops = readTrustedProxyHops();

// Real ones are far shorter: the desktop's state is 32 hex characters.
const MAX_AUTH_STATE_LENGTH = 256;
const MAX_AUTH_CODE_LENGTH = 1024;

export function createApp(
  connectionManager: ConnectionManager,
  pendingAuthCodes = new PendingAuthCodes()
) {
  // Read once per app, so an unknown flag name stops the server at boot (devstation-mg6u.90).
  const featureFlags = enabledFeatureFlags(process.env.CHORD_FEATURE_FLAGS);
  const app = express();

  if (trustedProxyHops !== null) app.set('trust proxy', trustedProxyHops);

  // Polar webhooks are HMAC-verified over the RAW request body, so this route
  // must register before the JSON parsers (which would consume and
  // re-serialize the body, breaking the signature) — and it stays above
  // requireAuth below: Polar authenticates with its signature, not a JWT.
  app.post(
    '/billing/webhooks/polar',
    express.raw({ type: 'application/json' }),
    handlePolarWebhook
  );
  mountJsonBodyParsers(app);
  app.use(
    cors({
      origin: (origin, callback) => {
        // No Origin header means the caller isn't a browser context (Electron
        // main-process fetch, server-to-server, curl) — nothing to reflect
        // credentials against, so it's safe to allow.
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        if (!isProduction && LOOPBACK_ORIGIN.test(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error(`Origin not allowed: ${origin}`));
      },
      credentials: true,
    })
  );

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      // The release this process runs (devstation-5s42): deploy.sh writes the tag
      // and commit to the unit's release.env and asserts version == tag. Outside a
      // deploy there is no release, so null rather than a made-up version.
      version: process.env.CHORD_RELEASE_TAG || null,
      commit: process.env.CHORD_RELEASE_COMMIT || null,
      epoch: SERVER_EPOCH,
      // The version handshake (devstation-mg6u.2): desktops below this are told to update.
      min_desktop_version: MIN_DESKTOP_VERSION,
      // The feature flags on for every desktop (devstation-mg6u.90): every registered flag named.
      flags: featureFlags,
    });
  });

  app.get('/auth/callback', authCallbackRateLimiter, (req, res) => {
    const { code, state = '' } = req.query;
    if (!code) {
      res.status(400).send('Missing authorization code');
      return;
    }
    if (
      typeof code !== 'string' ||
      typeof state !== 'string' ||
      code.length > MAX_AUTH_CODE_LENGTH ||
      state.length > MAX_AUTH_STATE_LENGTH
    ) {
      res.status(400).send('Invalid authorization code or state');
      return;
    }
    if (state && !pendingAuthCodes.add(state, code)) {
      console.error('[auth] too many sign-ins waiting for their desktop, refusing a new one');
      res.status(503).send('Too many sign-ins in progress. Try again in a few minutes.');
      return;
    }
    res.send(`
      <html><body style="font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f9fafb">
        <div style="text-align:center">
          <h2 style="color:#0d9488">Signed in to Chord</h2>
          <p style="color:#6b7280">You can close this tab and return to the app.</p>
        </div>
      </body></html>
    `);
  });

  app.get('/auth/poll', authPollRateLimiter, (req, res) => {
    const state = req.query.state as string;
    if (!state) {
      res.status(400).json({ error: 'Missing state' });
      return;
    }
    res.json({ code: pendingAuthCodes.take(state) });
  });

  // Signed-out web surface (P6): public artifact links and desktop handoff pages.
  mountPublicWebRoutes(app);

  // Every route below is the signed-in API only Chord clients call: a client that
  // names no version, or one below the minimum, is refused before any token work.
  // The routes above (health, sign-in, webhook, public web) stay open.
  app.use(requireClientVersion);
  app.use(requireAuth);
  app.use(userRateLimiter);

  app.get('/me', (req, res) => {
    const { user } = req as AuthenticatedRequest;
    res.json(user);
  });

  registerSyncProfileRoute(app, connectionManager);

  mountResourceRoutes(app, connectionManager);
  app.use('/billing', createBillingRouter());
  app.use('/team-pulse', teamPulseRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[chord-sync] unhandled error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: message });
    }
  });

  return app;
}

export function startServer(port: number) {
  const connectionManager = new ConnectionManager();
  const app = createApp(connectionManager);
  const server = createServer(app);
  const wss = createWebSocketServer(server, connectionManager);

  connectionManager.start();
  startCommandExpirySweep(connectionManager);
  startNotificationRetention();

  server.listen(port, () => {
    console.log(`[chord-sync] listening on port ${port}`);
    console.log(`[chord-sync] health: http://localhost:${port}/health`);
    console.log(`[chord-sync] websocket: ws://localhost:${port}/ws`);
    if (DEV_MODE) {
      console.log(`[chord-sync] DEV MODE — auth bypassed, no database required`);
    }
  });

  return { app, server, wss, connectionManager };
}
