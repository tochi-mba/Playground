import { createBoilServer } from '../../server/index.js';

export default async function globalSetup() {
  const port = Number(process.env.E2E_PORT || 3107);
  const srv = createBoilServer({
    httpPort: port,
    enableHttps: false,
  });
  await srv.listen('127.0.0.1');

  return async () => {
    await srv.close();
  };
}
