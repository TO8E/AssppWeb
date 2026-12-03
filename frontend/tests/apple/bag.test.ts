import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPlist } from "../../src/apple/plist";
import {
  defaultAuthURL,
  fetchBag,
  normalizeAuthURL,
} from "../../src/apple/bag";

describe("apple/bag", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each([true, false])('reads the ent endpoint even without an auth URL (nested: %s)', async (nested) => {
    const endpoint = 'https://downloaddispatch.itunes.apple.com/WebObjects/DownloadDispatch.woa/wa/ent/download';
    const values = { volumeStoreDownloadProduct: endpoint };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => buildPlist(nested ? { urlBag: values } : values) }));
    const result = await fetchBag('aabbccddeeff');
    expect(result.entDownloadURL).toBe(endpoint);
    expect(result.authURL).toBe(defaultAuthURL);
  });

  it('normalizes the legacy authentication endpoint from urlBag', async () => {
    const xml = buildPlist({
      urlBag: {
        authenticateAccount:
          "https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate",
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () => xml,
      }),
    );

    const result = await fetchBag("aabbccddeeff");

    expect(result.authURL).toBe(
      'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/',
    );
  });

  it('preserves pod routing and encoded query parameters from the plist root', async () => {
    const xml = buildPlist({
      authenticateAccount:
        'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate?Pod=7&PRH=7&routing=a%2Fb+c',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () => xml,
      }),
    );

    const result = await fetchBag('aabbccddeeff');

    expect(result.authURL).toBe(
      'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7&PRH=7&routing=a%2Fb+c',
    );
  });

  it('requests the login bag and preserves its native route', async () => {
    const xml = buildPlist({
      authenticateAccount: "https://auth.itunes.apple.com/auth/v1/native",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () => xml,
      }),
    );

    const result = await fetchBag('aabbccddeeff', 'login');
    expect(fetch).toHaveBeenCalledWith('/api/bag?guid=aabbccddeeff&purpose=login', expect.any(Object));
    expect(result.authURL).toBe('https://auth.itunes.apple.com/auth/v1/native');
  });

  it("falls back when authenticateAccount is missing", async () => {
    const xml = buildPlist({
      urlBag: {
        Ghostrider: "YES",
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        text: async () => xml,
      }),
    );

    const result = await fetchBag("aabbccddeeff");

    expect(result.authURL).toBe(defaultAuthURL);
  });

  it("falls back when bag proxy returns non-OK", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
        json: async () => ({ error: "upstream failed" }),
      }),
    );

    const result = await fetchBag("aabbccddeeff");

    expect(result.authURL).toBe(defaultAuthURL);
  });

  describe("normalizeAuthURL", () => {
    it.each(['/auth/v1/native', '/auth/v1/native/?routing=a%2Fb'])('preserves native route %s', (path) => {
      const url = 'https://auth.itunes.apple.com' + path;
      expect(normalizeAuthURL(url)).toBe(url);
    });

    it("adds the trailing slash when /fast is already present", () => {
      expect(
        normalizeAuthURL("https://auth.itunes.apple.com/auth/v1/native/fast"),
      ).toBe("https://auth.itunes.apple.com/auth/v1/native/fast/");
    });

    it("is idempotent on an already-normalized endpoint", () => {
      expect(
        normalizeAuthURL("https://auth.itunes.apple.com/auth/v1/native/fast/"),
      ).toBe("https://auth.itunes.apple.com/auth/v1/native/fast/");
    });

    it.each([
      [
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate',
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/',
      ],
      [
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/',
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/',
      ],
      [
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate?guid=aabbccddeeff&routing=a%2Fb+c',
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?guid=aabbccddeeff&routing=a%2Fb+c',
      ],
      [
        'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate?Pod=7&PRH=7',
        'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7&PRH=7',
      ],
      [
        'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7&PRH=7',
        'https://p7-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/?Pod=7&PRH=7',
      ],
      [
        'https://buy.itunes.apple.com:443/WebObjects/MZFinance.woa/wa/authenticate',
        'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/',
      ],
    ])('normalizes only the initial legacy authentication URL: %s', (input, expected) => {
      expect(normalizeAuthURL(input)).toBe(expected);
    });

    it.each([
      'https://example.com/WebObjects/MZFinance.woa/wa/authenticate',
      'https://buy.itunes.apple.com.example.com/WebObjects/MZFinance.woa/wa/authenticate',
      'https://px-buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate',
      'https://buy.itunes.apple.com/other',
      'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate/extra',
      'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate//',
      'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate%2f',
      'http://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate',
      'https://user:password@buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate',
      'https://buy.itunes.apple.com:8443/WebObjects/MZFinance.woa/wa/authenticate',
      'https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate#fragment',
      'not a URL',
    ])('leaves unrelated or unsupported URLs unchanged: %s', (url) => {
      expect(normalizeAuthURL(url)).toBe(url);
    });
  });
});
