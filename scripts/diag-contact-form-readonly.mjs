#!/usr/bin/env node
/**
 * Read-only dijagnostika kontakt obrasca / TLS cutovera.
 * Ne šalje mail, ne mijenja DNS/DB, ne deploya.
 *
 * Usage: node scripts/diag-contact-form-readonly.mjs
 */
import { createConnection } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { resolve4 } from 'node:dns/promises';

const TARGETS = [
  { host: 'www.ginko-sobe.com', expect: 'vercel' },
  { host: 'ginko-sobe.com', expect: 'cloudflare-or-vercel' },
  { host: 'ginko-tau.vercel.app', expect: 'vercel-ok' },
];

function probeTls(host, ip, port = 443) {
  return new Promise((resolve) => {
    const socket = tlsConnect(
      { host: ip, servername: host, port, rejectUnauthorized: false, timeout: 8000 },
      () => {
        const cert = socket.getPeerCertificate();
        resolve({
          ok: true,
          protocol: socket.getProtocol(),
          authorized: socket.authorized,
          subject: cert?.subject?.CN ?? cert?.subjectaltname ?? null,
        });
        socket.end();
      },
    );
    socket.on('error', (err) => resolve({ ok: false, error: err.message }));
  });
}

function probePlainHttpOn443(host, ip) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: ip, port: 443, timeout: 5000 }, () => {
      socket.write(`GET / HTTP/1.0\r\nHost: ${host}\r\n\r\n`);
    });
    let buf = '';
    socket.on('data', (d) => {
      buf += d.toString('latin1');
      if (buf.length > 200) socket.end();
    });
    socket.on('end', () => resolve({ plain443: buf.split('\r\n')[0] || null }));
    socket.on('error', (err) => resolve({ plain443Error: err.message }));
    socket.on('timeout', () => {
      socket.destroy();
      resolve({ plain443Error: 'timeout' });
    });
  });
}

async function probeHttp80(host) {
  try {
    const res = await fetch(`http://${host}/`, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    return {
      status: res.status,
      location: res.headers.get('location'),
    };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  console.log('=== Ginko contact / TLS readonly diag ===\n');
  for (const t of TARGETS) {
    console.log(`--- ${t.host} ---`);
    let ips = [];
    try {
      ips = await resolve4(t.host);
      console.log('A:', ips.join(', '));
    } catch (err) {
      console.log('DNS fail:', err instanceof Error ? err.message : err);
      continue;
    }
    const ip = ips[0];
    const tls = await probeTls(t.host, ip);
    console.log('TLS:', tls);
    if (!tls.ok) {
      const plain = await probePlainHttpOn443(t.host, ip);
      console.log('plain HTTP on :443:', plain);
    }
    const http80 = await probeHttp80(t.host);
    console.log('HTTP :80:', http80);
    if (
      typeof http80.location === 'string' &&
      http80.location.includes('block.telekom.net')
    ) {
      console.log(
        '⚠ Telekom SafeWeb/block stranica — lokalni ISP blokira domenu (forma ne može doći do /api/questions).',
      );
    }
    console.log('');
  }

  console.log('App contract (expected):');
  console.log('  Frontend fetch → POST /api/questions (relative, same-origin)');
  console.log('  No Turnstile on contact form; rate limit 8/15min; Preview blocks writes');
  console.log('  Booking confirmations use same RESEND_FROM / envelopeRecipient stack');
  console.log('  errorGeneric i errors.sendFailed imaju ISTI HR tekst — Network tab razlikuje catch vs 500');
  console.log('\nVanjske činjenice (provjeri ručno ako lokalni ISP blokira www):');
  console.log('  GET www /api/questions → 405 = ruta živa na službenoj domeni');
  console.log('  GET www /cdn-cgi/trace → 404 = nije Cloudflare proxy na tom requestu');
  console.log('  SSL Labs www → A+/A na Vercel IP');
  console.log('\nNe šaljem POST s valjanim emailom (izbjegavam stvarni Resend).');
  console.log('Za POST bez maila: invalid email → očekuj 400 invalidEmail (dokaz da handler radi).');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
