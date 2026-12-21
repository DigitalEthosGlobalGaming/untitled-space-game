/**
 * Packs what matters of a WebRTC session description (ICE login, certificate fingerprint,
 * network addresses) into a short code people can paste to each other, and rebuilds a full
 * description from it. Only for our one use: a single data channel. No DOM here, so it is
 * tested headless.
 *
 * Code: 'H' (host's invite) or 'R' (reply) + base64url of
 *   version|flags, ufrag length, pwd length, ufrag+pwd (6 bits a character), fingerprint (32),
 *   address count, addresses (kind, 4 or 16 bytes, port), checksum (2).
 */
export type CodeKind = 'offer' | 'answer';

/** The message is meant for the player. */
export class CodeError extends Error {}

const VERSION = 1;
const MAX_ADDRESSES = 8;
const PREFIX = { offer: 'H', answer: 'R' } as const;
/** ICE preference order: direct, seen by STUN, relayed. */
const TYPES = ['host', 'srflx', 'relay'] as const;
const TYPE_PREFERENCE = [126, 100, 2];

interface Address {
  type: number;
  /** 0 IPv4, 1 IPv6, 2 mDNS name (`<uuid>.local`, how browsers hide local addresses). */
  family: number;
  bytes: number[];
  port: number;
}

// ------------------------------------------------------------------ public

