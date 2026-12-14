// A folder on an FTP server, reached through one account set in an env var. Server only.
//
// Env (never NEXT_PUBLIC), named by the caller, e.g. OBLIGATION_FTP or ELECTRICITY_BILL_FTP:
//   <NAME>_URL   ftps://user:pass@host:21/  (preferred) or ftp://…  — an account for that folder only
//   <NAME>_CA    optional PEM of the server's certificate/CA, for FTPS with a self-signed certificate
import 'server-only';
import { randomBytes } from 'node:crypto';
import { Readable, PassThrough } from 'node:stream';
import path from 'node:path/posix';
import { Client } from 'basic-ftp';

export interface FtpStore {
  configured(): boolean;
  /** Write `data` to `target` (via a temporary name, then a rename), creating folders as needed. */
  put(target: string, data: Uint8Array): Promise<void>;
  /** Stream `file`. Resolves once the transfer has started; the stream ends with the file. */
  get(file: string): Promise<{ stream: ReadableStream; size: number | null }>;
  /** Delete `file`; a file that isn't there is not an error. */
  remove(file: string): Promise<void>;
}

export function ftpStore(name: string, label: string): FtpStore {
  const urlVar = `${name}_URL`;

  function settings() {
    const url = process.env[urlVar];
    if (!url) throw new Error(`${urlVar} is not set`);
    const u = new URL(url);
    if (u.protocol !== 'ftp:' && u.protocol !== 'ftps:') throw new Error(`${urlVar} must be ftp:// or ftps://`);
    const secure = u.protocol === 'ftps:';
    const ca = process.env[`${name}_CA`]?.replace(/\\n/g, '\n');
    return {
      host: u.hostname, port: Number(u.port) || 21,
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      secure, secureOptions: secure ? { servername: u.hostname, ...(ca ? { ca } : {}) } : undefined,
    };
  }

  async function connect(): Promise<Client> {
    const client = new Client(20_000);
    try {
      await client.access(settings());
      return client;
    } catch (e) {
      client.close();
      throw e;
    }
  }

  return {
    configured: () => Boolean(process.env[urlVar]),

    async put(target, data) {
      const client = await connect();
      const dir = path.dirname(target);
      const tmp = path.join(dir, `.upload-${randomBytes(6).toString('hex')}.part`);
      try {
        await client.ensureDir(dir);
        await client.uploadFrom(Readable.from(Buffer.from(data)), tmp);
        const size = await client.size(tmp);
        if (size !== data.byteLength) throw new Error(`uploaded ${size} of ${data.byteLength} bytes`);
        try { await client.remove(target); } catch { /* not there yet */ }
        await client.rename(tmp, target);
      } catch (e) {
        await client.remove(tmp).catch(() => {});
        throw e;
      } finally {
        client.close();
      }
    },

    async get(file) {
      const client = await connect();
      let size: number | null = null;
      try { size = await client.size(file); } catch (e) { client.close(); throw e; }
      const body = new PassThrough();
      client.downloadTo(body, file)
        .then(() => body.end())
        .catch((e: Error) => { console.error(`${label}: download failed:`, e.message); body.destroy(e); })
        .finally(() => client.close());
      return { stream: Readable.toWeb(body) as ReadableStream, size };
    },

    async remove(file) {
      const client = await connect();
      try { await client.remove(file, true); } finally { client.close(); }
    },
  };
}
