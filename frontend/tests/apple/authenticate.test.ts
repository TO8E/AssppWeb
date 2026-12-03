import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPlist, parsePlist } from "../../src/apple/plist";
import { authenticate, AuthenticationSession } from "../../src/apple/authenticate";
import { appleRequest } from "../../src/apple/request";
import { fetchBag } from "../../src/apple/bag";
import { prepareSigner, signAction } from "../../src/apple/sap/client";
import i18n from '../../src/i18n';
import type { AppleResponse } from '../../src/apple/request';

vi.mock("../../src/apple/sap/client", () => ({
  prepareSigner: vi.fn(),
  signAction: vi.fn(),
}));

vi.mock("../../src/apple/request", () => ({
  appleRequest: vi.fn(),
}));

vi.mock('../../src/apple/libcurl-init', () => ({
  initLibcurl: vi.fn(),
  libcurl: { fetch: vi.fn() },
}));

vi.mock('../../src/apple/bag', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/apple/bag')>(),
  fetchBag: vi.fn(),
}));

function response(status: number, overrides: Partial<AppleResponse> = {}): AppleResponse {
  return { status, statusText: '', headers: {}, rawHeaders: [], body: '', ...overrides };
}

describe("apple/authenticate", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prepareSigner).mockResolvedValue(undefined);
    vi.mocked(signAction).mockResolvedValue(new Uint8Array([1, 2, 3, 255]));
    vi.mocked(fetchBag).mockResolvedValue({
      authURL:
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?route=a%20b&guid=bag-value',
    });
    vi.mocked(appleRequest).mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      rawHeaders: [],
      body: buildPlist({
        accountInfo: {
          appleId: "test@example.com",
          address: {
            firstName: "Test",
            lastName: "User",
          },
        },
        passwordToken: "token",
        dsPersonId: "123",
      }),
    });

  });

  it('preserves the Bag query byte for byte and signs the local device ID in the body', async () => {
    await authenticate(
      "test@example.com",
      "password",
      undefined,
      undefined,
      "aabbccddeeff",
    );

    const requestCall = vi.mocked(appleRequest).mock.calls[0][0];
    const endpoint = new URL(`https://${requestCall.host}${requestCall.path}`);

    expect(endpoint.search).toBe('?route=a%20b&guid=bag-value');
    expect(parsePlist(requestCall.body!)).toMatchObject({ attempt: '1', password: 'password', guid: 'aabbccddeeff' });
    expect(requestCall.headers?.['X-Apple-Store-Front']).toBeUndefined();
    expect(prepareSigner).toHaveBeenCalledWith("aabbccddeeff", undefined);
    expect(requestCall.headers?.["X-Apple-ActionSignature"]).toBe("AQID/w==");
    expect(new TextDecoder().decode(vi.mocked(signAction).mock.calls[0][0]))
      .toBe(requestCall.body);
  });

  it('reads a wrapped Apple challenge and a wrapped verification result in the same session', async () => {
    function envelope(data: Record<string, unknown>) {
      const xml = buildPlist(data);
      return '<Document><Protocol>' + xml.slice(xml.indexOf('<plist')) + '</Protocol></Document>';
    }
    vi.mocked(appleRequest)
      .mockResolvedValueOnce(response(200, {
        body: envelope({ failureType: '', customerMessage: 'MZFinance.BadLogin.Configurator_message' }),
      }))
      .mockResolvedValueOnce(response(200, {
        body: envelope({ accountInfo: { appleId: 'fixture@example.test', address: {} }, passwordToken: 'fixture-token', dsPersonId: '123' }),
      }));
    const session = new AuthenticationSession('fixture@example.test', 'fixture-password', 'aabbccddeeff');
    await expect(session.authenticate()).rejects.toMatchObject({ codeRequired: true });
    await expect(session.authenticate('123456')).resolves.toMatchObject({
      appleId: 'fixture@example.test', directoryServicesIdentifier: '123', passwordToken: 'fixture-token',
    });
    expect(vi.mocked(fetchBag).mock.calls).toEqual([['aabbccddeeff', 'password'], ['aabbccddeeff', 'verification']]);
    expect(appleRequest).toHaveBeenCalledTimes(2);
  });

  it("preserves the complete storefront header for authenticated requests", async () => {
    vi.mocked(appleRequest).mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: { "x-set-apple-store-front": "143465-19,34" },
      rawHeaders: [],
      body: buildPlist({
        accountInfo: {
          appleId: "test@example.com",
          address: { firstName: "Test", lastName: "User" },
        },
        passwordToken: "token",
        dsPersonId: "123",
      }),
    });

    const account = await authenticate(
      "test@example.com",
      "password",
      undefined,
      undefined,
      "aabbccddeeff",
    );

    expect(account.store).toBe("143465");
    expect(account.storeFront).toBe("143465-19,34");
  });

  it("signs the updated body on a two-factor retry", async () => {
    // Reuse the successful response shape from the normal login path.
    await authenticate("test@example.com", "password", "123456", undefined, "aabbccddeeff");
    const request = vi.mocked(appleRequest).mock.calls[0][0];
    expect(request.body).toContain("password123456");
    expect(new TextDecoder().decode(vi.mocked(signAction).mock.calls[0][0]))
      .toBe(request.body);
    expect(request.headers?.["X-Apple-ActionSignature"]).toBe("AQID/w==");
  });

  it("does not send an unsigned login when signer setup fails", async () => {
    vi.mocked(prepareSigner).mockRejectedValueOnce(new Error("setup failed"));
    await expect(authenticate("test@example.com", "password", undefined, undefined, "aabbccddeeff"))
      .rejects.toThrow("setup failed");
    expect(appleRequest).not.toHaveBeenCalled();
  });

  it('uses the normalized bag URL and preserves the signed POST at the redirected pod', async () => {
    vi.mocked(fetchBag).mockResolvedValueOnce({
      authURL:
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?foo=1&guid=old-value',
    });
    const redirectPath = '/WebObjects/MZFinance.woa/wa/authenticate?Pod=7&PRH=7';
    vi.mocked(appleRequest).mockResolvedValueOnce({
      status: 301,
      statusText: 'Moved Permanently',
      headers: { location: `https://p7-buy.itunes.apple.com${redirectPath}` },
      rawHeaders: [['Set-Cookie', 'route=pod7; Domain=.itunes.apple.com; Path=/; Secure']],
      body: '',
    });

    await authenticate('test@example.com', 'password', '123456', undefined, 'aabbccddeeff');

    expect(appleRequest).toHaveBeenCalledTimes(2);
    const [initial, redirected] = vi.mocked(appleRequest).mock.calls.map(([request]) => request);
    const initialURL = new URL(`https://${initial.host}${initial.path}`);
    expect(initialURL.pathname).toBe('/WebObjects/MZFinance.woa/wa/authenticate/');
    expect(initialURL.searchParams.getAll('guid')).toEqual(['old-value']);
    expect(initialURL.searchParams.get('foo')).toBe('1');
    expect(redirected.host).toBe('p7-buy.itunes.apple.com');
    expect(redirected.path).toBe('/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7&PRH=7');
    expect(redirected.method).toBe('POST');
    expect(redirected.body).toBe(initial.body);
    expect(redirected.body).toContain('password123456');
    expect(redirected.cookies).toContainEqual(expect.objectContaining({ name: 'route', value: 'pod7' }));
    expect(signAction).toHaveBeenCalledTimes(2);
    for (const [index, request] of [initial, redirected].entries()) {
      expect(request.headers?.['X-Apple-ActionSignature']).toBe('AQID/w==');
      expect(new TextDecoder().decode(vi.mocked(signAction).mock.calls[index][0])).toBe(request.body);
    }
  });

  it('uses the freshly advertised pod for verification and forwards only its applicable cookies', async () => {
    const transport = await vi.importActual<typeof import('../../src/apple/request')>('../../src/apple/request');
    const { libcurl } = await import('../../src/apple/libcurl-init');
    const pod = 'p7-buy.itunes.apple.com';
    const path = '/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7';
    const verifyURL = 'https://p11-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?Pod=11';
    vi.mocked(fetchBag)
      .mockResolvedValueOnce({ authURL: 'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/' })
      .mockResolvedValueOnce({ authURL: verifyURL + '&guid=old' });
    const cookie = (value: string): [string, string] => ['Set-Cookie', value + '; Domain=.itunes.apple.com; Path=/; Secure'];
    vi.mocked(appleRequest)
      .mockResolvedValueOnce(response(302, { headers: { location: 'https://' + pod + path }, rawHeaders: [cookie('route=first')] }))
      .mockResolvedValueOnce(response(200, {
        headers: { 'x-set-apple-store-front': '143465-19,34', pod: '7' },
        rawHeaders: [cookie('challenge=second'), ['Set-Cookie', 'route=pod7-only; Secure']],
        body: buildPlist({ failureType: '', customerMessage: 'MZFinance.BadLogin.Configurator_message' }),
      }))
      .mockImplementationOnce(transport.appleRequest);
    vi.mocked(libcurl.fetch).mockResolvedValueOnce(Object.assign(new Response(buildPlist({
      accountInfo: { appleId: 'test@example.com', address: {} },
      passwordToken: 'fixture-token', dsPersonId: '123',
    })), { raw_headers: [] }));
    const session = new AuthenticationSession('test@example.com', 'password', 'aabbccddeeff');
    await expect(session.authenticate()).rejects.toMatchObject({ codeRequired: true });

    await expect(session.authenticate('123456')).resolves.toMatchObject({ pod: '7', store: '143465', storeFront: '143465-19,34' });
    expect(vi.mocked(fetchBag).mock.calls).toEqual([['aabbccddeeff', 'password'], ['aabbccddeeff', 'verification']]);
    expect(signAction).toHaveBeenCalledTimes(3);
    const body = new TextDecoder().decode(vi.mocked(signAction).mock.calls[2][0]);
    expect(parsePlist(body)).toMatchObject({ attempt: '2', guid: 'aabbccddeeff', password: 'password123456' });
    expect(libcurl.fetch).toHaveBeenCalledExactlyOnceWith(verifyURL + '&guid=old', expect.objectContaining({
      method: 'POST', body,
      headers: {
        'User-Agent': 'Configurator/2.21 (Macintosh; OS X 15.2; 24C5089c) AppleWebKit/0620.1.16.11.6',
        'Content-Type': 'application/x-apple-plist',
        'X-Apple-ActionSignature': 'AQID/w==',
        Cookie: 'route=first; challenge=second',
      },
    }));
  });

  it('follows Apple’s relative Location exactly after a 404, including a removed slash and encoded query', async () => {
    vi.useFakeTimers();
    const initial = 'https://auth.itunes.apple.com/auth/v1/native/fast/';
    const redirectedPath = '/auth/v1/native/fast?route=a%2Fb%2B1';
    vi.mocked(fetchBag).mockResolvedValue({ authURL: initial });
    vi.mocked(appleRequest).mockResolvedValueOnce(response(404)).mockImplementation(async (request) => {
      if (request.path === redirectedPath) {
        return response(200, { body: buildPlist({ failureType: '', customerMessage: 'MZFinance.BadLogin.Configurator_message' }) });
      }
      return response(302, {
        headers: { location: '../fast?route=a%2Fb%2B1' },
        rawHeaders: [['Set-Cookie', 'route=1; Path=/; Secure']],
      });
    });

    await Promise.all([
      expect(authenticate('test@example.com', 'password', undefined, undefined, 'aabbccddeeff'))
        .rejects.toMatchObject({ codeRequired: true }),
      vi.runAllTimersAsync(),
    ]);
    const requests = vi.mocked(appleRequest).mock.calls.map(([request]) => request);
    expect(requests.map(({ path }) => path)).toEqual([
      '/auth/v1/native/fast/',
      '/auth/v1/native/fast/',
      redirectedPath,
    ]);
    expect(requests[2].cookies).toContainEqual(expect.objectContaining({ name: 'route', value: '1' }));
    expect(requests[2].body).toBe(requests[0].body);
    expect(signAction).toHaveBeenCalledTimes(3);
  });

  it('stops after three transient responses, 10 and 20 seconds apart', async () => {
    vi.useFakeTimers();
    vi.mocked(appleRequest).mockResolvedValueOnce(response(404)).mockResolvedValue(response(204));
    const failure = expect(authenticate('user', 'pw')).rejects.toThrow(/404 → 204 → 204/);
    await vi.advanceTimersByTimeAsync(9999);
    expect(appleRequest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(appleRequest).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    expect(appleRequest).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('requests the login Bag and uses its native endpoint and client version for both submissions', async () => {
    const device = 'aabbccddeeff';
    const endpoint = 'https://auth.itunes.apple.com/auth/v1/native';
    const bag = await vi.importActual<typeof import('../../src/apple/bag')>('../../src/apple/bag');
    vi.mocked(fetchBag).mockImplementation(bag.fetchBag);
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(buildPlist({
      urlBag: { authenticateAccount: endpoint },
    }), { headers: { 'X-Set-Apple-Store-Front': '143465-2,8' } })));
    vi.mocked(appleRequest).mockResolvedValueOnce(response(200, {
      headers: { 'x-set-apple-store-front': '143441-1,29' },
      body: buildPlist({ failureType: '', customerMessage: 'MZFinance.BadLogin.Configurator_message' }),
    }));
    const session = new AuthenticationSession('test@example.com', 'password', device);
    await expect(session.authenticate()).rejects.toMatchObject({ codeRequired: true });
    await expect(session.authenticate('123456')).resolves.toMatchObject({
      passwordToken: 'token', storeFront: '143441-1,29', store: '143441',
    });
    expect(vi.mocked(appleRequest).mock.calls.map(([req]) => req.headers?.['X-Apple-Store-Front']))
      .toEqual([undefined, undefined]);
    expect(vi.mocked(fetchBag).mock.calls).toEqual([[device, 'password'], [device, 'verification']]);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, options] of vi.mocked(fetch).mock.calls) {
      expect(url).toBe('/api/bag?guid=' + device + '&purpose=login');
      expect(options).toMatchObject({ cache: 'no-store' });
      expect(options?.body).toBeUndefined();
    }
    for (const [request] of vi.mocked(appleRequest).mock.calls) {
      expect('https://' + request.host + request.path).toBe(endpoint);
      expect(parsePlist(request.body!)).toMatchObject({ guid: device });
      expect(request.headers?.['User-Agent']).toBe('Configurator/2.21 (Macintosh; OS X 15.2; 24C5089c) AppleWebKit/0620.1.16.11.6');
    }
  });

  it('reports the failing Apple endpoint and status chain without the query string', async () => {
    const endpoint = 'p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/';
    vi.mocked(appleRequest)
      .mockResolvedValueOnce(response(302, { headers: { location: 'https://' + endpoint + '?route=private' } }))
      .mockResolvedValueOnce(response(400));
    await expect(authenticate('user', 'pw')).rejects.toMatchObject({
      message: i18n.t('errors.auth.emptyBody', { endpoint, statuses: '302 → 400' }),
    });
    expect(appleRequest).toHaveBeenCalledTimes(2);
  });

  it('uses the saved account storefront for reauthentication', async () => {
    const session = new AuthenticationSession('user', 'pw', 'aabbccddeeff', [], '143441-1,29');
    await expect(session.authenticate()).resolves.toMatchObject({ store: '143441', storeFront: '143441-1,29' });
    expect(vi.mocked(appleRequest).mock.calls[0][0].headers?.['X-Apple-Store-Front']).toBe('143441-1,29');
  });

  it.each([
    response(204, { headers: { 'x-apple-amd-action': 'verify' } }),
    response(302, { headers: { 'x-apple-amd-action': 'verify', location: 'https://auth.itunes.apple.com/auth/v1/native' } }),
    response(404, { body: buildPlist({ failureType: '1008' }) }),
  ])('stops before retrying, redirecting or asking for an OTP on a device challenge (HTTP $status)', async (result) => {
    vi.useFakeTimers();
    vi.mocked(appleRequest).mockResolvedValueOnce(result);
    const session = new AuthenticationSession('user', 'password', 'aabbccddeeff');
    const progress = vi.fn();
    await expect(session.authenticate(undefined, progress)).rejects.toMatchObject({ name: 'AuthenticationError', codeRequired: false });
    expect(progress).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'retry' }));
    expect(appleRequest).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['4', 'http-date'])('honors Retry-After with %s', async (value) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const header = value === 'http-date' ? new Date(Date.now() + 4000).toUTCString() : value;
    vi.mocked(appleRequest).mockResolvedValueOnce(response(429, { headers: { 'retry-after': header } }));
    const result = authenticate('user', 'pw');
    await vi.advanceTimersByTimeAsync(3999);
    expect(appleRequest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(appleRequest).toHaveBeenCalledTimes(2);
  });

  it('returns a long Retry-After immediately without replaying credentials', async () => {
    vi.mocked(appleRequest).mockResolvedValueOnce(response(503, { headers: { 'retry-after': '90' } }));
    await expect(authenticate('user', 'pw')).rejects.toThrow(/90/);
    expect(appleRequest).toHaveBeenCalledTimes(1);
  });

  it('does not retry a rejected verification code or expose an HTML error page', async () => {
    vi.mocked(appleRequest).mockResolvedValueOnce(response(200, {
      body: buildPlist({ failureType: '5005', customerMessage: 'Incorrect verification code' }),
    })).mockResolvedValueOnce(response(403, { body: '<html>private diagnostic text</html>' }));
    await expect(authenticate('user', 'pw', '123456')).rejects.toThrow('Incorrect verification code');
    await expect(authenticate('user', 'pw')).rejects.toThrow(/403/);
    expect(appleRequest).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, '  '])('reports a missing Location (%s) after a 404 without sending another request', async (location) => {
    vi.useFakeTimers();
    const endpoint = 'auth.itunes.apple.com/auth/v1/native/fast/';
    vi.mocked(fetchBag).mockResolvedValueOnce({ authURL: 'https://' + endpoint + '?routing=private-value' });
    const headers: Record<string, string> = location === undefined ? {} : { location };
    vi.mocked(appleRequest).mockResolvedValueOnce(response(404)).mockResolvedValueOnce(response(301, { headers }));
    await Promise.all([
      expect(authenticate('user', 'password', undefined, undefined, 'aabbccddeeff')).rejects.toMatchObject({
        message: i18n.t('errors.auth.redirectMissing', { endpoint, statuses: '404 → 301' }),
      }),
      vi.runAllTimersAsync(),
    ]);
    expect(appleRequest).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    'https://example.com/',
    'https://auth.itunes.apple.com/unrelated?private=value',
    'https://user:password@auth.itunes.apple.com/auth/v1/native',
    'https://[',
  ])('rejects invalid redirect %# without disclosing its URL or resending credentials', async (location) => {
    const endpoint = 'auth.itunes.apple.com/auth/v1/native';
    vi.mocked(fetchBag).mockResolvedValueOnce({ authURL: 'https://' + endpoint + '?routing=private' });
    vi.mocked(appleRequest).mockResolvedValueOnce(response(302, { headers: { location } }));
    await expect(authenticate('user', 'pw')).rejects.toMatchObject({
      message: i18n.t('errors.auth.redirectRejected', { endpoint, statuses: '302' }),
    });
    expect(appleRequest).toHaveBeenCalledTimes(1);
  });

  it('reports the redirect limit with the HTTP sequence and omits query parameters', async () => {
    const endpoint = 'auth.itunes.apple.com/auth/v1/native';
    vi.mocked(fetchBag).mockResolvedValueOnce({ authURL: 'https://' + endpoint });
    vi.mocked(appleRequest).mockResolvedValue(response(307, { headers: { location: '?routing=private' } }));
    await expect(authenticate('user', 'pw')).rejects.toMatchObject({
      message: i18n.t('errors.auth.redirectLimit', { endpoint, statuses: '307 → 307 → 307 → 307', limit: 3 }),
    });
    expect(appleRequest).toHaveBeenCalledTimes(4);
  });

  it('rejects an invalid initial bag URL before sending credentials', async () => {
    vi.mocked(fetchBag).mockResolvedValueOnce({ authURL: 'https://[' });
    await expect(authenticate('user', 'pw')).rejects.toMatchObject({ message: i18n.t('errors.auth.invalidEndpoint') });
    expect(appleRequest).not.toHaveBeenCalled();
  });

  it.each([
    [502, ''],
    [200, buildPlist({ urlBag: {} })],
    [200, buildPlist({ authenticateAccount: 'https://example.com/sign-in' })],
  ] as const)('stops before sending the code when the refreshed bag is unavailable or invalid (%s)', async (status, body) => {
    const bag = await vi.importActual<typeof import('../../src/apple/bag')>('../../src/apple/bag');
    vi.mocked(fetchBag)
      .mockResolvedValueOnce({ authURL: 'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/' })
      .mockImplementationOnce(bag.fetchBag);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status })));
    vi.mocked(appleRequest).mockResolvedValueOnce(response(200, {
      body: buildPlist({ failureType: '', customerMessage: 'MZFinance.BadLogin.Configurator_message' }),
    }));
    const session = new AuthenticationSession('user', 'pw', 'aabbccddeeff');
    await expect(session.authenticate()).rejects.toMatchObject({ codeRequired: true });
    await expect(session.authenticate('123456')).rejects.toThrow(i18n.t('errors.auth.verificationEndpointUnavailable'));
    expect(appleRequest).toHaveBeenCalledTimes(1);
    expect(signAction).toHaveBeenCalledTimes(1);
  });

  it.each([
    response(204), response(404), response(429), response(503),
    response(200, { body: buildPlist({ failureType: '-5000' }) }),
  ])('does not replay a verification code when Apple returns HTTP $status without a result', async (result) => {
    vi.useFakeTimers();
    vi.mocked(appleRequest).mockResolvedValueOnce(result);
    const session = new AuthenticationSession('user', 'pw', 'aabbccddeeff');
    const error = expect(session.authenticate('123456')).rejects.toMatchObject({
      name: 'AuthenticationError', codeRequired: false,
      message: i18n.t('errors.auth.verificationNoResult', {
        endpoint: 'buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/', statuses: String(result.status),
      }),
    });
    await vi.runAllTimersAsync();
    await error;
    expect(appleRequest).toHaveBeenCalledTimes(1);
    expect(signAction).toHaveBeenCalledTimes(1);
  });

  it('reports a short Retry-After to the user instead of replaying a verification code', async () => {
    vi.mocked(appleRequest).mockResolvedValueOnce(response(429, { headers: { 'retry-after': '4' } }));
    await expect(authenticate('user', 'pw', '123456')).rejects.toMatchObject({
      name: 'AuthenticationError', codeRequired: false,
      message: i18n.t('errors.auth.retryLater', { status: 429, seconds: 4 }),
    });
    expect(appleRequest).toHaveBeenCalledTimes(1);
  });

  it('cancels a password retry when the user leaves the page', async () => {
    vi.useFakeTimers();
    vi.mocked(appleRequest).mockResolvedValueOnce(response(204));
    const controller = new AbortController();
    const session = new AuthenticationSession('user', 'pw', 'aabbccddeeff');
    const failure = expect(session.authenticate(undefined, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await vi.runAllTimersAsync();
    await failure;
    expect(appleRequest).toHaveBeenCalledTimes(1);
  });
});
