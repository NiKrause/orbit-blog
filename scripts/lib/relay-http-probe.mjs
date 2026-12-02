/**
 * Liveness probe for a public `orbitdb-relay` HTTP API.
 *
 * Two requests, both of which a default relay answers to an anonymous remote
 * caller (`routeClassOf` in `orbitdb-relay`):
 *
 * - `GET /health` — route class `public`. Is anything answering at all.
 * - `GET /pinning/databases?address=…` — route class `app`. Is the pinning API
 *   wired up and reachable, which the remote-relay E2E specs depend on.
 *
 * The **unfiltered** `GET /pinning/databases` is not usable as a probe: it is
 * off unless `RELAY_PINNING_LIST_ALL=1` (then `404 route_disabled`), and even
 * switched on it is route class `operator-read`, so a remote caller without
 * `RELAY_OPERATOR_TOKEN` gets 401/403. It also asks a relay to name every
 * database it holds for other people, which a liveness check has no business
 * knowing.
 *
 * A targeted lookup for an address the relay does not hold answers
 * `404 database_not_found`. So **200 or 404 both prove the route exists and
 * answered**; only a network error, a timeout or another status means the
 * relay is not usable. That is the same distinction the specs' own helper
 * draws (`tests/relayPinning.ts`: 200 → listed, 404 → not listed, anything
 * else → unknown), so a relay this probe accepts is one those specs can query.
 */

/**
 * Address used for the targeted lookup. Well-formed and deliberately absent
 * from any relay, so the lookup is expected to answer `404`. The relay filters
 * by an exact map lookup and does not validate the address, so no real
 * database is touched.
 */
export const RELAY_PROBE_LOOKUP_ADDRESS =
  '/orbitdb/zdpuRelayHttpLivenessProbeAddressNotARealDatabase';

/** Statuses that prove the pinning lookup route exists and answered us. */
export function isRelayPinningLookupAnswer(status) {
  return status === 200 || status === 404;
}

function describeError(error) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error && error.message) {
    return String(error.message);
  }
  return String(error);
}

/**
 * @returns `{ ok, detail }` — `detail` says what answered, or why the origin failed
 */
export async function probeRelayHttpOrigin(origin, options = {}) {
  const { timeoutMs = 10_000, fetchImpl = fetch, lookupAddress = RELAY_PROBE_LOOKUP_ADDRESS } = options;

  const lookupUrl = new URL('/pinning/databases', origin);
  lookupUrl.searchParams.set('address', lookupAddress);

  let health;
  let lookup;
  try {
    [health, lookup] = await Promise.all([
      fetchImpl(new URL('/health', origin), { signal: AbortSignal.timeout(timeoutMs) }),
      fetchImpl(lookupUrl, { signal: AbortSignal.timeout(timeoutMs) }),
    ]);
  } catch (error) {
    return { ok: false, detail: `unreachable: ${describeError(error)}` };
  }

  if (!health.ok) return { ok: false, detail: `GET /health → ${health.status}` };
  if (!isRelayPinningLookupAnswer(lookup.status)) {
    return { ok: false, detail: `GET /pinning/databases?address=… → ${lookup.status}` };
  }
  return { ok: true, detail: `health ${health.status}, pinning lookup ${lookup.status}` };
}
