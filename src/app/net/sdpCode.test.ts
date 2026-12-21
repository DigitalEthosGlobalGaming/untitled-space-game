import { describe, expect, it } from 'vitest';
import { CodeError, decodeSdp, encodeSdp } from './sdpCode';
import { ManualHostSignalling, ManualJoinSignalling } from './signalling';

const PRINT = Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).padStart(2, '0').toUpperCase()).join(':');
/** The shape Chrome produces for a lone data channel. */
const SDP = [
  'v=0',
  'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0',
  'a=extmap-allow-mixed',
  'a=msid-semantic: WMS',
  'm=application 50001 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP4 203.0.113.7',
  'a=candidate:1 1 udp 2113937151 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.local 50000 typ host generation 0 network-cost 999',
  'a=candidate:2 1 tcp 1518149375 192.168.0.9 9 typ host tcptype active',
  'a=candidate:3 1 udp 1677729535 203.0.113.7 50001 typ srflx raddr 0.0.0.0 rport 0 generation 0',
  'a=candidate:4 1 UDP 2113937151 2001:db8::7 50002 typ host',
  'a=ice-ufrag:a+/9',
  'a=ice-pwd:AbCdEfGhIjKlMnOpQrStUv+/',
  'a=ice-options:trickle',
  `a=fingerprint:sha-256 ${PRINT}`,
  'a=setup:actpass',
  'a=mid:0',
  'a=sctp-port:5000',
  '',
].join('\r\n');

describe('connection codes', () => {
  it('keep what a connection needs, in a short code', () => {
    const code = encodeSdp(SDP, 'offer');
    expect(code).toMatch(/^H[\w-]+$/);
    expect(code.length).toBeLessThan(160);
    const sdp = decodeSdp(` ${code.slice(0, 50)}\n${code.slice(50)} `, 'offer');
    expect(sdp).toContain('a=ice-ufrag:a+/9\r\n');
    expect(sdp).toContain('a=ice-pwd:AbCdEfGhIjKlMnOpQrStUv+/\r\n');
    expect(sdp).toContain(`a=fingerprint:sha-256 ${PRINT}\r\n`);
    expect(sdp).toContain('a=setup:actpass\r\n');
    expect(sdp).toContain(' 0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.local 50000 typ host\r\n');
    expect(sdp).toContain(' 203.0.113.7 50001 typ srflx raddr 0.0.0.0 rport 0\r\n');
    expect(sdp).toContain(' 2001:0db8:0000:0000:0000:0000:0000:0007 50002 typ host\r\n');
    expect(sdp).not.toContain('192.168.0.9');
    // Packing the rebuilt description gives the same code.
    expect(encodeSdp(sdp, 'offer')).toBe(code);
  });

  it('handles odd login lengths and answers', () => {
    const sdp = SDP.replace('a+/9', 'abcdef01').replace('AbCdEfGhIjKlMnOpQrStUv+/', '0123456789abcdef0123456789abcdef0').replace('actpass', 'active');
    const out = decodeSdp(encodeSdp(sdp, 'answer'), 'answer');
    expect(out).toContain('a=ice-ufrag:abcdef01\r\n');
    expect(out).toContain('a=ice-pwd:0123456789abcdef0123456789abcdef0\r\n');
    expect(out).toContain('a=setup:active\r\n');
  });

  it('explains what is wrong with a bad code', () => {
    const code = encodeSdp(SDP, 'offer');
    expect(() => decodeSdp(code, 'answer')).toThrow('an invite, not a reply');
    expect(() => decodeSdp(code.slice(0, -3), 'offer')).toThrow('incomplete or mistyped');
    expect(() => decodeSdp(`${code.slice(0, 20)}${code[20] === 'A' ? 'B' : 'A'}${code.slice(21)}`, 'offer')).toThrow(CodeError);
    for (const bad of ['', 'hello', 'H', `H${'A'.repeat(100)}`, 'H'.repeat(5000)]) expect(() => decodeSdp(bad, 'offer')).toThrow(CodeError);
    expect(() => encodeSdp('v=0', 'offer')).toThrow(CodeError);
    expect(() => encodeSdp(SDP.replace(/^a=candidate.*\r\n/gm, ''), 'offer')).toThrow('No network address');
  });

  it('are passed around by hand', async () => {
    let invite = '';
    const host = new ManualHostSignalling((c) => (invite = c));
    const answer = host.exchange('offer');
    const join = new ManualJoinSignalling(invite, (c) => host.reply(c));
    expect(await join.offer()).toBe('offer');
    await join.answer('answer');
    expect(await answer).toBe('answer');
  });
});
