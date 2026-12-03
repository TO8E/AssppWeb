import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import https from "https";
import { EventEmitter } from "events";
import bagRoutes from "../src/routes/bag.js";

function createApp() {
  const app = express();
  app.use("/api", bagRoutes);
  return app;
}

describe("Bag Route", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { purpose: '', version: '2.17' },
    { purpose: '&purpose=login', version: '2.21' },
  ])('requests the Apple bag for "$purpose"', async ({ purpose, version }) => {
    const getSpy = vi
      .spyOn(https, "get")
      .mockImplementation((url: any, options: any, cb: any) => {
        const response = new EventEmitter() as any;
        response.statusCode = 200;
        response.headers = {
          'x-set-apple-store-front': '143465-2,8',
          'set-cookie': ['route=fixture'],
        };
        setTimeout(() => {
          response.emit(
            "data",
            '<Document><Protocol><plist version="1.0"><dict><key>urlBag</key><dict><key>authenticateAccount</key><string>https://buy.itunes.apple.com/WebObjects/MZFinance.woa/wa/authenticate</string></dict></dict></plist></Protocol></Document>',
          );
          response.emit("end");
        }, 0);
        cb(response);
        return new EventEmitter() as any;
      });

    const app = createApp();
    const res = await request(app).get('/api/bag?guid=aabbccddeeff' + purpose);

    expect(res.status).toBe(200);
    expect(res.text).toContain("<plist");
    expect(res.headers['x-set-apple-store-front']).toBe(purpose ? '143465-2,8' : undefined);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(getSpy).toHaveBeenCalledTimes(1);

    const [target, options] = getSpy.mock.calls[0];
    const url = new URL(String(target));
    expect(url.origin + url.pathname).toBe('https://init.itunes.apple.com/bag.xml');
    expect(url.search).toBe('?guid=aabbccddeeff');
    expect(options.headers['User-Agent']).toBe(`Configurator/${version} (Macintosh; OS X 15.2; 24C5089c) AppleWebKit/0620.1.16.11.6`);
    expect(options.headers.Accept).toBe("application/xml");
  });

  it("returns 502 when bag upstream is HTTP error", async () => {
    vi.spyOn(https, "get").mockImplementation(
      (url: any, options: any, cb: any) => {
        const response = new EventEmitter() as any;
        response.statusCode = 403;
        setTimeout(() => {
          response.emit("data", "forbidden");
          response.emit("end");
        }, 0);
        cb(response);
        return new EventEmitter() as any;
      },
    );

    const app = createApp();
    const res = await request(app).get("/api/bag?guid=aabbccddeeff");

    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Bag request failed");
  });
});
