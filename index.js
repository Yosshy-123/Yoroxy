/*
 * Entry point for the public server (npm start). Local mode is never
 * enabled here; scripts/start-local.mjs is the only entry point that
 * asks for it. See src/server/start.js.
 */
import { startServer } from './src/server/start.js';

startServer();
