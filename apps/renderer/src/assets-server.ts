import { createReadStream } from "node:fs";
import { createServer, type Server } from "node:http";
import { stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import type { StorageProvider } from "@veyso/core";
import { assetKeySchema } from "@veyso/core";

const CONTENT_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export interface AssetServer {
  baseUrl: string;
  close(): Promise<void>;
}

/**
 * Remotion renders in a headless browser, which needs to fetch media over HTTP.
 * Rather than hand it filesystem paths (and rather than make the worker depend
 * on the API being reachable), each render gets a throwaway loopback server over
 * the storage root. It binds to 127.0.0.1 only, and every request is resolved
 * through the same key validation the rest of the system uses.
 */
export async function startAssetServer(storage: StorageProvider): Promise<AssetServer> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (!url.pathname.startsWith("/assets/")) {
          res.writeHead(404).end();
          return;
        }

        const key = decodeURIComponent(url.pathname.slice("/assets/".length));
        const parsed = assetKeySchema.safeParse(key);
        if (!parsed.success) {
          res.writeHead(400).end();
          return;
        }

        const path = await storage.resolvePath(parsed.data);
        const info = await stat(path);
        const extension = parsed.data.split(".").pop()?.toLowerCase() ?? "";
        const contentType = CONTENT_TYPES[extension] ?? "application/octet-stream";

        // Range support matters here: the browser seeks within the source video
        // rather than downloading the whole file for every frame.
        const range = req.headers.range;
        const match = range ? /bytes=(\d*)-(\d*)/.exec(range) : null;
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Number(match[2]) : info.size - 1;
          res.writeHead(206, {
            "content-type": contentType,
            "content-range": `bytes ${start}-${end}/${info.size}`,
            "accept-ranges": "bytes",
            "content-length": end - start + 1,
          });
          createReadStream(path, { start, end }).pipe(res);
          return;
        }

        res.writeHead(200, {
          "content-type": contentType,
          "content-length": info.size,
          "accept-ranges": "bytes",
        });
        createReadStream(path).pipe(res);
      } catch {
        res.writeHead(404).end();
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/assets`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
