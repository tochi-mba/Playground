import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function startHotelTunnel(origin, signal, onExit, launch = spawn) {
  signal.throwIfAborted();
  const wingetPackage = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? globSync(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages',
      'Cloudflare.cloudflared*', 'cloudflared*.exe'))[0]
    : undefined;
  const tunnel = launch(wingetPackage ?? 'cloudflared',
    ['tunnel', '--protocol', 'http2', '--url', origin], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const stop = () => {
    if (!tunnel.killed) tunnel.kill();
  };
  signal.addEventListener('abort', stop, { once: true });
  let failure;
  tunnel.once('error', () => {
    failure = 'Install cloudflared on the host laptop and try again.';
  });
  tunnel.once('exit', () => {
    failure = 'Hotel Wi-Fi disconnected. Try again.';
    signal.removeEventListener('abort', stop);
    onExit();
  });
  let url;
  let registered = false;
  for (const stream of [tunnel.stdout, tunnel.stderr]) {
    let output = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      output += chunk;
      url ??= output.match(/\|\s+(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\s+\|/)?.[1];
      registered ||= output.includes('Registered tunnel connection');
      output = output.slice(-1024);
    });
  }

  try {
    const deadline = Date.now() + 30000;
    while ((!url || !registered) && !failure && Date.now() < deadline) {
      await delay(250, undefined, { signal });
    }
    if (failure) throw new Error(failure);
    if (!url) throw new Error('Cloudflare did not issue a hotel link.');
    if (!registered) throw new Error('Cloudflare did not connect the hotel tunnel.');
    return url;
  } catch (error) {
    stop();
    throw error;
  }
}
