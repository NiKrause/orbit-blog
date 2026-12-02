import { expect } from 'chai';
import {
  RELAY_PROBE_LOOKUP_ADDRESS,
  isRelayPinningLookupAnswer,
  probeRelayHttpOrigin,
} from '../scripts/lib/relay-http-probe.mjs';

const origin = 'https://relay.example';

/**
 * A relay stub. `handler` receives the pathname and the parsed query and
 * returns `{ status }`, or throws to simulate a network failure.
 */
function stubRelay(handler) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    calls.push(url);
    const { status } = handler(url.pathname, url.searchParams);
    return { status, ok: status >= 200 && status < 300 };
  };
  return { fetchImpl, calls };
}

describe('public relay HTTP probe', () => {
  it('treats 200 and 404 from the targeted lookup as proof the route answers', () => {
    expect(isRelayPinningLookupAnswer(200)).to.equal(true);
    expect(isRelayPinningLookupAnswer(404)).to.equal(true);
    expect(isRelayPinningLookupAnswer(403)).to.equal(false);
    expect(isRelayPinningLookupAnswer(500)).to.equal(false);
  });

  it('never requests the unfiltered listing, which a default relay refuses', async () => {
    // RELAY_PINNING_LIST_ALL is off by default (404 route_disabled) and the
    // unfiltered spelling is operator-read even when on (401/403 remotely).
    const { fetchImpl, calls } = stubRelay((pathname, query) => {
      if (pathname === '/health') return { status: 200 };
      if (pathname === '/pinning/databases') {
        if (query.get('address')) return { status: 404 };
        return { status: 404 }; // route_disabled
      }
      return { status: 404 };
    });

    const result = await probeRelayHttpOrigin(origin, { fetchImpl });

    expect(result.ok).to.equal(true);
    const lookup = calls.find((url) => url.pathname === '/pinning/databases');
    expect(lookup, 'probe must query the pinning API').to.not.equal(undefined);
    expect(lookup.searchParams.get('address')).to.equal(RELAY_PROBE_LOOKUP_ADDRESS);
  });

  it('accepts a default relay that 404s the targeted lookup', async () => {
    const { fetchImpl } = stubRelay((pathname) =>
      pathname === '/health' ? { status: 200 } : { status: 404 },
    );
    const result = await probeRelayHttpOrigin(origin, { fetchImpl });
    expect(result.ok).to.equal(true);
    expect(result.detail).to.contain('404');
  });

  it('accepts a relay that holds the address and answers 200', async () => {
    const { fetchImpl } = stubRelay(() => ({ status: 200 }));
    expect((await probeRelayHttpOrigin(origin, { fetchImpl })).ok).to.equal(true);
  });

  it('rejects an origin whose /health is not ok', async () => {
    const { fetchImpl } = stubRelay((pathname) =>
      pathname === '/health' ? { status: 503 } : { status: 404 },
    );
    const result = await probeRelayHttpOrigin(origin, { fetchImpl });
    expect(result.ok).to.equal(false);
    expect(result.detail).to.contain('/health');
  });

  it('rejects an origin whose pinning API errors or is gated', async () => {
    for (const status of [500, 502, 401, 403]) {
      const { fetchImpl } = stubRelay((pathname) =>
        pathname === '/health' ? { status: 200 } : { status },
      );
      const result = await probeRelayHttpOrigin(origin, { fetchImpl });
      expect(result.ok, `status ${status}`).to.equal(false);
      expect(result.detail).to.contain(String(status));
    }
  });

  it('rejects an unreachable origin and reports why', async () => {
    const fetchImpl = async () => {
      throw new Error('getaddrinfo ENOTFOUND relay.example');
    };
    const result = await probeRelayHttpOrigin(origin, { fetchImpl });
    expect(result.ok).to.equal(false);
    expect(result.detail).to.contain('unreachable');
    expect(result.detail).to.contain('ENOTFOUND');
  });
});
