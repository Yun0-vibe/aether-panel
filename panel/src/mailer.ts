import net from "node:net";
import tls from "node:tls";
import { getSetting } from "./db.js";

/**
 * Tiny SMTP client (no dependencies). Supports implicit TLS (port 465),
 * STARTTLS on plain connections, and AUTH LOGIN. Enough for password-reset
 * mail; anything more elaborate belongs in a dedicated mail relay.
 */

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export function smtpConfig(): SmtpConfig | null {
  const host = getSetting("smtp_host").trim();
  if (!host) return null;
  const port = Number(getSetting("smtp_port")) || 587;
  const secure = getSetting("smtp_secure") === "true" || port === 465;
  const user = getSetting("smtp_user");
  const pass = getSetting("smtp_pass");
  const from = getSetting("smtp_from").trim() || user || `aether@${host}`;
  return { host, port, secure, user, pass, from };
}

export const smtpConfigured = (): boolean => smtpConfig() !== null;

/** RFC 2047 encode a header when it contains non-ASCII characters. */
function header(value: string): string {
  const clean = value.replace(/[\r\n]+/g, " ").trim();
   
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

class SmtpConn {
  socket!: net.Socket;
  private buf = "";
  private lines: string[] = [];
  private waiter: (() => void) | null = null;
  private err: Error | null = null;

  constructor(private readonly host: string) {}

  attach(sock: net.Socket) {
    this.socket = sock;
    this.buf = "";
    this.lines = [];
    this.err = null;
    sock.setEncoding("utf8");
    sock.setTimeout(20_000, () => {
      this.err = new Error("SMTP connection timed out");
      sock.destroy();
      this.wake();
    });
    sock.on("data", (chunk: string) => {
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf("\r\n")) >= 0) {
        this.lines.push(this.buf.slice(0, i));
        this.buf = this.buf.slice(i + 2);
      }
      this.wake();
    });
    sock.on("error", (e) => {
      this.err = e;
      this.wake();
    });
    sock.on("close", () => {
      this.err ??= new Error("SMTP connection closed");
      this.wake();
    });
  }

  detach() {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("error");
    this.socket.removeAllListeners("close");
    this.socket.removeAllListeners("timeout");
  }

  private wake() {
    const w = this.waiter;
    this.waiter = null;
    w?.();
  }

  private async readLine(): Promise<string> {
    while (this.lines.length === 0) {
      if (this.err) throw this.err;
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
    return this.lines.shift() as string;
  }

  async response(): Promise<{ code: string; text: string }> {
    const all: string[] = [];
    let code = "";
    for (;;) {
      const line = await this.readLine();
      all.push(line);
      code = line.slice(0, 3);
      if (line.length <= 3 || line[3] !== "-") break;
    }
    return { code, text: all.join("\n") };
  }

  write(line: string) {
    this.socket.write(line + "\r\n");
  }

  async startTls() {
    this.detach();
    const secure = tls.connect({
      socket: this.socket,
      servername: this.host,
      rejectUnauthorized: true,
    });
    await new Promise<void>((resolve, reject) => {
      secure.once("secureConnect", () => resolve());
      secure.once("error", reject);
    });
    this.attach(secure);
  }

  close() {
    try {
      this.socket.end();
    } catch {
      /* already gone */
    }
  }
}

function expect(res: { code: string; text: string }, ...codes: string[]) {
  if (!codes.includes(res.code)) {
    throw new Error(`SMTP ${res.code}: ${res.text.split("\n").slice(-1)[0] ?? ""}`);
  }
  return res;
}

export async function sendMail(opts: { to: string; subject: string; text: string; html?: string }): Promise<void> {
  const cfg = smtpConfig();
  if (!cfg) throw new Error("SMTP is not configured");
  const to = opts.to.replace(/[\r\n]/g, "").trim();
  if (!to) throw new Error("recipient is required");

  const conn = new SmtpConn(cfg.host);
  const plain = cfg.secure
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, rejectUnauthorized: true })
    : net.connect({ host: cfg.host, port: cfg.port });
  conn.attach(plain);
  if (cfg.secure) {
    await new Promise<void>((resolve, reject) => {
      plain.once("secureConnect", () => resolve());
      plain.once("error", reject);
    });
  }

  try {
    expect(await conn.response(), "220");

    conn.write("EHLO aether-panel");
    let ehlo = expect(await conn.response(), "250");
    const supportsStartTls = /STARTTLS/i.test(ehlo.text);
    if (!cfg.secure && supportsStartTls) {
      conn.write("STARTTLS");
      expect(await conn.response(), "220");
      await conn.startTls();
      conn.write("EHLO aether-panel");
      ehlo = expect(await conn.response(), "250");
    }

    if (cfg.user) {
      conn.write("AUTH LOGIN");
      expect(await conn.response(), "334");
      conn.write(Buffer.from(cfg.user, "utf8").toString("base64"));
      expect(await conn.response(), "334");
      conn.write(Buffer.from(cfg.pass, "utf8").toString("base64"));
      expect(await conn.response(), "235");
    }

    conn.write(`MAIL FROM:<${cfg.from.replace(/[\r\n<>]/g, "")}>`);
    expect(await conn.response(), "250");
    conn.write(`RCPT TO:<${to.replace(/[<>]/g, "")}>`);
    expect(await conn.response(), "250", "251");
    conn.write("DATA");
    expect(await conn.response(), "354");

    const body = Buffer.from(opts.text, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
    const html = opts.html
      ? [
          "--aether-alt",
          'Content-Type: text/html; charset="utf-8"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from(opts.html, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n"),
        ].join("\r\n")
      : "";
    const message = [
      `From: ${header(cfg.from)}`,
      `To: ${header(to)}`,
      `Subject: ${header(opts.subject)}`,
      "MIME-Version: 1.0",
      `Date: ${new Date().toUTCString()}`,
      html ? 'Content-Type: multipart/alternative; boundary="aether-alt"' : 'Content-Type: text/plain; charset="utf-8"',
      ...(html ? ["", `--aether-alt`, 'Content-Type: text/plain; charset="utf-8"', "Content-Transfer-Encoding: base64", "", body, html, "--aether-alt--"] : ["Content-Transfer-Encoding: base64", "", body]),
      "",
    ].join("\r\n");

    // Dot-stuffing per RFC 5321.
    conn.socket.write(message.replace(/\r\n\./g, "\r\n..") + "\r\n.\r\n");
    expect(await conn.response(), "250");
    conn.write("QUIT");
    await conn.response().catch(() => undefined);
  } finally {
    conn.close();
  }
}