export function encodeSdp(sdp: string, kind: CodeKind): string {
  const ufrag = /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1];
  const pwd = /^a=ice-pwd:(\S+)/m.exec(sdp)?.[1];
  const print = /^a=fingerprint:sha-256 ([0-9a-f:]{95})/im.exec(sdp)?.[1];
  if (!ufrag || !pwd || !print) throw new CodeError('The browser gave no usable connection details.');
  const seen = new Set<string>();
  const addresses: Address[] = [];
  for (const line of sdp.matchAll(/^a=candidate:(.+?)\r?$/gm)) {
    const a = parseCandidate(line[1]!);
    if (!a || seen.has(`${a.bytes},${a.port}`) || addresses.length >= MAX_ADDRESSES) continue;
    seen.add(`${a.bytes},${a.port}`);
    addresses.push(a);
  }
  if (addresses.length === 0) throw new CodeError('No network address found. Is this device online?');
  const passive = /^a=setup:passive/m.test(sdp) ? 1 : 0;
  const out = [
    (VERSION << 4) | passive,
    ufrag.length,
    pwd.length,
    ...fromBase64(pad(ufrag + pwd)).slice(0, loginBytes(ufrag.length + pwd.length)),
    ...print.split(':').map((h) => Number.parseInt(h, 16)),
    addresses.length,
  ];
  for (const a of addresses) out.push((a.type << 2) | a.family, ...a.bytes, a.port >> 8, a.port & 255);
  out.push(...checksum(out));
  return PREFIX[kind] + toBase64(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Rebuild the session description. Throws CodeError on anything but a complete code of this kind. */
export function decodeSdp(code: string, kind: CodeKind): string {
  const text = code.replace(/\s+/g, '');
  const other = kind === 'offer' ? 'answer' : 'offer';
  if (text.startsWith(PREFIX[other])) throw new CodeError(kind === 'offer' ? 'That is a reply code, not an invite.' : 'That is an invite, not a reply code.');
  if (!text.startsWith(PREFIX[kind]) || !/^[\w-]{40,1000}$/.test(text)) throw new CodeError('That is not a valid code.');
  let bytes: number[];
  try {
    bytes = fromBase64(pad(text.slice(1).replace(/-/g, '+').replace(/_/g, '/'), '='));
  } catch {
    throw new CodeError('That is not a valid code.');
  }
  const body = bytes.slice(0, -2);
  if (checksum(body).some((b, i) => b !== bytes[body.length + i])) throw new CodeError('The code is incomplete or mistyped.');
  if (body[0]! >> 4 !== VERSION) throw new CodeError('The code is from a different version of the game.');

  let at = 1;
  const take = (n: number): number[] => {
    if (at + n > body.length) throw new CodeError('That is not a valid code.');
    return body.slice(at, (at += n));
  };
  const [ufragLength, pwdLength] = take(2) as [number, number];
  const login = toBase64(take(loginBytes(ufragLength + pwdLength)));
  const ufrag = login.slice(0, ufragLength);
  const pwd = login.slice(ufragLength, ufragLength + pwdLength);
  const print = take(32).map((b) => b.toString(16).padStart(2, '0').toUpperCase());
  const candidates: string[] = [];
  const count = take(1)[0]!;
  for (let i = 0; i < count; i++) {
    const head = take(1)[0]!;
    const family = head & 3;
    const type = head >> 2;
    if (type >= TYPES.length || family > 2) throw new CodeError('That is not a valid code.');
    const host = formatHost(family, take(family === 0 ? 4 : 16));
    const [hi, lo] = take(2) as [number, number];
    const priority = TYPE_PREFERENCE[type]! * 2 ** 24 + (65535 - i) * 256 + 255;
    const related = type === 0 ? '' : ' raddr 0.0.0.0 rport 0';
    candidates.push(`a=candidate:${i + 1} 1 udp ${priority} ${host} ${hi * 256 + lo} typ ${TYPES[type]}${related}`);
  }
  if (at !== body.length || ufragLength < 4 || pwdLength < 22) throw new CodeError('That is not a valid code.');
  const passive = (body[0]! & 1) === 1;
  return [
    'v=0',
    'o=- 1 1 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    ...candidates,
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    `a=fingerprint:sha-256 ${print.join(':')}`,
    `a=setup:${kind === 'offer' ? 'actpass' : passive ? 'passive' : 'active'}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    '',
  ].join('\r\n');
}

// ------------------------------------------------------------------ parts

/** "<foundation> <component> <protocol> <priority> <address> <port> typ <type> ...". UDP only. */
function parseCandidate(line: string): Address | null {
  const f = line.split(' ');
  const type = TYPES.indexOf(f[7] as (typeof TYPES)[number]);
  const port = Number(f[5]);
  if (f[2]?.toLowerCase() !== 'udp' || type < 0 || !(port > 0 && port < 65536)) return null;
  const host = f[4]!;
  if (/^\d+(\.\d+){3}$/.test(host)) return { type, family: 0, bytes: host.split('.').map(Number), port };
  const uuid = /^([0-9a-f-]{36})\.local$/i.exec(host)?.[1]?.replace(/-/g, '');
  if (uuid?.length === 32) return { type, family: 2, bytes: hexBytes(uuid), port };
  const v6 = expandIpv6(host);
  return v6 && { type, family: 1, bytes: v6, port };
}

function expandIpv6(host: string): number[] | null {
  if (!/^[0-9a-f:]+$/i.test(host) || !host.includes(':')) return null;
  const [head, tail] = host.split('::') as [string, string | undefined];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = 8 - left.length - right.length;
  if (tail === undefined ? gap !== 0 : gap < 0) return null;
  return hexBytes([...left, ...Array.from({ length: gap }, () => '0'), ...right].map((g) => g.padStart(4, '0')).join(''));
}

function hexBytes(hex: string): number[] {
  return Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

function formatHost(family: number, bytes: number[]): string {
  if (family === 0) return bytes.join('.');
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  if (family === 1) return hex.match(/.{4}/g)!.join(':');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}.local`;
}

const loginBytes = (characters: number): number => Math.ceil((characters * 6) / 8);

/** ICE logins use exactly the base64 alphabet, so they pack as base64 data. */
function pad(s: string, fill = 'A'): string {
  return s.padEnd(Math.ceil(s.length / 4) * 4, fill);
}

function fromBase64(s: string): number[] {
  return Array.from(atob(s), (c) => c.charCodeAt(0));
}

function toBase64(bytes: readonly number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

function checksum(bytes: readonly number[]): [number, number] {
  let a = 1;
  let b = 0;
  for (const v of bytes) {
    a = (a + v) % 251;
    b = (b + a) % 251;
  }
  return [a, b];
}
