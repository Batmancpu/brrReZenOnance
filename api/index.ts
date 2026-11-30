import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../src/server.js';

let readyPromise: ReturnType<typeof app.ready> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  readyPromise ??= app.ready();
  await readyPromise;
  app.server.emit('request', req, res);
}
