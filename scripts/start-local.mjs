/*
 * Starts the server in local mode (npm run start:local): for running
 * Yoroxy on your own machine and using it from that same machine.
 *
 * Local mode (LOCAL=1, see src/server/config.js):
 *   - listens on 127.0.0.1 unless HOST is set to another loopback
 *     address, so nothing on the network can reach it;
 *   - proxied connections may reach loopback / private addresses, so
 *     local sites can be opened through the proxy;
 *   - no rate limit.
 *
 * PORT and HOST from the environment are honoured as usual. This is a
 * single process: it sets LOCAL and imports the entry point.
 */
process.env.LOCAL = '1';
await import('../index.js');
