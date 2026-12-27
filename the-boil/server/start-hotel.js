import { spawn } from 'node:child_process';
import { startHotelTunnel } from './hotelTunnel.js';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://127.0.0.1:3000';
const children = [];
const shutdown = new AbortController();

function stop() {
  shutdown.abort();
  for (const child of children) child.kill();
}

function launch(command, args, stdio) {
  const child = spawn(command, args, { stdio });
  children.push(child);
  child.once('error', (error) => {
    console.error(`${command}: ${error.message}`);
    process.exitCode = 1;
    stop();
  });
  child.once('exit', (code) => {
    if (shutdown.signal.aborted) return;
    console.error(`${command} exited (${code ?? 'signal'}).`);
    process.exitCode = 1;
    stop();
  });
  return child;
}

async function waitForGame(url, timeout) {
  const deadline = Date.now() + timeout;
  do {
    try {
      const response = await fetch(`${url}/api/health`, {
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(1500)]),
      });
      if (response.ok && (await response.json()).protocolVersion) return true;
    } catch {
      // The server may still be starting.
    }
    if (Date.now() >= deadline) return false;
    await delay(500, undefined, { signal: shutdown.signal });
  } while (!shutdown.signal.aborted);
  return false;
}

async function main() {
  if (!(await waitForGame(origin, 0))) {
    launch(process.execPath, ['server/index.js'], 'inherit');
    if (!(await waitForGame(origin, 15000))) {
      throw new Error('The Boil did not start on port 3000.');
    }
  }

  const url = await startHotelTunnel(origin, shutdown.signal, stop);
  console.log(`\nShare this link with your party: ${url}\n`);
  console.log('Everyone opens the link and enters the Beach Code. Keep this terminal open.');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
main().catch((error) => {
  if (error.name === 'AbortError' && shutdown.signal.aborted) return;
  console.error(error.message);
  process.exitCode = 1;
  stop();
});
