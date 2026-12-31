/*
 * Operator configuration: the environment variables of config.js,
 * the destination classes and port/CIDR rules they drive, the byte
 * rate, the static request rate, and the metrics counters.
 *
 *   SRV-T13 readConfig: defaults, every variable, invalid values
 *   SRV-T8  destination filter: classes, metadata, CIDR, ports
 *   SRV-T8b a CIDR list with no reachable address, and source ranges covering everything
 *   SRV-T9  byte-rate bucket and metrics counters
 *   SRV-T10 static requests are rate-limited per client
 *   SRV-T10b static bodies spend their own byte bucket
 *   SRV-T11 ALLOWED_ORIGINS admits an embedding origin's upgrade
 *   SRV-T12 the byte rate caps a real transfer
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WISP, PacketCollector, connectPacket, wispAttempt, wispFetch, closeWs } from '../../support/wisp-client.mjs';
import { listenLoopback } from '../../support/in-process-server.mjs';
import { createServer } from '../../../src/server/create-server.js';
import { readConfig, unknownEnvWarnings } from '../../../src/server/config.js';
import { createByteRateLimiter } from '../../../src/server/rate-limit.js';
import { resolveLimits } from '../../../src/server/limits.js';
import { count, metricsSnapshot, resetMetrics } from '../../../src/server/metrics.js';
// is_ip_blocked and is_metadata_address are exported for
// tests alone; production reaches the same judgement
// through allowed_addresses and destination_cidrs_reachable.
import {
  BLOCKED_PORTS,
  allowed_addresses,
  check_stream_request,
  destination_cidrs_reachable,
  is_ip_blocked,
  is_metadata_address,
} from '../../../src/server/wisp/server/filter.js';
import { cidrsCoverAddressFamily, parseCidr } from '../../../src/server/ip-address.js';
import { normalize_hostname } from '../../../src/server/wisp/server/net.js';

describe('server: operator configuration', () => {
  it('SRV-T13: readConfig parses every variable and refuses invalid values', () => {
    const defaults = readConfig({});
    assert.equal(defaults.port, 8080);
    assert.equal(defaults.trustedProxy, 0);
    assert.equal(defaults.trustedProxyConfigured, false, 'unset is not an explicit 0');
    assert.equal(readConfig({ TRUSTED_PROXY: '0' }).trustedProxyConfigured, true,
      'an explicit 0 is the choice made');
    assert.equal(readConfig({ TRUSTED_PROXY: '0' }).trustedProxy, 0);
    assert.throws(
      () => readConfig({ TRUSTED_PROXY: '1' }, { local: true }),
      /TRUSTED_PROXY must be 0 in local mode/,
      'the local-mode refusal names the value required, not merely that it was set',
    );
    assert.equal(readConfig({ TRUSTED_PROXY: '0' }, { local: true }).trustedProxy, 0,
      'an explicit 0 is accepted in local mode');
    // Numeric values are decimal digits read as decimal:
    // leading zeros are accepted and never read as octal.
    assert.equal(readConfig({ PORT: '08080' }).port, 8080, 'PORT=08080 is port 8080');
    assert.equal(readConfig({ TRUSTED_PROXY: '01' }).trustedProxy, 1, 'TRUSTED_PROXY=01 is one hop');
    // A per-client cap above the total is accepted and never
    // binds: the total is the effective per-client ceiling.
    const capped = readConfig({
      MAX_WISP_CONNECTIONS_PER_CLIENT: '65536',
      MAX_WISP_CONNECTIONS_TOTAL: '512',
    });
    assert.equal(capped.limits.maxWispConnectionsPerClient, 65536);
    assert.equal(capped.limits.maxWispConnectionsTotal, 512);
    assert.equal(defaults.trustedProxySources, null);
    assert.equal(defaults.limits.maxWispConnectionsPerClient, 32);
    assert.equal(defaults.limits.maxWispConnectionsTotal, 512);
    assert.equal(defaults.limitProfile, 'standard');
    assert.equal(defaults.clientBytesPerSecond, 100 * 1024 * 1024);
    assert.equal(defaults.allowedOrigins, null);
    assert.equal(defaults.destinationCidrs, null);
    assert.deepEqual(defaults.destinationAccess, { private: false, linkLocal: false, loopback: false });
    assert.deepEqual(defaults.destinationPorts, { allowed: null, blocked: null });
    assert.equal(defaults.metricsLogIntervalSeconds, 0);

    const config = readConfig({
      TRUSTED_PROXY: '1',
      TRUSTED_PROXY_SOURCES: '10.0.0.0/8, 2001:db8::/32',
      LIMIT_PROFILE: 'small',
      MAX_WISP_CONNECTIONS_PER_CLIENT: '4',
      MAX_WISP_CONNECTIONS_TOTAL: '64',
      MAX_CLIENT_BYTES_PER_SECOND: '0',
      ALLOWED_ORIGINS: 'https://embed.example, http://localhost:3000',
      ALLOWED_DESTINATION_CIDRS: '203.0.113.0/24',
      ALLOW_PRIVATE_DESTINATIONS: '1',
      ALLOW_LINK_LOCAL_DESTINATIONS: '1',
      ALLOW_LOOPBACK_DESTINATIONS: '1',
      ALLOWED_DESTINATION_PORTS: '80,443',
      BLOCKED_DESTINATION_PORTS: '8080',
      METRICS_LOG_INTERVAL_SECONDS: '60',
    });
    assert.equal(config.trustedProxySources.length, 2);
    assert.equal(config.limits.maxWispConnectionsPerClient, 4, 'the override wins over the profile');
    assert.equal(config.limits.maxWispConnectionsTotal, 64);
    assert.equal(config.limits.streamLimitGlobal, 1024, 'the small profile scales the rest');
    assert.equal(config.limitProfile, 'small');
    assert.equal(config.clientBytesPerSecond, 0);
    assert.deepEqual(config.allowedOrigins, ['https://embed.example', 'http://localhost:3000']);
    assert.equal(config.destinationCidrs.length, 1);
    assert.deepEqual(config.destinationAccess, { private: true, linkLocal: true, loopback: true });
    assert.deepEqual(config.destinationPorts, { allowed: [80, 443], blocked: [8080] });
    assert.equal(config.metricsLogIntervalSeconds, 60);

    for (const env of [
      { TRUSTED_PROXY_SOURCES: '10.0.0.0/8' }, // no TRUSTED_PROXY
      { TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: 'not-a-cidr' },
      { LIMIT_PROFILE: 'huge' },
      // Inherited Object members are not profiles: each of these
      // once spread to an empty limits object and started anyway.
      { LIMIT_PROFILE: '__proto__' },
      { LIMIT_PROFILE: 'constructor' },
      { LIMIT_PROFILE: 'toString' },
      { MAX_WISP_CONNECTIONS_PER_CLIENT: '0' },
      { MAX_WISP_CONNECTIONS_TOTAL: '999999' },
      { MAX_CLIENT_BYTES_PER_SECOND: '-1' },
      { ALLOWED_ORIGINS: 'https://embed.example/path' },
      { ALLOWED_ORIGINS: 'ftp://embed.example' },
      { ALLOWED_ORIGINS: 'http://embed.example:0' }, // port 0 is no origin a browser spells
      { ALLOWED_ORIGINS: 'https://embed..example' }, // an empty host label likewise
      { ALLOWED_ORIGINS: 'https://.embed.example' },
      // The raw spelling is judged as an Origin header is
      // (serializedOrigin): a delimiter the URL parser erases
      // is refused, not silently normalized away.
      { ALLOWED_ORIGINS: 'https://embed.example/' }, // a lone slash is a path
      { ALLOWED_ORIGINS: 'https://embed.example?' },
      { ALLOWED_ORIGINS: 'https://embed.example#' },
      { ALLOWED_ORIGINS: 'https://@embed.example' }, // empty userinfo
      { ALLOWED_ORIGINS: 'https:\\\\embed.example' }, // backslashes for slashes
      { ALLOWED_ORIGINS: 'https://em\tbed.example' }, // whitespace in the name
      { ALLOWED_ORIGINS: 'https://%65mbed.example' }, // a percent spelling the parser would decode
      { ALLOWED_ORIGINS: 'https://127%2e0%2e0%2e1' }, // likewise, spelled into an address
      // Past the DNS lengths no browser Origin can spell the
      // name either: a label over 63, or the name over 253
      // with every label inside its bound.
      { ALLOWED_ORIGINS: `https://${'a'.repeat(64)}.example` },
      { ALLOWED_ORIGINS: `https://${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(62)].join('.')}` },
      { ALLOWED_DESTINATION_CIDRS: '203.0.113.0/33' },
      { ALLOWED_DESTINATION_CIDRS: 'fe80::1%eth0/64' }, // a zone id names an interface, not a range
      { ALLOWED_DESTINATION_CIDRS: '127.1/8' }, // IPv4 ranges are dotted quads only
      { ALLOWED_DESTINATION_CIDRS: '0177.0.0.1/8' },
      { ALLOWED_DESTINATION_CIDRS: '0x7f000001/8' },
      { ALLOWED_DESTINATION_CIDRS: '[10.0.0.0]/8' }, // brackets are IPv6 spelling
      { ALLOW_PRIVATE_DESTINATIONS: 'yes' },
      { ALLOWED_DESTINATION_PORTS: '80,,443' },
      { BLOCKED_DESTINATION_PORTS: '0' },
      { METRICS_LOG_INTERVAL_SECONDS: '2147484' }, // past the Node timer's millisecond range
    ]) {
      assert.throws(() => readConfig(env), JSON.stringify(env));
    }

    // Spellings the URL parser normalizes as it does an
    // Origin header are accepted and stored in the parser's
    // spelling: case, a spelled-out default port, a Unicode
    // IDN name (stored as punycode) and a loose IPv4 form.
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'https://münchen.example' }).allowedOrigins,
      ['https://xn--mnchen-3ya.example'], 'a Unicode IDN entry is stored as punycode');
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'http://127.1' }).allowedOrigins,
      ['http://127.0.0.1'], 'a loose IPv4 entry is stored as the address it names');
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'http://0x7f000001' }).allowedOrigins,
      ['http://127.0.0.1'], 'a hex IPv4 entry likewise');

    // The Wisp caps' ranges have one definition (limits.js):
    // the environment variables accept exactly its boundaries,
    // and a refusal names the variable that was wrong - a cap
    // error is not prefixed LIMIT_PROFILE, and a profile error
    // is, with the resolveLimits error as its cause.
    assert.equal(
      readConfig({ MAX_WISP_CONNECTIONS_PER_CLIENT: '65536' }).limits.maxWispConnectionsPerClient,
      65536, 'the per-client cap boundary is accepted');
    assert.equal(
      readConfig({ MAX_WISP_CONNECTIONS_TOTAL: '65536' }).limits.maxWispConnectionsTotal,
      65536, 'the total cap boundary is accepted');
    assert.throws(
      () => readConfig({ MAX_WISP_CONNECTIONS_PER_CLIENT: '65537' }),
      (err) => /MAX_WISP_CONNECTIONS_PER_CLIENT/.test(err.message) &&
        !err.message.startsWith('LIMIT_PROFILE'),
      'a cap refusal names its own variable, not LIMIT_PROFILE',
    );
    assert.throws(
      () => readConfig({ LIMIT_PROFILE: 'huge' }),
      (err) => err.message.startsWith('LIMIT_PROFILE: unknown limit profile') &&
        err.cause instanceof Error,
      'a profile refusal is prefixed LIMIT_PROFILE and keeps its cause',
    );

    // Bounds that bind something are the only bounds: the
    // byte rate has no upper bound (0 already spells
    // unlimited) and neither has the hop count, and the
    // metrics interval is bounded only where its milliseconds
    // leave the Node timer's 32-bit range and would run every
    // millisecond instead. Exact representation is the one
    // bound the unbounded variables still meet: a digit
    // string past the safe integers would be read as a
    // different number than the one spelled, or as Infinity,
    // so it is refused instead of silently becoming either.
    assert.equal(
      readConfig({ MAX_CLIENT_BYTES_PER_SECOND: '1073741825' }).clientBytesPerSecond,
      1073741825, 'a byte rate past 1 GiB/s is accepted');
    assert.equal(
      readConfig({ METRICS_LOG_INTERVAL_SECONDS: '2147483' }).metricsLogIntervalSeconds,
      2147483, 'the timer-range boundary is accepted');
    assert.equal(
      readConfig({ TRUSTED_PROXY: String(Number.MAX_SAFE_INTEGER) }).trustedProxy,
      Number.MAX_SAFE_INTEGER, 'the largest exactly-spelled hop count is accepted');
    for (const env of [
      { TRUSTED_PROXY: '9007199254740993' }, // read back as ...992, not what was spelled
      { TRUSTED_PROXY: '9'.repeat(400) }, // read back as Infinity
      { MAX_CLIENT_BYTES_PER_SECOND: '9007199254740993' },
      { MAX_CLIENT_BYTES_PER_SECOND: '9'.repeat(400) },
    ]) {
      assert.throws(() => readConfig(env), JSON.stringify(env));
    }
    // HOST refuses every control character, the C1 range
    // included: it is echoed in the listen-failure log line,
    // where a CSI could repaint it, and no host name or
    // address spells one.
    for (const code of [0x1f, 0x7f, 0x80, 0x85, 0x9b, 0x9f]) {
      assert.throws(
        () => readConfig({ HOST: `a${String.fromCodePoint(code)}b.example` }),
        /HOST/, `HOST carrying U+${code.toString(16).padStart(4, '0')} is refused`);
    }

    // A refusal names the variable and the requirement, never
    // the value supplied: start.js logs the message, and a value
    // can carry credentials (an origin with userinfo, including
    // in a list refused for an empty entry elsewhere) or
    // internal addresses. Every refusal shape is checked with
    // the same marker in the offending value.
    const marker = 's3cr3t-marker';
    for (const [env, options, named] of [
      [{ ALLOWED_ORIGINS: `https://user:${marker}@embed.example` }, {}, /ALLOWED_ORIGINS/],
      [{ ALLOWED_ORIGINS: `https://user:${marker}@embed.example,,https://x.example` }, {}, /ALLOWED_ORIGINS/],
      [{ ALLOWED_ORIGINS: marker }, {}, /ALLOWED_ORIGINS/],
      [{ TRUSTED_PROXY: '1', TRUSTED_PROXY_SOURCES: marker }, {}, /TRUSTED_PROXY_SOURCES/],
      [{ ALLOWED_DESTINATION_CIDRS: marker }, {}, /ALLOWED_DESTINATION_CIDRS/],
      [{ ALLOWED_DESTINATION_PORTS: `80,,${marker}` }, {}, /ALLOWED_DESTINATION_PORTS/],
      [{ PORT: marker }, {}, /PORT/],
      [{ ALLOW_PRIVATE_DESTINATIONS: marker }, {}, /ALLOW_PRIVATE_DESTINATIONS/],
      [{ LIMIT_PROFILE: marker }, {}, /LIMIT_PROFILE/],
      [{ HOST: `${marker} example` }, {}, /HOST/],
      [{ HOST: `[${marker}]` }, {}, /HOST/],
      [{ HOST: `${marker}.example` }, { local: true }, /HOST/],
    ]) {
      assert.throws(
        () => readConfig(env, options),
        (err) => named.test(err.message) && !err.message.includes(marker),
        `${Object.keys(env)[0]} refusal names the variable without echoing its value`,
      );
    }
    assert.throws(
      () => resolveLimits(marker),
      (err) => /unknown limit profile/.test(err.message) && !err.message.includes(marker),
      'a profile refusal does not echo the profile supplied',
    );
    assert.throws(
      () => resolveLimits('standard', { maxHttpConnections: marker }),
      (err) => /maxHttpConnections/.test(err.message) && !err.message.includes(marker),
      'a limit refusal names the key without echoing its value',
    );

    // The same inherited-name trap on the override side, and the
    // ordinary paths still resolve complete limits.
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.throws(
        () => resolveLimits('standard', JSON.parse(`{"${key}": 5}`)),
        /unknown limit/,
        `override ${key} is unknown, not inherited`,
      );
      assert.throws(() => resolveLimits(key), /unknown limit profile/, `profile ${key}`);
    }
    // Duplicates are dropped after normalization, so the counts
    // the start-up log prints are the effective ones: a default
    // port spelled out is the same origin, host bits do not make
    // a second CIDR range, and a port in both lists is blocked
    // and leaves the allow list.
    const deduped = readConfig({
      ALLOWED_ORIGINS: 'https://embed.example:443, https://embed.example, http://localhost:3000, http://localhost:3000',
      ALLOWED_DESTINATION_CIDRS: '10.0.0.1/8, 10.0.0.0/8, ::ffff:10.0.0.0/104, 192.168.0.0/16',
      ALLOWED_DESTINATION_PORTS: '80,443,443,8080',
      BLOCKED_DESTINATION_PORTS: '8080,8080',
    });
    assert.deepEqual(deduped.allowedOrigins, ['https://embed.example', 'http://localhost:3000']);
    // A single trailing dot is a distinct origin a browser can
    // spell, so it is kept as spelled, unlike the empty labels
    // refused above.
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'https://embed.example.' }).allowedOrigins,
      ['https://embed.example.']);
    // The DNS lengths themselves are spellable and accepted: a
    // 63-character label, a 253-character name, and that name
    // with its trailing dot, which is set aside for the length
    // judgement. An address literal is not a name and is not
    // length-judged.
    const label63 = 'a'.repeat(63);
    const name253 = [label63, 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)].join('.');
    assert.equal(name253.length, 253);
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: `https://${label63}.example` }).allowedOrigins,
      [`https://${label63}.example`]);
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: `https://${name253}` }).allowedOrigins,
      [`https://${name253}`]);
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: `https://${name253}.` }).allowedOrigins,
      [`https://${name253}.`]);
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'https://[::1], https://127.0.0.1' }).allowedOrigins,
      ['https://[::1]', 'https://127.0.0.1']);
    // Case and a Unicode IDN name still normalize, as they do
    // on the Origin header side of the shared judgement.
    assert.deepEqual(
      readConfig({ ALLOWED_ORIGINS: 'HTTPS://EMBED.example' }).allowedOrigins,
      ['https://embed.example']);
    assert.equal(deduped.destinationCidrs.length, 2, 'one 10/8 however spelled, plus 192.168/16');
    assert.deepEqual(deduped.destinationPorts, { allowed: [80, 443], blocked: [8080] });
    const emptied = readConfig({
      ALLOWED_DESTINATION_PORTS: '8080',
      BLOCKED_DESTINATION_PORTS: '8080',
    });
    assert.deepEqual(emptied.destinationPorts.allowed, [],
      'an allow list emptied by the block list stays set and allows nothing');
    // A built-in blocked port named in either list changes
    // nothing - it is refused whatever the lists say - so it
    // leaves both, and the counts the start-up log prints are
    // the effective ones. An allow list of only built-in ports
    // stays set and empty; a block list of only built-in ports
    // adds nothing and reads as unset.
    const builtin = readConfig({
      ALLOWED_DESTINATION_PORTS: '22,5986,80,443',
      BLOCKED_DESTINATION_PORTS: '22,3269,5005,5678,8080',
    });
    assert.deepEqual(builtin.destinationPorts, { allowed: [80, 443], blocked: [8080] },
      'built-in blocked ports leave both operator lists');
    const builtinOnly = readConfig({
      ALLOWED_DESTINATION_PORTS: '22,25',
      BLOCKED_DESTINATION_PORTS: '22',
    });
    assert.deepEqual(builtinOnly.destinationPorts, { allowed: [], blocked: null },
      'an allow list emptied by the built-in set stays [], a block list emptied by it is null');
    assert.deepEqual(
      readConfig({ ALLOWED_DESTINATION_PORTS: '9222' }).destinationPorts.allowed, [],
      'the Chrome DevTools Protocol default cannot be unblocked by the allow list');

    const resolved = resolveLimits('small', { maxWispConnectionsTotal: 64 });
    assert.equal(resolved.maxWispConnectionsTotal, 64);
    assert.ok(Object.values(resolved).every((v) => Number.isInteger(v) && v > 0),
      'every limit is a positive integer, none silently empty');
  });

  it('SRV-T13b: a mistyped variable name warns at startup, unrelated variables do not', () => {
    // Near misses: one letter out, a transposed pair, the
    // wrong case, a missing underscore, and LOCAL, which
    // selects nothing (local mode is the entry point's).
    const warnings = unknownEnvWarnings({
      TRUSTED_PROXYY: '1',
      TRUSTED_PORXY: '1',
      trusted_proxy: '1',
      TRUSTEDPROXY: '1',
      LOCAL: '1',
      local: '1',
      Local: '1',
      MAX_CLIENT_BYTES_PER_SECONDS: '1',
    });
    assert.equal(warnings.length, 8, 'every near miss warns once');
    assert.ok(warnings.some((w) => w.startsWith('TRUSTED_PROXYY ') && w.includes('TRUSTED_PROXY')),
      'the warning names the variable meant');
    assert.ok(warnings.some((w) => w.startsWith('LOCAL ') && w.includes('start:local')),
      'LOCAL names the entry point that selects local mode');
    assert.ok(warnings.some((w) => w.startsWith('local ') && w.includes('start:local')),
      'a lowercase local is the same mistyped selection, not silence');
    // The inherited environment is not warned about, and a
    // correctly spelled variable is not a near miss.
    assert.deepEqual(unknownEnvWarnings({
      HOME: '/home/x', HOSTNAME: 'box', PATH: '/usr/bin', PWD: '/',
      SHELL: '/bin/sh', USER: 'x', LANG: 'C', NODE_ENV: 'production',
      PORT: '8080', TRUSTED_PROXY: '0',
    }), [], 'unrelated and known variables draw no warning');
  });

  it('SRV-T8: destination classes are separate, metadata is always refused, CIDR and ports narrow', () => {
    const none = { loopback: false, private: false, linkLocal: false, carrierGradeNat: false, ownAddress: false };
    assert.equal(is_ip_blocked('8.8.8.8', none), false, 'public unicast');
    assert.equal(is_ip_blocked('127.0.0.1', none), true);
    assert.equal(is_ip_blocked('127.0.0.1', { ...none, loopback: true }), false);
    assert.equal(is_ip_blocked('192.168.1.1', { ...none, loopback: true }), true,
      'loopback permission does not open the private network');
    assert.equal(is_ip_blocked('192.168.1.1', { ...none, private: true }), false);
    assert.equal(is_ip_blocked('169.254.1.1', { ...none, private: true }), true,
      'private permission does not open link-local');
    assert.equal(is_ip_blocked('169.254.1.1', { ...none, linkLocal: true }), false);
    assert.equal(is_ip_blocked('100.64.1.1', { ...none, private: true }), true,
      'carrier-grade NAT is its own class at the filter');
    assert.equal(is_ip_blocked('100.64.1.1', { ...none, carrierGradeNat: true }), false);

    // Metadata and platform endpoints: refused under every policy,
    // including allow-all and a CIDR allow-list that contains the
    // address. The Azure WireServer address is ordinary unicast,
    // so it is refused with every class closed too, not only when
    // a class is opened.
    for (const address of [
      '169.254.169.254', '169.254.170.2', '169.254.170.23',
      '100.100.100.200', '168.63.129.16', '169.254.0.23',
      '169.254.42.42', 'fd00:42::42', 'fd00:ec2::254',
      'fd00:ec2::23', 'fd20:ce::254', 'fd00:a9fe:a9fe::1',
      'fe80::a9fe:a9fe', 'fd00:baba::254', 'fd00:c1::a9fe:a9fe',
      // A zone id names the interface, not another address: a
      // DNS answer spelled with one is the same metadata
      // address, not a neighbour the list does not name.
      'fe80::a9fe:a9fe%eth0', 'fd00:ec2::254%eth0',
      '::ffff:169.254.169.254',
      '::ffff:168.63.129.16', '::ffff:0:169.254.169.254',
      '::ffff:0:a83f:8110',
    ]) {
      assert.equal(is_metadata_address(address), true, address);
      assert.equal(is_ip_blocked(address, none), true, `${address} with every class closed`);
      assert.equal(is_ip_blocked(address, true), true, `${address} under allow-all`);
    }

    // IPv6 outside the global unicast range 2000::/3: ipaddr.js
    // classifies these as unicast, but they are refused for
    // everyone, like the reserved ranges. Inside the range, and
    // an IPv4-mapped public address (unwrapped to IPv4), stay
    // reachable with every class closed.
    for (const address of ['1fff::1', '4000::1', '8000::1']) {
      assert.equal(is_ip_blocked(address, none), true, address);
      assert.equal(is_ip_blocked(address, true), true, `${address} under allow-all`);
    }
    for (const address of ['2001:4860:4860::8888', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      assert.equal(is_ip_blocked(address, none), false, address);
    }
    const metadataCidr = [parseCidr('169.254.0.0/16')];
    assert.equal(is_ip_blocked('169.254.169.254', true, metadataCidr), true);
    assert.equal(is_ip_blocked('169.254.1.1', true, metadataCidr), false);

    // IPv4-compatible embeddings (::/96): refused under every
    // policy, like the NAT64 embeddings, whatever the
    // embedded address is and however it is spelled - ipaddr.js
    // classifies the hex form as unicast and unwraps the dotted
    // form as IPv4-mapped, so neither spelling may slip through
    // as its embedded class. A CIDR allow-list containing ::/96
    // does not open them either.
    for (const address of [
      '::127.0.0.1', // loopback, dotted
      '::7f00:1', // loopback, hex
      '::a9fe:a9fe', // link-local / metadata, hex
      '::192.168.1.1', // private, dotted
      '::c0a8:101', // private, hex
      '::8.8.8.8', // public, dotted
      '::808:808', // public, hex
    ]) {
      assert.equal(is_ip_blocked(address, none), true, address);
      assert.equal(is_ip_blocked(address, true), true, `${address} under allow-all`);
    }
    assert.equal(is_ip_blocked('::a9fe:a9fe', true, [parseCidr('::/96')]), true,
      'a CIDR allow-list containing ::/96 does not open IPv4-compatible embeddings');
    // :: and ::1 are not embeddings: judged as unspecified /
    // loopback, as before.
    for (const address of ['::', '::1']) {
      assert.equal(is_ip_blocked(address, none), true, address);
      assert.equal(is_ip_blocked(address, { ...none, loopback: true }), false,
        `${address} under loopback permission`);
      assert.equal(is_ip_blocked(address, true), false, `${address} under allow-all`);
    }

    // SIIT embeddings (::ffff:0:0:0/96): unwrapped to the
    // embedded IPv4 address like the IPv4-mapped form, so the
    // embedded address's class decides - a DNS answer in this
    // form gets the same answer as the literal destination,
    // which normalize_hostname (net.js) reduces to the IPv4
    // address before lookup. Closed class: refused; that class
    // opened (and no other): reachable; a public embedding
    // needs no class. The metadata embeddings are in the
    // metadata list above.
    for (const [address, embedded, addressClass] of [
      ['::ffff:0:7f00:1', '127.0.0.1', 'loopback'],
      ['::ffff:0:127.0.0.1', '127.0.0.1', 'loopback'], // dotted spelling
      ['::ffff:0:a00:1', '10.0.0.1', 'private'],
      ['::ffff:0:a9fe:101', '169.254.1.1', 'linkLocal'],
      ['::ffff:0:6440:101', '100.64.1.1', 'carrierGradeNat'],
      ['::ffff:0:808:808', '8.8.8.8', null],
    ]) {
      assert.equal(normalize_hostname(address), embedded, `${address} as a literal`);
      for (const policy of [none, true,
        { ...none, loopback: true }, { ...none, private: true },
        { ...none, linkLocal: true }, { ...none, carrierGradeNat: true }]) {
        assert.equal(is_ip_blocked(address, policy), is_ip_blocked(embedded, policy),
          `${address} judged as ${embedded}`);
      }
      assert.equal(is_ip_blocked(address, none), addressClass !== null,
        `${address} with every class closed`);
      if (addressClass) {
        assert.equal(is_ip_blocked(address, { ...none, [addressClass]: true }), false,
          `${address} with ${addressClass} opened`);
      }
    }
    // The other embeddings are not unwrapped: NAT64 (both
    // prefixes), 6to4 and Teredo stay refused for everyone,
    // public embedded address included, on the literal path
    // and as a DNS answer alike.
    for (const address of [
      '64:ff9b::808:808', '64:ff9b:1::808:808',
      '2002:808:808::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    ]) {
      assert.equal(is_ip_blocked(address, none), true, address);
      assert.equal(is_ip_blocked(address, true), true, `${address} under allow-all`);
      assert.equal(is_ip_blocked(normalize_hostname(address), true), true,
        `${address} as a literal under allow-all`);
    }
    // A SIIT CIDR is the embedded IPv4 range: the prefix counts
    // the 96 embedding bits first, so /120 is the embedded /24,
    // and the plain, mapped and SIIT spellings of an address in
    // it are judged the same.
    const siitCidr = [parseCidr('::ffff:0:10.0.0.0/120')];
    assert.deepEqual(siitCidr, [parseCidr('10.0.0.0/24')]);
    assert.equal(is_ip_blocked('::ffff:0:a00:1', { ...none, private: true }, siitCidr), false);
    assert.equal(is_ip_blocked('10.0.0.1', { ...none, private: true }, siitCidr), false);
    assert.equal(is_ip_blocked('::ffff:0:a00:101', { ...none, private: true }, siitCidr), true,
      'outside the embedded /24');

    // A CIDR allow-list narrows public destinations too.
    const cidrs = [parseCidr('8.8.8.0/24')];
    assert.equal(is_ip_blocked('8.8.8.8', none, cidrs), false);
    assert.equal(is_ip_blocked('1.1.1.1', none, cidrs), true, 'outside the allow-list');

    // This host's own interface addresses need the ownAddress
    // class even when their range class is open: 127.0.0.1 is on
    // the loopback interface, so loopback permission alone does
    // not make it dialable, and ownAddress permission does. The
    // set is read fresh for the answer being judged (filter.js),
    // never from a timed cache.
    const loopbackOnly = { ...none, loopback: true };
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: loopbackOnly }, ['127.0.0.1']),
      [],
      'an own interface address without the ownAddress class',
    );
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: { ...loopbackOnly, ownAddress: true } }, ['127.0.0.1']),
      ['127.0.0.1'],
    );
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: none }, ['8.8.8.8']),
      ['8.8.8.8'],
      'ordinary unicast is not an own address',
    );
    // The same own-address judgement in the other spellings a
    // candidate can arrive in: the IPv6 loopback interface, and
    // IPv4-mapped and SIIT candidates naming the IPv4 interface.
    // The candidate is parsed once and compared in canonical
    // form (filter.js), so no spelling slips past as a
    // different address, and the answer keeps its own spelling
    // when the class is open.
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: loopbackOnly }, ['::1']),
      [],
      'the IPv6 own interface address without the ownAddress class',
    );
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: loopbackOnly }, ['::ffff:127.0.0.1']),
      [],
      'a mapped candidate naming an own IPv4 interface address',
    );
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: loopbackOnly }, ['::ffff:0:7f00:1']),
      [],
      'a SIIT candidate naming an own IPv4 interface address',
    );
    assert.deepEqual(
      allowed_addresses({ destinationPolicy: loopbackOnly }, ['::1%lo']),
      [],
      'a zone-id candidate naming an own interface address',
    );
    assert.deepEqual(
      allowed_addresses(
        { destinationPolicy: { ...loopbackOnly, ownAddress: true } },
        ['::ffff:127.0.0.1', '8.8.8.8'],
      ),
      ['::ffff:127.0.0.1', '8.8.8.8'],
      'with the class open, answers keep their own spellings',
    );

    // Ports: the built-in blocked set, the operator block list, and
    // an allow list that cannot unblock the built-in set. The set
    // filter.js enforces, the list SECURITY.md prints and the
    // ports refused here are one set: a port added to one and not
    // the others fails. The TLS forms of WinRM (5986) and the
    // LDAP global catalog (3269) and the JDWP (5005) and debugpy
    // (5678) conventional defaults are in it.
    const tcp = 1;
    const blockedPorts = [22, 23, 25, 53, 111, 135, 139, 161, 389, 445, 465, 587, 636, 1433, 2049, 2375, 2379, 3268, 3269, 3306, 3389, 5005, 5432, 5678, 5900, 5985, 5986, 6379, 9200, 9222, 9229, 10250, 11211, 27017];
    assert.deepEqual([...BLOCKED_PORTS].sort((a, b) => a - b), blockedPorts,
      'BLOCKED_PORTS is the set this test refuses port by port');
    const security = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..', 'SECURITY.md'), 'utf8');
    const printed = security.match(/debugging endpoints are denied: ([\d, and]+)\./);
    assert.ok(printed, 'SECURITY.md prints the blocked port list');
    assert.deepEqual(printed[1].match(/\d+/g).map(Number), blockedPorts,
      'the SECURITY.md list is the enforced set');
    for (const port of blockedPorts) {
      assert.equal(check_stream_request(tcp, 'example.com', port), WISP.HOST_BLOCKED,
        `port ${port} is refused HostBlocked`);
    }
    for (const port of [80, 443, 8080, 8443]) {
      assert.equal(check_stream_request(tcp, 'example.com', port), 0, `port ${port} is open`);
    }
    assert.notEqual(check_stream_request(tcp, 'example.com', 8080, { allowed: null, blocked: [8080] }), 0);
    assert.equal(check_stream_request(tcp, 'example.com', 443, { allowed: [80, 443], blocked: null }), 0);
    assert.notEqual(check_stream_request(tcp, 'example.com', 8080, { allowed: [80, 443], blocked: null }), 0,
      'outside the allow list');
    assert.notEqual(check_stream_request(tcp, 'example.com', 22, { allowed: [22, 443], blocked: null }), 0,
      'the allow list cannot unblock a built-in blocked port');
    assert.notEqual(check_stream_request(tcp, 'example.com', 9222, { allowed: [9222], blocked: null }), 0,
      'the allow list cannot unblock the Chrome DevTools Protocol default');

    // Destination shape: a hostname, an IPv4 literal and an
    // IPv6 literal (mapped included) may proceed to lookup;
    // a name that is neither is InvalidInfo. The hostname
    // shape is judged before the address parse (filter.js),
    // which must not change any of these outcomes.
    for (const destination of ['example.com', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8',
      // An IPv6 literal in its URL form, brackets included, and
      // the transport's encoded-hostname form of one.
      '[2606:4700:4700::1111]', '[::1]', 'yoroxy-ipv6---1.invalid']) {
      assert.equal(check_stream_request(tcp, destination, 443), 0, destination);
    }
    for (const destination of ['bad..name', '-bad.example', 'exa mple.com', '::ffff:999.1.1.1',
      '[8.8.8.8]', '[::1', '::1]', '[fe80::1%25eth0]']) {
      assert.notEqual(check_stream_request(tcp, destination, 443), 0, destination);
    }
    // The 253-character bound is the name's, a trailing dot
    // aside: the longest name spelled with its dot proceeds,
    // and a name past the bound is InvalidInfo with or
    // without the dot.
    const label63 = 'a'.repeat(63);
    const name253 = [label63, label63, label63, 'b'.repeat(61)].join('.');
    assert.equal(name253.length, 253);
    assert.equal(check_stream_request(tcp, name253, 443), 0, 'a 253-character name');
    assert.equal(check_stream_request(tcp, `${name253}.`, 443), 0,
      'a 253-character name with a trailing dot');
    assert.notEqual(check_stream_request(tcp, `${name253}x`, 443), 0,
      'a 254-character name');
    assert.notEqual(check_stream_request(tcp, `${name253}x.`, 443), 0,
      'a 254-character name with a trailing dot');
  });

  it('SRV-T8b: a CIDR list can hold no reachable address, and source ranges can cover everything', () => {
    // The start-up warnings (start.js) judge whole lists, which
    // per-address membership cannot: a range wholly inside an
    // unopened class or always-refused space is empty however
    // many addresses it names, and a range straddling a class
    // boundary is reachable by the part outside it.
    const none = { loopback: false, private: false, linkLocal: false, carrierGradeNat: false, ownAddress: false };
    const reachable = (cidrs, policy) =>
      destination_cidrs_reachable(cidrs.map(parseCidr), policy);
    assert.equal(reachable(['10.0.0.0/8'], none), false, 'private only, private not opened');
    assert.equal(reachable(['10.0.0.0/8'], { ...none, private: true }), true);
    assert.equal(reachable(['10.0.0.0/7'], none), true,
      'straddling into public space: reachable by its public part');
    assert.equal(reachable(['10.0.0.0/8', '192.168.0.0/16'], none), false,
      'every range in an unopened class');
    assert.equal(reachable(['10.0.0.0/8', '8.8.8.0/24'], none), true,
      'one reachable range is enough');
    assert.equal(reachable(['169.254.169.254/32'], { ...none, linkLocal: true }), false,
      'a metadata address alone, though link-local is opened around it');
    assert.equal(reachable(['169.254.0.0/16'], { ...none, linkLocal: true }), true,
      'the link-local range around the metadata addresses');
    assert.equal(reachable(['168.63.129.16/32'], none), false,
      'the WireServer platform endpoint is unicast and still always refused');
    assert.equal(reachable(['fd00:ec2::254/128'], { ...none, private: true }), false,
      'IPv6 metadata inside an opened class');
    assert.equal(reachable(['fd00:baba::254/128'], { ...none, private: true }), false,
      'Alibaba Cloud IPv6 metadata inside an opened class');
    assert.equal(reachable(['fd00:c1::a9fe:a9fe/128'], { ...none, private: true }), false,
      'the Oracle platform endpoint inside an opened class');
    assert.equal(reachable(['224.0.0.0/3'], true), false,
      'multicast and reserved together, under allow-all');
    assert.equal(reachable(['2001:db8::/32'], true), false, 'documentation range');
    assert.equal(reachable(['::/96'], true), true,
      ':: and ::1 are unspecified/loopback, not embeddings');
    assert.equal(reachable(['127.0.0.1/32'], { ...none, loopback: true }), false,
      'this host\'s own address without the ownAddress class');
    assert.equal(
      reachable(['127.0.0.1/32'], { ...none, loopback: true, ownAddress: true }),
      true,
    );
    assert.equal(reachable(['100.64.0.0/10'], { ...none, private: true }), false,
      'carrier-grade NAT is not opened by the private class at the filter');
    assert.equal(reachable(['100.64.0.0/10'], { ...none, carrierGradeNat: true }), true);
    // A SIIT CIDR is judged as the embedded IPv4 range it
    // parses to, like the candidate judgement (SRV-T8).
    assert.equal(reachable(['::ffff:0:10.0.0.0/120'], none), false,
      'SIIT-embedded private range, private not opened');
    assert.equal(reachable(['::ffff:0:10.0.0.0/120'], { ...none, private: true }), true);
    assert.equal(reachable(['::ffff:0:8.8.8.0/120'], none), true,
      'SIIT-embedded public range');

    // Trusted-proxy sources covering every address restrict
    // nothing; covering one family restricts no source of
    // that family and still restricts the other, and halves
    // that meet cover what neither covers alone.
    const coversAll = (cidrs) => {
      const parsed = cidrs.map(parseCidr);
      return cidrsCoverAddressFamily(parsed, 4) &&
        cidrsCoverAddressFamily(parsed, 6);
    };
    const coversFamily = (cidrs, family) =>
      cidrsCoverAddressFamily(cidrs.map(parseCidr), family);
    assert.equal(coversFamily(['0.0.0.0/0'], 4), true);
    assert.equal(coversFamily(['0.0.0.0/0'], 6), false);
    assert.equal(coversFamily(['::/0'], 6), true);
    assert.equal(coversFamily(['::/0'], 4), false);
    assert.equal(coversFamily(['0.0.0.0/1', '128.0.0.0/1'], 4), true,
      'halves that meet cover the family');
    assert.equal(coversFamily(['10.0.0.0/8'], 4), false);
    assert.equal(coversAll(['0.0.0.0/0', '::/0']), true);
    assert.equal(coversAll(['0.0.0.0/0']), false, 'native IPv6 sources still restricted');
    assert.equal(coversAll(['::/0']), false, 'IPv4 sources still restricted');
    assert.equal(coversAll(['0.0.0.0/1', '128.0.0.0/1', '::/1', '8000::/1']), true,
      'the union, not any single range');
    assert.equal(coversAll(['0.0.0.0/1', '::/0']), false, 'half of IPv4 is not all of it');
    assert.equal(coversAll(['10.0.0.0/8', 'fd00::/8']), false);
  });

  it('SRV-T9: the byte-rate bucket charges debt in full per client and metrics count without naming anyone', async () => {
    // The bucket alone: which directions charge it is the
    // stream tasks' wiring (connection.js), and a real
    // transfer paced by it is SRV-T12. No upstream pacing
    // test is added for the second call site - it charges
    // through the same waitBytes as the downstream one
    // SRV-T12 times, so a second timing test would measure
    // the same bucket again.
    let now = 0;
    const limiter = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => now,
    });
    assert.equal(limiter.waitMs('a', 2000), 0, 'the burst is free');
    assert.equal(limiter.waitMs('a', 1000), 1000, 'past the burst, bytes wait at the rate');
    // Parallel streams of one client queue behind each other's
    // debt in full: the tenth further kilobyte waits ten
    // seconds, not the same capped wait as the first. A debt
    // cap here forgave the excess and let every stream move
    // together after one capped pause.
    for (let i = 2; i <= 10; i++) {
      assert.equal(limiter.waitMs('a', 1000), i * 1000, `parallel charge ${i} queues behind the debt`);
    }
    assert.equal(limiter.waitMs('b', 2000), 0, 'another client has its own bucket');
    now = 2000;
    assert.equal(limiter.waitMs('a', 1000), 9000, 'charged debt is not forgiven by waiting a little');
    now = 20000;
    assert.equal(limiter.waitMs('a', 1000), 0, 'the bucket refills once the charged time has passed');
    limiter.dispose();
    assert.throws(() => createByteRateLimiter({ bytesPerSecond: 0 }));

    // Overflow debt survives the table pressure that created it,
    // as in the token bucket (SEC-T6e): unknown keys keep sharing
    // the overflow bucket until it refills to full, even once the
    // table could make room, so the shared debt is not forgiven
    // when the pressure eases.
    let t = 0;
    const pressured = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => t, sweepIntervalMs: 1e9, maxClients: 1,
    });
    assert.equal(pressured.waitMs('a', 2000), 0);
    assert.equal(pressured.waitMs('b', 2000), 0, 'an unknown key shares the overflow burst');
    assert.equal(pressured.waitMs('c', 2000), 2000, 'and queues behind its debt');
    t = 2000;
    assert.equal(pressured.waitMs('d', 1000), 1000,
      'pressure eased, but the overflow debt still governs unknown keys');
    t = 5000;
    assert.equal(pressured.waitMs('e', 2000), 0,
      'once the overflow bucket is full again, an unknown key gets its own burst');
    assert.equal(pressured.waitMs('e', 1000), 1000, 'charged to that own bucket');
    pressured.dispose();

    // The sweep drops only buckets refilled to full: a bucket
    // in debt idling past several sweeps keeps its debt (the
    // shared table judges the refilled value, not the stored
    // negative sign or idle time alone), so sweeping cannot
    // forgive it.
    let sweepNow = 0;
    const swept = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => sweepNow, sweepIntervalMs: 5,
    });
    assert.equal(swept.waitMs('a', 10000), 8000, 'a charge far past the burst is debt');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(swept.waitMs('a', 1000), 9000, 'sweeps do not forgive the debt');
    sweepNow = 20000;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(swept.waitMs('a', 2000), 0, 'once refilled, the full burst is there');
    swept.dispose();

    // Discarded bytes nobody waits out stop at one burst of
    // debt (chargeDiscarded): however much churn discards, the
    // next delivered chunk waits behind at most the burst
    // plus its own charge, not the whole discarded volume.
    // Delivered debt past the floor is neither deepened nor
    // forgiven by a discarded charge.
    let discardNow = 0;
    const discarded = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => discardNow,
    });
    discarded.chargeDiscarded('a', 100000);
    discarded.chargeDiscarded('a', 100000);
    assert.equal(discarded.waitMs('a', 1000), 3000,
      'discarded debt stops at the burst floor');
    assert.equal(discarded.waitMs('b', 10000), 8000, 'delivered debt in full');
    discarded.chargeDiscarded('b', 100000);
    assert.equal(discarded.waitMs('b', 1000), 9000,
      'a discarded charge neither deepens nor forgives delivered debt');
    discarded.chargeDiscarded('c', 3000);
    assert.equal(discarded.waitMs('c', 1000), 2000,
      'a discarded charge inside the floor is charged in full');
    discardNow = 6000;
    assert.equal(discarded.waitMs('a', 2000), 0,
      'the floor debt and the delivered chunk behind it refill');
    discarded.dispose();

    // A static body is served whole while its bucket is at
    // or above zero and charged down to the burst floor; in
    // debt it is refused whole with the seconds until the
    // bucket clears, and the refusal charges nothing.
    let staticNow = 0;
    const staticLimiter = createByteRateLimiter({
      bytesPerSecond: 1000, burstBytes: 2000, now: () => staticNow,
    });
    assert.equal(staticLimiter.chargeStatic('a', 100000), 0,
      'one fixed body is servable at any rate');
    assert.equal(staticLimiter.chargeStatic('a', 1000), 2,
      'in floor debt, the next body waits out the burst');
    assert.equal(staticLimiter.chargeStatic('a', 1000), 2,
      'a refused body charges nothing further');
    staticNow = 2000;
    assert.equal(staticLimiter.chargeStatic('a', 1500), 0,
      'once the debt clears, a body serves again');
    assert.equal(staticLimiter.chargeStatic('b', 1000), 0,
      'another client has its own static bucket');
    staticLimiter.dispose();

    resetMetrics();
    count('wisp_upgrade_accepted');
    count('wisp_upgrade_accepted');
    count('http_response_2xx', 3);
    assert.deepEqual(metricsSnapshot(), { http_response_2xx: 3, wisp_upgrade_accepted: 2 });
    // Current-value gauges merge into the same snapshot but are
    // not counters: present at 0, where an untouched counter is
    // absent, and untouched by resetMetrics, which does not own
    // them (metrics.js).
    assert.deepEqual(
      metricsSnapshot({ wisp_connections_current: 0, http_sockets_current: 2 }),
      {
        http_response_2xx: 3,
        http_sockets_current: 2,
        wisp_connections_current: 0,
        wisp_upgrade_accepted: 2,
      },
    );
    resetMetrics();
    assert.deepEqual(metricsSnapshot(), {});
    assert.deepEqual(
      metricsSnapshot({ wisp_connections_current: 0 }),
      { wisp_connections_current: 0 },
      'a gauge at 0 is present; an untouched counter is absent',
    );
  });

  it('SRV-T9b: gauges read the live socket and gateway totals', async () => {
    const app = createServer({});
    const port = await listenLoopback(app.server);
    const socket = net.connect(port, '127.0.0.1');
    try {
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      // The connection handler counts the socket as it admits
      // it; give it a bounded moment to run.
      const deadline = Date.now() + 5000;
      while (app.gauges().http_sockets_current < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      const gauges = app.gauges();
      assert.ok(gauges.http_sockets_current >= 1,
        `the live plain-HTTP socket is counted now, not cumulatively: ${JSON.stringify(gauges)}`);
      assert.equal(gauges.http_upgrade_only_sockets_current, 0);
      // No Wisp connection has been made - the gateway may not
      // even have loaded - and the gauges read exactly 0 rather
      // than being absent.
      assert.equal(gauges.wisp_connections_current, 0);
      assert.equal(gauges.wisp_streams_current, 0);
      assert.equal(gauges.wisp_streams_connecting_current, 0);
      assert.equal(gauges.wisp_queued_bytes_current, 0);
    } finally {
      socket.destroy();
      await app.close();
    }
    // The count is released at the socket's close event, which
    // can land a tick after close() resolves; bounded wait.
    const deadline = Date.now() + 5000;
    while (app.gauges().http_sockets_current > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(app.gauges().http_sockets_current, 0,
      'a current value falls back to 0; a counter never would');
  });

  it('SRV-T10: static requests are rate-limited per client', async () => {
    // Rate limiting on: the static bucket is a burst of 1,200, then
    // 200 per second. Unknown paths are charged like real ones, so
    // the limit is observable without serving megabytes.
    const app = createServer({});
    const port = await listenLoopback(app.server);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
    const get = () => new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/no-such-path', agent }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
    });
    try {
      let limited = 0;
      let served = 0;
      // Batches race the refill (200/s) far less than they spend.
      for (let batch = 0; batch < 40 && !limited; batch++) {
        const statuses = await Promise.all(Array.from({ length: 100 }, get));
        served += statuses.filter((s) => s === 404).length;
        limited += statuses.filter((s) => s === 429).length;
      }
      assert.ok(served >= 1000, `the burst is generous (served ${served})`);
      assert.ok(limited > 0, 'past the burst, static requests are refused with 429');
    } finally {
      agent.destroy();
      await app.close();
    }
  });

  it('SRV-T10b: static bodies spend their own byte bucket at the proxied rate', async () => {
    // A rate far below one body: the first body still serves
    // whole (the charge stops at one burst of debt), the
    // next is refused whole with Retry-After, and a HEAD and
    // a 304 - no body either - are not charged and answer
    // while the bucket is in debt.
    const app = createServer({ clientBytesPerSecond: 1024 });
    const port = await listenLoopback(app.server);
    const request = (method, headers = {}) => new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/sw.js', method, headers },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res));
        });
      req.on('error', reject);
      req.end();
    });
    try {
      const first = await request('GET');
      assert.equal(first.statusCode, 200, 'the first body serves whole');
      const refused = await request('GET');
      assert.equal(refused.statusCode, 429,
        'the next body is refused while the bucket is in debt');
      assert.ok(Number(refused.headers['retry-after']) >= 1,
        'the refusal names when to retry');
      const head = await request('HEAD');
      assert.equal(head.statusCode, 200, 'a HEAD carries no body to charge');
      const notModified = await request('GET',
        { 'If-None-Match': first.headers.etag });
      assert.equal(notModified.statusCode, 304,
        'a 304 carries no body to charge');
    } finally {
      await app.close();
    }
  });

  it('SRV-T11: ALLOWED_ORIGINS admits an embedding origin, and only that origin', async () => {
    const app = createServer({
      allowedOrigins: ['https://embed.example'],
      testOnly: { disableRateLimit: true },
    });
    const port = await listenLoopback(app.server);
    try {
      const embedded = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'https://embed.example', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(embedded.status, 101, 'the allowed origin may open a connection');
      if (embedded.ws) await closeWs(embedded.ws);
      const stranger = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'https://other.example', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(stranger.status, 403, 'another cross-site origin is refused');
      if (stranger.ws) await closeWs(stranger.ws);
      // A longer URL that merely mentions the listed origin is
      // not that origin: the list judges serialized origins,
      // the same form the same-site check accepts.
      const mentioned = await wispAttempt(port, {
        host: 'proxy.example.com',
        headers: { Origin: 'https://embed.example/foo', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(mentioned.status, 403, 'a URL mentioning the allowed origin is not the origin');
      if (mentioned.ws) await closeWs(mentioned.ws);
    } finally {
      await app.close();
    }
  });

  it('SRV-T11b: an allowed embedding origin does not inherit the local user loopback grant', async () => {
    // The embedding page is served from this machine (loopback
    // connection, loopback Host), so isLocalUser is true - but it
    // is somebody else's page, admitted by ALLOWED_ORIGINS, and
    // loopback destinations stay closed to it. This site's own
    // shell (same-site Origin) and a non-browser client (no
    // Origin) keep the grant, and an operator who opened
    // loopback for everyone (ALLOW_LOOPBACK_DESTINATIONS) opens
    // it to the embedding page too.
    const target = http.createServer((_req, res) => res.end('hello'));
    const targetPort = await listenLoopback(target);
    const embedded = {
      headers: { Origin: 'http://embed.example:3000', 'Sec-Fetch-Site': 'cross-site' },
    };
    const app = createServer({
      allowedOrigins: ['http://embed.example:3000'],
      testOnly: { disableRateLimit: true },
    });
    const port = await listenLoopback(app.server);
    const opened = createServer({
      allowedOrigins: ['http://embed.example:3000'],
      destinationAccess: { loopback: true, private: false, linkLocal: false },
      testOnly: { disableRateLimit: true },
    });
    await listenLoopback(opened.server);
    try {
      const refused = await wispFetch(port, '127.0.0.1', targetPort, embedded);
      assert.equal(refused.closeReason, WISP.HOST_BLOCKED,
        'the embedding page may not reach loopback through the local user grant');
      assert.doesNotMatch(refused.body, /hello/);
      const shell = await wispFetch(port, '127.0.0.1', targetPort, {
        headers: { Origin: `http://127.0.0.1:${port}` },
      });
      assert.match(shell.body, /hello/, 'the same-site shell keeps the grant');
      const noOrigin = await wispFetch(port, '127.0.0.1', targetPort);
      assert.match(noOrigin.body, /hello/, 'a non-browser local client keeps the grant');
      const allowed = await wispFetch(opened.server.address().port, '127.0.0.1', targetPort, embedded);
      assert.match(allowed.body, /hello/,
        'ALLOW_LOOPBACK_DESTINATIONS opens loopback to the embedding page');
    } finally {
      await app.close();
      await opened.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });
  it('SRV-T11c: in local mode an allowed embedding origin gets only the operator-opened classes', async () => {
    // Local mode opens every destination class to the local
    // user's same-site connections, not to an embedding page
    // that happens to be served from this machine: admitted by
    // ALLOWED_ORIGINS past the local gate, it is still somebody
    // else's page and reaches only what the operator opened
    // for everyone, exactly as in public mode (SRV-T11b).
    const target = http.createServer((_req, res) => res.end('hello'));
    const targetPort = await listenLoopback(target);
    const embedded = {
      headers: { Origin: 'http://embed.example:3000', 'Sec-Fetch-Site': 'cross-site' },
    };
    const app = createServer({ local: true, allowedOrigins: ['http://embed.example:3000'] });
    const port = await listenLoopback(app.server);
    const opened = createServer({
      local: true,
      allowedOrigins: ['http://embed.example:3000'],
      destinationAccess: { loopback: true, private: false, linkLocal: false },
    });
    await listenLoopback(opened.server);
    try {
      const refused = await wispFetch(port, '127.0.0.1', targetPort, embedded);
      assert.equal(refused.closeReason, WISP.HOST_BLOCKED,
        'the embedding page does not inherit local mode\'s open classes');
      assert.doesNotMatch(refused.body, /hello/);
      const shell = await wispFetch(port, '127.0.0.1', targetPort, {
        headers: { Origin: `http://127.0.0.1:${port}` },
      });
      assert.match(shell.body, /hello/, 'the same-site shell keeps every class');
      const noOrigin = await wispFetch(port, '127.0.0.1', targetPort);
      assert.match(noOrigin.body, /hello/, 'a non-browser local client keeps every class');
      const allowed = await wispFetch(opened.server.address().port, '127.0.0.1', targetPort, embedded);
      assert.match(allowed.body, /hello/,
        'ALLOW_LOOPBACK_DESTINATIONS opens loopback to the embedding page in local mode too');
    } finally {
      await app.close();
      await opened.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it('SRV-T12: the byte rate caps a real transfer, pausing rather than dropping', async () => {
    const payload = Buffer.alloc(1024 * 1024, 'x');
    const target = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.end(payload);
    });
    await listenLoopback(target);
    // 256 KiB/s with a two-second burst: half the megabyte is free,
    // the rest takes about two seconds. Rate limiting stays on, or
    // the byte limiter is off with it.
    const app = createServer({
      clientBytesPerSecond: 256 * 1024,
      testOnly: { allowLocalTargets: true },
    });
    const port = await listenLoopback(app.server);
    try {
      const attempt = await wispAttempt(port);
      assert.equal(attempt.status, 101);
      const ws = attempt.ws;
      const packets = new PacketCollector(ws);
      try {
        const started = performance.now();
        ws.send(connectPacket(1, '127.0.0.1', target.address().port));
        await packets.waitFor((p) => p.type === WISP.CLOSE && p.streamId === 1, 30000);
        const elapsed = performance.now() - started;
        const received = packets.packets
          .filter((p) => p.type === WISP.DATA && p.streamId === 1)
          .reduce((sum, p) => sum + p.payload.length, 0);
        assert.equal(received, payload.length, 'every byte arrives');
        assert.ok(elapsed >= 1500, `the transfer is paced by the cap (${Math.round(elapsed)} ms)`);
      } finally {
        await closeWs(ws);
      }
    } finally {
      await app.close();
      await new Promise((resolve) => target.close(resolve));
    }
  });

});
